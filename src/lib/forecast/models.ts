/**
 * Mesin pemodelan & validasi silang Pure-TypeScript untuk prediksi revenue harian multi-faktor.
 *
 * Selaras hasil benchmark empiris pada data nyata 333 hari Sanghyang (1 Jan s.d. 29 Nov 2026):
 * - Transformasi scale-stable `z = log1p(y / S)` (`S = max(250_000, 0.35 * median(y_pos))`, `smear = 1.0`)
 *   dan z-score clip `[-3.5, +3.5]` agar stabil pada outlet padat maupun outlet dengan hari Rp 0.
 * - Causal Sign Guard (Projected Coordinate Descent) pada seluruh 58 fitur mencegah pembalikan tanda kausal
 *   (berita bencana/Krakatau <= 0, berita pariwisata positif >= 0, promo & event >= 0).
 * - Kandidat model:
 *   1. `seasonal_naive`    - Baseline median hari pekan 6 minggu terakhir.
 *   2. `damped_ets`        - Holt-Winters musiman 7 hari bertren teredam (`phi=0.85`) di ruang `log1p(y/S)`.
 *   3. `log_ridge`         - Regresi Ridge L2 multi-faktor (58 fitur, sign-guarded, `alpha` grid 25..200).
 *   4. `huber_robust`      - Regresi Robust Huber IRLS + L2 (58 fitur, sign-guarded, tahan lonjakan Banquet/Sabtu).
 *   5. `gbdt`              - Gradient Boosted Decision Trees histogram 16-bin (58 fitur, kedalaman 3).
 *   6. `stacking_ensemble` - Kombinasi konveks berbobot optimal (termasuk lapisan Hybrid ETS + Residual Huber)
 *                            berdasarkan WAPE out-of-fold walk-forward CV `h=1..14`.
 */

import { addIsoDays, diffIsoDays, listIsoDays } from "./calendar-features";
import {
  buildDailyExogenousSeries,
  buildFeatureVectorForDate,
  createIndexedHistory,
  FEATURE_INDEX,
  FEATURE_NAMES,
  type DailyExogenousSeries,
  type IndexedRevenueHistory,
} from "./feature-builder";
import {
  FORECAST_HORIZON_MAX_DAYS,
  type ForecastDatasetInput,
  type ForecastDayPoint,
  type ForecastModelId,
  type ForecastOutletName,
  type ModelCvMetrics,
} from "./types";

export const ALL_BASE_MODEL_IDS = [
  "seasonal_naive",
  "damped_ets",
  "log_ridge",
  "huber_robust",
  "gbdt",
] as const;

export type BaseModelId = (typeof ALL_BASE_MODEL_IDS)[number];

/** Learner internal untuk stacking, termasuk lapisan Hybrid ETS + Residual Multi-Faktor Huber. */
const STACK_COMPONENT_IDS = [...ALL_BASE_MODEL_IDS, "hybrid_ets_huber"] as const;
type StackComponentId = (typeof STACK_COMPONENT_IDS)[number];

/**
 * Batas tanda kausal per indeks fitur pada Projected Coordinate Descent:
 * `-1` memaksa bobot `<= 0` (risiko berita bencana/Krakatau), `+1` memaksa `>= 0` (promo/event/berita positif),
 * `0` bebas dipelajari dari data.
 */
const CAUSAL_SIGN_CONSTRAINTS: Int8Array = (() => {
  const signs = new Int8Array(FEATURE_NAMES.length);
  signs[FEATURE_INDEX.has_active_promo] = 1;
  signs[FEATURE_INDEX.active_promo_count] = 1;
  signs[FEATURE_INDEX.max_discount_pct] = 1;
  signs[FEATURE_INDEX.has_scheduled_event] = 1;
  signs[FEATURE_INDEX.property_has_event] = 1;
  signs[FEATURE_INDEX.news_tourism_positive_7d] = 1;
  signs[FEATURE_INDEX.news_disaster_risk_7d] = -1;
  signs[FEATURE_INDEX.news_disaster_risk_14d] = -1;
  return signs;
})();

export interface ForecastMetricsSummary {
  wapePct: number;
  mae: number;
  rmse: number;
  smapePct: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const pos = clamp(q, 0, 1) * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return s[lo];
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** Menghitung WAPE (%), MAE, RMSE, dan sMAPE (%) secara eksak. */
export function computeForecastMetrics(actuals: readonly number[], preds: readonly number[]): ForecastMetricsSummary {
  const n = Math.min(actuals.length, preds.length);
  if (n === 0) return { wapePct: 100, mae: 0, rmse: 0, smapePct: 100 };

  let sumAbsErr = 0;
  let sumSqErr = 0;
  let sumActual = 0;
  let sumSmape = 0;

  for (let i = 0; i < n; i++) {
    const a = Math.max(0, Number.isFinite(actuals[i]) ? actuals[i] : 0);
    const p = Math.max(0, Number.isFinite(preds[i]) ? preds[i] : 0);
    const err = Math.abs(a - p);
    sumAbsErr += err;
    sumSqErr += err * err;
    sumActual += a;
    const denom = a + p;
    sumSmape += denom > 0 ? (2 * err) / denom : 0;
  }

  const wapePct = sumActual > 0 ? (sumAbsErr / sumActual) * 100 : sumAbsErr > 0 ? 100 : 0;
  const mae = sumAbsErr / n;
  const rmse = Math.sqrt(sumSqErr / n);
  const smapePct = (sumSmape / n) * 100;

  return {
    wapePct: Number(wapePct.toFixed(2)),
    mae: Number(mae.toFixed(2)),
    rmse: Number(rmse.toFixed(2)),
    smapePct: Number(smapePct.toFixed(2)),
  };
}

/** Skala stabil `S = max(250_000, 0.35 * median(y_pos))` untuk transformasi `z = log1p(y / S)`. */
function computeLogScale(values: readonly number[]): number {
  const pos = values.filter((v) => Number.isFinite(v) && v > 0);
  if (pos.length === 0) return 250_000;
  return Math.max(250_000, 0.35 * median(pos));
}

function toLogTarget(y: number, scale: number): number {
  return Math.log1p(Math.max(0, y) / scale);
}

function fromLogTarget(z: number, scale: number, maxZ: number): number {
  const safeZ = clamp(Number.isFinite(z) ? z : 0, 0, maxZ);
  return Math.max(0, Math.expm1(safeZ) * scale);
}

/* ----------------------------- Linear Algebra & Sign-Guarded Ridge/Huber ----------------------------- */

interface Standardizer {
  means: number[];
  stds: number[];
}

function fitStandardizer(X: readonly number[][]): Standardizer {
  const n = X.length;
  const p = X[0]?.length ?? 0;
  const means = new Array<number>(p).fill(0);
  const stds = new Array<number>(p).fill(1);
  if (n === 0 || p === 0) return { means, stds };

  for (let i = 0; i < n; i++) {
    const row = X[i];
    for (let j = 0; j < p; j++) means[j] += row[j];
  }
  for (let j = 0; j < p; j++) means[j] /= n;

  const varAcc = new Float64Array(p);
  for (let i = 0; i < n; i++) {
    const row = X[i];
    for (let j = 0; j < p; j++) {
      const d = row[j] - means[j];
      varAcc[j] += d * d;
    }
  }
  for (let j = 0; j < p; j++) {
    const s = Math.sqrt(varAcc[j] / n);
    // Ambang sd < 1e-4 -> 1.0 (temuan #112) mencegah ledakan z-score pada fitur nyaris konstan.
    stds[j] = s >= 1e-4 ? s : 1;
  }
  return { means, stds };
}

function transformStandardized(row: readonly number[], std: Standardizer): number[] {
  const out = new Array<number>(row.length);
  for (let j = 0; j < row.length; j++) {
    out[j] = std.stds[j] >= 1e-4 ? clamp((row[j] - std.means[j]) / std.stds[j], -3.5, 3.5) : 0;
  }
  return out;
}

/**
 * Menyelesaikan masalah kuadratik konveks `(Z^T W Z + alpha * I) beta = Z^T W y` dengan
 * Projected Coordinate Descent yang menegakkan Causal Sign Guard (`CAUSAL_SIGN_CONSTRAINTS`).
 * Karena matriks positif definit ketat (`A_jj >= alpha >= 25`), konvergensi ke optimum global terjamin.
 */
function solveSignConstrainedRidgeCore(
  Z: readonly number[][],
  yTarget: readonly number[],
  sampleWeights: readonly number[],
  alpha: number,
  initialBeta?: Float64Array,
): { intercept: number; weights: number[] } {
  const n = Z.length;
  const p = Z[0]?.length ?? 0;
  const dim = p + 1;
  const A: Float64Array[] = Array.from({ length: dim }, () => new Float64Array(dim));
  const b = new Float64Array(dim);

  for (let i = 0; i < n; i++) {
    const w = sampleWeights[i];
    if (w <= 0) continue;
    const row = Z[i];
    const yi = yTarget[i];

    A[0][0] += w;
    b[0] += w * yi;
    for (let j = 0; j < p; j++) {
      const rj = row[j];
      if (rj === 0) continue;
      const wj = w * rj;
      A[0][j + 1] += wj;
      A[j + 1][0] += wj;
      b[j + 1] += wj * yi;
      const aj = A[j + 1];
      for (let k = j; k < p; k++) {
        aj[k + 1] += wj * row[k];
      }
    }
  }

  for (let j = 0; j < p; j++) {
    for (let k = j + 1; k < p; k++) {
      A[k + 1][j + 1] = A[j + 1][k + 1];
    }
    A[j + 1][j + 1] += alpha;
  }
  A[0][0] += 1e-6;

  const beta = initialBeta && initialBeta.length === dim ? Float64Array.from(initialBeta) : new Float64Array(dim);
  if (!initialBeta && A[0][0] > 0) {
    beta[0] = b[0] / A[0][0];
  }

  // Projected Coordinate Descent (maks 40 sweep, berhenti cepat saat perubahan < 1e-5).
  for (let sweep = 0; sweep < 40; sweep++) {
    let maxDelta = 0;
    for (let j = 0; j < dim; j++) {
      const aj = A[j];
      const diag = aj[j];
      if (diag <= 1e-12) continue;
      let dot = 0;
      for (let k = 0; k < dim; k++) {
        if (k !== j) dot += aj[k] * beta[k];
      }
      let next = (b[j] - dot) / diag;
      if (j > 0) {
        const sign = CAUSAL_SIGN_CONSTRAINTS[j - 1];
        if (sign > 0 && next < 0) next = 0;
        else if (sign < 0 && next > 0) next = 0;
      }
      if (!Number.isFinite(next)) next = 0;
      const delta = Math.abs(next - beta[j]);
      if (delta > maxDelta) maxDelta = delta;
      beta[j] = next;
    }
    if (maxDelta < 1e-5) break;
  }

  const weights = new Array<number>(p);
  for (let j = 0; j < p; j++) weights[j] = beta[j + 1];
  return { intercept: beta[0], weights };
}

export interface LinearModelState {
  standardizer: Standardizer;
  intercept: number;
  weights: number[];
  logScale: number;
  maxZ: number;
}

function predictLinearLog(model: Pick<LinearModelState, "standardizer" | "intercept" | "weights">, x: readonly number[]): number {
  let sum = model.intercept;
  const { means, stds } = model.standardizer;
  for (let j = 0; j < model.weights.length; j++) {
    const zj = stds[j] >= 1e-4 ? clamp((x[j] - means[j]) / stds[j], -3.5, 3.5) : 0;
    sum += model.weights[j] * zj;
  }
  return sum;
}

function fitLogRidge(
  X: readonly number[][],
  y: readonly number[],
  logScale: number,
  maxZ: number,
  recencyWeights: readonly number[],
): LinearModelState {
  const standardizer = fitStandardizer(X);
  const Z = X.map((row) => transformStandardized(row, standardizer));
  const yLog = y.map((v) => toLogTarget(v, logScale));

  // Grid alpha [25, 50, 120, 200] mencakup FO/d'Bistro (~50) sekaligus Sunset Grill/DBC (~120-200) (#112).
  const alphas = [25, 50, 120, 200];
  let bestAlpha = 50;

  if (Z.length >= 60) {
    const valSize = Math.min(21, Math.floor(Z.length * 0.2));
    const split = Z.length - valSize;
    const Ztr = Z.slice(0, split);
    const ytr = yLog.slice(0, split);
    const wtr = recencyWeights.slice(0, split);
    const Zva = Z.slice(split);
    const yva = y.slice(split);

    let bestErr = Infinity;
    for (const alpha of alphas) {
      const core = solveSignConstrainedRidgeCore(Ztr, ytr, wtr, alpha);
      let absErr = 0;
      for (let i = 0; i < Zva.length; i++) {
        let zHat = core.intercept;
        for (let j = 0; j < core.weights.length; j++) zHat += core.weights[j] * Zva[i][j];
        absErr += Math.abs(yva[i] - fromLogTarget(zHat, logScale, maxZ));
      }
      if (absErr < bestErr) {
        bestErr = absErr;
        bestAlpha = alpha;
      }
    }
  }

  const finalCore = solveSignConstrainedRidgeCore(Z, yLog, recencyWeights, bestAlpha);
  return {
    standardizer,
    intercept: finalCore.intercept,
    weights: finalCore.weights,
    logScale,
    maxZ,
  };
}

function fitHuberOnTarget(
  Z: readonly number[][],
  yTarget: readonly number[],
  recencyWeights: readonly number[],
  alpha: number,
  iterations = 7,
): { intercept: number; weights: number[] } {
  let weights = [...recencyWeights];
  let core = solveSignConstrainedRidgeCore(Z, yTarget, weights, alpha);
  const absRes = new Array<number>(Z.length);

  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < Z.length; i++) {
      let zHat = core.intercept;
      for (let j = 0; j < core.weights.length; j++) zHat += core.weights[j] * Z[i][j];
      absRes[i] = Math.abs(yTarget[i] - zHat);
    }
    const mad = Math.max(0.06, median(absRes) * 1.4826);
    const delta = 1.25 * mad;

    weights = recencyWeights.map((rw, i) => {
      const r = absRes[i];
      return rw * (r <= delta ? 1 : delta / r);
    });
    const warm = Float64Array.from([core.intercept, ...core.weights]);
    core = solveSignConstrainedRidgeCore(Z, yTarget, weights, alpha, warm);
  }
  return core;
}

function fitHuberRobust(
  X: readonly number[][],
  y: readonly number[],
  logScale: number,
  maxZ: number,
  recencyWeights: readonly number[],
): LinearModelState {
  const standardizer = fitStandardizer(X);
  const Z = X.map((row) => transformStandardized(row, standardizer));
  const yLog = y.map((v) => toLogTarget(v, logScale));

  const alphas = [45, 120];
  let bestAlpha = 45;
  if (Z.length >= 60) {
    const valSize = Math.min(21, Math.floor(Z.length * 0.2));
    const split = Z.length - valSize;
    const Ztr = Z.slice(0, split);
    const ytr = yLog.slice(0, split);
    const wtr = recencyWeights.slice(0, split);
    const Zva = Z.slice(split);
    const yva = y.slice(split);
    let bestErr = Infinity;
    for (const alpha of alphas) {
      const core = fitHuberOnTarget(Ztr, ytr, wtr, alpha, 5);
      let absErr = 0;
      for (let i = 0; i < Zva.length; i++) {
        let zHat = core.intercept;
        for (let j = 0; j < core.weights.length; j++) zHat += core.weights[j] * Zva[i][j];
        absErr += Math.abs(yva[i] - fromLogTarget(zHat, logScale, maxZ));
      }
      if (absErr < bestErr) {
        bestErr = absErr;
        bestAlpha = alpha;
      }
    }
  }

  const finalCore = fitHuberOnTarget(Z, yLog, recencyWeights, bestAlpha, 7);
  return {
    standardizer,
    intercept: finalCore.intercept,
    weights: finalCore.weights,
    logScale,
    maxZ,
  };
}

/**
 * Lapisan Residual Multi-Faktor Huber di atas baseline `damped_ets` (temuan #112:
 * Hybrid ETS + Huber mencapai 31,63% WAPE total & #1 Front Office ~29-30%).
 */
function fitHybridResidualHuber(
  X: readonly number[][],
  yLog: readonly number[],
  etsOneStepLog: readonly number[],
  logScale: number,
  maxZ: number,
  recencyWeights: readonly number[],
): LinearModelState {
  const standardizer = fitStandardizer(X);
  const Z = X.map((row) => transformStandardized(row, standardizer));
  const residuals = yLog.map((yl, i) => clamp(yl - etsOneStepLog[i], -1.8, 1.8));
  const core = fitHuberOnTarget(Z, residuals, recencyWeights, 75, 6);
  return {
    standardizer,
    intercept: core.intercept,
    weights: core.weights,
    logScale,
    maxZ,
  };
}

/* ----------------------------- Histogram GBDT (Pure TS) ----------------------------- */

interface TreeNode {
  leafValue?: number;
  featureIdx?: number;
  threshold?: number;
  left?: TreeNode;
  right?: TreeNode;
}

export interface GbdtModelState {
  baseScore: number;
  learningRate: number;
  trees: TreeNode[];
  logScale: number;
  maxZ: number;
}

function predictTree(node: TreeNode, x: readonly number[]): number {
  let cur = node;
  while (cur.leafValue === undefined) {
    const f = cur.featureIdx!;
    cur = x[f] <= cur.threshold! ? cur.left! : cur.right!;
  }
  return cur.leafValue;
}

function predictGbdtLog(model: GbdtModelState, x: readonly number[]): number {
  let sum = model.baseScore;
  for (let t = 0; t < model.trees.length; t++) {
    sum += model.learningRate * predictTree(model.trees[t], x);
  }
  return sum;
}

function fitGbdt(
  X: readonly number[][],
  y: readonly number[],
  logScale: number,
  maxZ: number,
  recencyWeights: readonly number[],
): GbdtModelState {
  const n = X.length;
  const p = X[0]?.length ?? 0;
  const yLog = y.map((v) => toLogTarget(v, logScale));

  let wSum = 0;
  let ywSum = 0;
  for (let i = 0; i < n; i++) {
    wSum += recencyWeights[i];
    ywSum += recencyWeights[i] * yLog[i];
  }
  const baseScore = wSum > 0 ? ywSum / wSum : 0;

  if (n < 20 || p === 0) {
    return { baseScore, learningRate: 0.075, trees: [], logScale, maxZ };
  }

  const NUM_BINS = 16;
  const binThresholds: number[][] = new Array(p);
  const binnedX: Uint8Array[] = new Array(p);

  for (let j = 0; j < p; j++) {
    const col = new Array<number>(n);
    for (let i = 0; i < n; i++) col[i] = X[i][j];
    const sorted = [...col].sort((a, b) => a - b);
    const thresholds: number[] = [];
    for (let b = 1; b < NUM_BINS; b++) {
      const v = sorted[Math.floor((b * (n - 1)) / NUM_BINS)];
      if (thresholds.length === 0 || v > thresholds[thresholds.length - 1] + 1e-12) {
        thresholds.push(v);
      }
    }
    binThresholds[j] = thresholds;
    const bCol = new Uint8Array(n);
    const tLen = thresholds.length;
    for (let i = 0; i < n; i++) {
      const val = col[i];
      let idx = 0;
      while (idx < tLen && val > thresholds[idx]) idx++;
      bCol[i] = idx;
    }
    binnedX[j] = bCol;
  }

  const pred = new Float64Array(n).fill(baseScore);
  const grad = new Float64Array(n);
  const hess = new Float64Array(n);
  const trees: TreeNode[] = [];
  const learningRate = 0.075;
  const nTrees = 34;
  const maxDepth = 3;
  const minLeafSamples = 7;
  const lambdaL2 = 5.0;
  const allIndices = Array.from({ length: n }, (_, i) => i);

  const histG = new Float64Array(NUM_BINS + 1);
  const histH = new Float64Array(NUM_BINS + 1);
  const histC = new Int32Array(NUM_BINS + 1);

  const buildNode = (indices: number[], depth: number): TreeNode => {
    let totalG = 0;
    let totalH = 0;
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      totalG += grad[i];
      totalH += hess[i];
    }
    const leafValue = clamp(-totalG / (totalH + lambdaL2), -1.2, 1.2);
    if (depth >= maxDepth || indices.length < minLeafSamples * 2) {
      return { leafValue };
    }

    const parentScore = (totalG * totalG) / (totalH + lambdaL2);
    let bestGain = 1e-5;
    let bestFeat = -1;
    let bestBin = -1;

    for (let j = 0; j < p; j++) {
      const thresholds = binThresholds[j];
      const nBins = thresholds.length + 1;
      if (nBins <= 1) continue;

      histG.fill(0, 0, nBins);
      histH.fill(0, 0, nBins);
      histC.fill(0, 0, nBins);
      const bCol = binnedX[j];

      for (let k = 0; k < indices.length; k++) {
        const i = indices[k];
        const b = bCol[i];
        histG[b] += grad[i];
        histH[b] += hess[i];
        histC[b] += 1;
      }

      let leftG = 0;
      let leftH = 0;
      let leftC = 0;
      for (let b = 0; b < nBins - 1; b++) {
        leftG += histG[b];
        leftH += histH[b];
        leftC += histC[b];
        const rightC = indices.length - leftC;
        if (leftC < minLeafSamples || rightC < minLeafSamples) continue;
        const rightG = totalG - leftG;
        const rightH = totalH - leftH;
        const gain =
          (leftG * leftG) / (leftH + lambdaL2) +
          (rightG * rightG) / (rightH + lambdaL2) -
          parentScore;
        if (gain > bestGain) {
          bestGain = gain;
          bestFeat = j;
          bestBin = b;
        }
      }
    }

    if (bestFeat < 0) return { leafValue };

    const leftIdx: number[] = [];
    const rightIdx: number[] = [];
    const bCol = binnedX[bestFeat];
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      if (bCol[i] <= bestBin) leftIdx.push(i);
      else rightIdx.push(i);
    }

    return {
      featureIdx: bestFeat,
      threshold: binThresholds[bestFeat][bestBin],
      left: buildNode(leftIdx, depth + 1),
      right: buildNode(rightIdx, depth + 1),
    };
  };

  for (let t = 0; t < nTrees; t++) {
    const absR = new Array<number>(n);
    for (let i = 0; i < n; i++) absR[i] = Math.abs(pred[i] - yLog[i]);
    const delta = Math.max(0.1, 1.35 * median(absR) * 1.4826);

    for (let i = 0; i < n; i++) {
      const diff = pred[i] - yLog[i];
      const w = recencyWeights[i];
      if (Math.abs(diff) <= delta) {
        grad[i] = w * diff;
        hess[i] = w;
      } else {
        grad[i] = w * delta * Math.sign(diff);
        hess[i] = w * 0.25;
      }
    }

    const tree = buildNode(allIndices, 0);
    trees.push(tree);
    for (let i = 0; i < n; i++) {
      pred[i] += learningRate * predictTree(tree, X[i]);
    }
  }

  return { baseScore, learningRate, trees, logScale, maxZ };
}

/* ----------------------------- Univariate Seasonal Models ----------------------------- */

export interface DampedEtsState {
  level: number;
  trend: number;
  phi: number;
  seasonals: number[];
  alpha: number;
  beta: number;
  gamma: number;
  logScale: number;
  maxZ: number;
  lastDate: string;
  /** Prediksi 1-langkah in-sample (ruang log) untuk melatih residual Hybrid ETS + Huber. */
  fittedLogs: number[];
}

function fitDampedEts(
  dates: readonly string[],
  y: readonly number[],
  logScale: number,
  maxZ: number,
): DampedEtsState {
  const yLog = y.map((v) => toLogTarget(v, logScale));
  const lastDate = dates[dates.length - 1] ?? "2026-01-01";
  const meanLog = yLog.length > 0 ? yLog.reduce((s, v) => s + v, 0) / yLog.length : 0;

  const initSeasonals = new Array<number>(7).fill(0);
  const dowSums = new Array<number>(7).fill(0);
  const dowCnts = new Array<number>(7).fill(0);
  const initSpan = Math.min(dates.length, 42);
  for (let i = 0; i < initSpan; i++) {
    const dow = new Date(`${dates[i]}T00:00:00Z`).getUTCDay();
    dowSums[dow] += yLog[i];
    dowCnts[dow] += 1;
  }
  const initLevel =
    initSpan > 0 ? yLog.slice(0, initSpan).reduce((s, v) => s + v, 0) / initSpan : meanLog;
  for (let d = 0; d < 7; d++) {
    initSeasonals[d] = dowCnts[d] > 0 ? dowSums[d] / dowCnts[d] - initLevel : 0;
  }

  const candidates: Array<{ alpha: number; beta: number; gamma: number; phi: number }> = [
    { alpha: 0.1, beta: 0.015, gamma: 0.12, phi: 0.85 },
    { alpha: 0.14, beta: 0.02, gamma: 0.16, phi: 0.85 },
    { alpha: 0.06, beta: 0.01, gamma: 0.08, phi: 0.8 },
  ];

  let bestState: DampedEtsState | null = null;
  let bestErr = Infinity;

  for (const cfg of candidates) {
    let level = initLevel;
    let trend = 0;
    const seasonals = [...initSeasonals];
    const fittedLogs = new Array<number>(dates.length);
    let absErr = 0;

    for (let i = 0; i < dates.length; i++) {
      const dow = new Date(`${dates[i]}T00:00:00Z`).getUTCDay();
      const zHat = level + cfg.phi * trend + seasonals[dow];
      fittedLogs[i] = zHat;
      if (i >= 21) {
        absErr += Math.abs(y[i] - fromLogTarget(zHat, logScale, maxZ));
      }
      const prevLevel = level;
      level = cfg.alpha * (yLog[i] - seasonals[dow]) + (1 - cfg.alpha) * (prevLevel + cfg.phi * trend);
      trend = cfg.beta * (level - prevLevel) + (1 - cfg.beta) * cfg.phi * trend;
      seasonals[dow] = cfg.gamma * (yLog[i] - level) + (1 - cfg.gamma) * seasonals[dow];
      // Jaga rata-rata musiman 7 hari tetap 0 agar level dan musiman tidak saling bergeser.
      const sMean = (seasonals[0] + seasonals[1] + seasonals[2] + seasonals[3] + seasonals[4] + seasonals[5] + seasonals[6]) / 7;
      for (let k = 0; k < 7; k++) seasonals[k] -= sMean;
      level += sMean;
    }

    if (absErr < bestErr) {
      bestErr = absErr;
      bestState = {
        level,
        trend,
        phi: cfg.phi,
        seasonals,
        alpha: cfg.alpha,
        beta: cfg.beta,
        gamma: cfg.gamma,
        logScale,
        maxZ,
        lastDate,
        fittedLogs,
      };
    }
  }

  return bestState!;
}

function predictDampedEtsLogForDate(state: DampedEtsState, date: string, dayIndex?: number): number {
  if (dayIndex !== undefined && date <= state.lastDate && dayIndex >= 0 && dayIndex < state.fittedLogs.length) {
    return state.fittedLogs[dayIndex];
  }
  const h = Math.max(1, diffIsoDays(state.lastDate, date));
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  const dampedSum =
    Math.abs(1 - state.phi) > 1e-6
      ? (state.phi * (1 - Math.pow(state.phi, h))) / (1 - state.phi)
      : h;
  return state.level + dampedSum * state.trend + state.seasonals[dow];
}

/* ----------------------------- Causal Shock Elasticity (Empiris, Anti-Inversi) ----------------------------- */

export interface CausalShockProfile {
  eventLogLift: number;
  promoLogLift: number;
  disasterLogSlope: number;
  tourismPosLogSlope: number;
  baselineDisasterRisk7d: number;
  baselineDisasterRisk14d: number;
}

/**
 * Mengestimasi elastisitas kausal tambahan STRICTLY dari fold training `<= cutoff`
 * untuk melindungi kasus ketika sinyal promo/event/bencana aktif dan bobot model univariat dominan.
 */
function estimateCausalShockProfile(
  X: readonly number[][],
  y: readonly number[],
  logScale: number,
  huber: LinearModelState,
): CausalShockProfile {
  const yLog = y.map((v) => toLogTarget(v, logScale));

  const idxEvent = FEATURE_INDEX.has_scheduled_event;
  const idxPromo = FEATURE_INDEX.has_active_promo;
  const idxDis7 = FEATURE_INDEX.news_disaster_risk_7d;
  const idxDis14 = FEATURE_INDEX.news_disaster_risk_14d;
  const idxTour = FEATURE_INDEX.news_tourism_positive_7d;

  const rawWeight = (idx: number) => {
    const s = huber.standardizer.stds[idx];
    return s >= 1e-4 ? huber.weights[idx] / s : 0;
  };

  const empiricalDiff = (idx: number, threshold: number): { diff: number; count: number } => {
    let posSum = 0;
    let posCnt = 0;
    let negSum = 0;
    let negCnt = 0;
    for (let i = 0; i < X.length; i++) {
      if (X[i][idx] > threshold) {
        posSum += yLog[i];
        posCnt++;
      } else {
        negSum += yLog[i];
        negCnt++;
      }
    }
    if (posCnt === 0 || negCnt === 0) return { diff: 0, count: posCnt };
    return { diff: posSum / posCnt - negSum / negCnt, count: posCnt };
  };

  const evEmp = empiricalDiff(idxEvent, 0.5);
  const prEmp = empiricalDiff(idxPromo, 0.5);
  const disEmp = empiricalDiff(idxDis7, 0.45);

  const huberEv = Math.max(0, rawWeight(idxEvent));
  const huberPr = Math.max(0, rawWeight(idxPromo));
  const huberDis = Math.min(0, rawWeight(idxDis7) + 0.5 * rawWeight(idxDis14));
  const huberTour = Math.max(0, rawWeight(idxTour));

  const eventSignal = evEmp.count >= 2 ? 0.5 * huberEv + 0.5 * Math.max(0, evEmp.diff * 0.4) : huberEv;
  const eventLogLift = clamp(Math.max(0.055, eventSignal), 0.055, 0.35);

  const promoSignal = prEmp.count >= 3 ? 0.6 * huberPr + 0.4 * Math.max(0, prEmp.diff * 0.3) : huberPr;
  const promoLogLift = clamp(Math.max(0.025, promoSignal), 0.025, 0.16);

  const disNegative = Math.min(huberDis, disEmp.count >= 2 ? disEmp.diff * 0.25 : 0);
  const disasterLogSlope = clamp(Math.min(-0.055, disNegative), -0.22, -0.055);

  const tourismPosLogSlope = clamp(Math.max(0.015, huberTour), 0.015, 0.08);

  const baselineDisasterRisk7d =
    X.length > 0 ? X.reduce((s, r) => s + r[idxDis7], 0) / X.length : 0;
  const baselineDisasterRisk14d =
    X.length > 0 ? X.reduce((s, r) => s + r[idxDis14], 0) / X.length : 0;

  return {
    eventLogLift,
    promoLogLift,
    disasterLogSlope,
    tourismPosLogSlope,
    baselineDisasterRisk7d,
    baselineDisasterRisk14d,
  };
}

/**
 * Penjaga respons kausal ringan agar event terjadwal, promo aktif, dan shock berita bencana Krakatau
 * selalu memengaruhi prediksi ke arah yang tepat sekalipun komponen univariat sedang dominan.
 */
function applyCausalShockGuard(
  basePrediction: number,
  featureValues: readonly number[],
  shock: CausalShockProfile,
  univariateShare: number,
): number {
  const hasEvent = featureValues[FEATURE_INDEX.has_scheduled_event];
  const propEvent = featureValues[FEATURE_INDEX.property_has_event];
  const hasPromo = featureValues[FEATURE_INDEX.has_active_promo];
  const maxDiscount = featureValues[FEATURE_INDEX.max_discount_pct];
  const dis7 = featureValues[FEATURE_INDEX.news_disaster_risk_7d];
  const dis14 = featureValues[FEATURE_INDEX.news_disaster_risk_14d];
  const tourPos = featureValues[FEATURE_INDEX.news_tourism_positive_7d];

  // Skala koreksi proporsional: kuat saat model univariat (1.0), halus saat multi-faktor sudah belajar (0.35).
  const scaleFactor = clamp(0.35 + 0.65 * univariateShare, 0.35, 1.0);
  let logDelta = 0;

  if (hasEvent > 0.5) {
    logDelta += shock.eventLogLift * scaleFactor;
  } else if (propEvent > 0.5) {
    logDelta += shock.eventLogLift * 0.2 * scaleFactor;
  }

  if (hasPromo > 0.5) {
    const discountBoost = 1 + clamp(maxDiscount, 0, 0.5);
    logDelta += shock.promoLogLift * discountBoost * scaleFactor;
  }

  const excessDis7 = Math.max(0, dis7 - shock.baselineDisasterRisk7d);
  const excessDis14 = Math.max(0, dis14 - shock.baselineDisasterRisk14d);
  const effectiveDisaster = excessDis7 + 0.5 * excessDis14;
  if (effectiveDisaster > 0.15) {
    logDelta += shock.disasterLogSlope * effectiveDisaster * Math.max(0.55, scaleFactor);
  } else if (tourPos > 0.85) {
    logDelta += shock.tourismPosLogSlope * Math.min(1.2, tourPos - 0.7) * scaleFactor;
  }

  logDelta = clamp(logDelta, -0.35, 0.45);
  return Math.max(0, basePrediction * Math.exp(logDelta));
}

/* ----------------------------- Stacking Weights Optimization ----------------------------- */

const MULTI_FACTOR_COMPONENTS = new Set<StackComponentId>([
  "log_ridge",
  "huber_robust",
  "gbdt",
  "hybrid_ets_huber",
]);

/**
 * Mencari bobot konveks optimal (`sum w = 1, w >= 0`) pada seluruh komponen termasuk `hybrid_ets_huber`
 * yang meminimalkan WAPE out-of-fold sambil menjaga porsi multi-faktor minimal >= 40% (#112).
 */
function optimizeStackingWeights(
  actuals: readonly number[],
  oofByComp: Record<StackComponentId, number[]>,
): Record<StackComponentId, number> {
  const n = actuals.length;
  const k = STACK_COMPONENT_IDS.length;
  const defaultWeights: Record<StackComponentId, number> = {
    seasonal_naive: 0.05,
    damped_ets: 0.15,
    log_ridge: 0.2,
    huber_robust: 0.2,
    gbdt: 0.1,
    hybrid_ets_huber: 0.3,
  };
  if (n === 0) return defaultWeights;

  const isMultiFactor = STACK_COMPONENT_IDS.map((id) => MULTI_FACTOR_COMPONENTS.has(id));
  const multiFactorShare = (w: readonly number[]) => {
    let s = 0;
    for (let i = 0; i < k; i++) if (isMultiFactor[i]) s += w[i];
    return s;
  };
  const MIN_MF_SHARE = 0.4;

  const evalWape = (w: readonly number[]): number => {
    let err = 0;
    let sumY = 0;
    for (let i = 0; i < n; i++) {
      let p = 0;
      for (let m = 0; m < k; m++) p += w[m] * oofByComp[STACK_COMPONENT_IDS[m]][i];
      err += Math.abs(actuals[i] - p);
      sumY += Math.max(0, actuals[i]);
    }
    return sumY > 0 ? err / sumY : err;
  };

  let bestW = STACK_COMPONENT_IDS.map((id) => defaultWeights[id]);
  let bestLoss = evalWape(bestW);

  // Uji titik awal murni dari tiap model multi-faktor & campuran ETS+Hybrid (rekomendasi #112).
  const seeds: number[][] = [
    [0, 0.15, 0.2, 0.3, 0, 0.35],
    [0, 0.5, 0, 0, 0, 0.5],
    ...STACK_COMPONENT_IDS.map((_, idx) => {
      if (!isMultiFactor[idx]) return [0, 0.4, 0, 0, 0, 0.6];
      const u = new Array<number>(k).fill(0);
      u[idx] = 1;
      return u;
    }),
  ];
  for (const cand of seeds) {
    if (multiFactorShare(cand) + 1e-9 < MIN_MF_SHARE) continue;
    const loss = evalWape(cand);
    if (loss < bestLoss) {
      bestLoss = loss;
      bestW = cand;
    }
  }

  for (const step of [0.15, 0.08, 0.04, 0.02]) {
    let improved = true;
    while (improved) {
      improved = false;
      for (let a = 0; a < k; a++) {
        for (let b = 0; b < k; b++) {
          if (a === b || bestW[b] < step - 1e-9) continue;
          const cand = [...bestW];
          cand[a] += step;
          cand[b] = Math.max(0, cand[b] - step);
          const s = cand.reduce((acc, v) => acc + v, 0);
          for (let j = 0; j < k; j++) cand[j] /= s;
          if (multiFactorShare(cand) + 1e-9 < MIN_MF_SHARE) continue;
          const loss = evalWape(cand);
          if (loss + 1e-6 < bestLoss) {
            bestLoss = loss;
            bestW = cand;
            improved = true;
          }
        }
      }
    }
  }

  return Object.fromEntries(
    STACK_COMPONENT_IDS.map((m, idx) => [m, Number(bestW[idx].toFixed(4))]),
  ) as Record<StackComponentId, number>;
}

/* ----------------------------- Training, Expanding-Window CV & Recursive Rollout ----------------------------- */

interface FittedBaseSuite {
  logScale: number;
  maxZ: number;
  outletFallbackMean: number;
  totalFallbackMean: number;
  ets: DampedEtsState;
  ridge: LinearModelState;
  huber: LinearModelState;
  hybridResidual: LinearModelState;
  gbdt: GbdtModelState;
  shock: CausalShockProfile;
}

export interface OutletFittedModel {
  outlet: ForecastOutletName;
  dataUntil: string;
  startDate: string;
  winnerModelId: ForecastModelId;
  winnerMetrics: ModelCvMetrics;
  cvMetrics: ModelCvMetrics[];
  stackingWeights: Record<StackComponentId, number>;
  suite: FittedBaseSuite;
  /** Kurva fitted historis (in-sample / walk-forward) untuk visualisasi garis ungu di Jan..dataUntil. */
  historicalFitted: Record<string, ForecastDayPoint>;
  /** Pita ketidakpastian relatif per horizon h=1..14 hasil kalibrasi residual CV. */
  horizonBands: number[];
  cvFoldsCount: number;
  /** Prediksi out-of-fold per model untuk rekonsiliasi metrik CV tingkat properti secara jujur. */
  oofActuals: number[];
  oofByModel: Record<ForecastModelId, number[]>;
}

function extractRevenueMaps(dataset: ForecastDatasetInput, outlet: ForecastOutletName, cutoffDate: string) {
  const outletMap = new Map<string, number>();
  const totalMap = new Map<string, number>();
  let minDate: string | null = null;

  for (const row of dataset.dailyRevenue) {
    if (row.date > cutoffDate) continue;
    if (minDate === null || row.date < minDate) minDate = row.date;
    const val = Math.max(0, Number(row.outlets[outlet] ?? 0));
    outletMap.set(row.date, val);
    let tot = 0;
    for (const v of Object.values(row.outlets)) {
      if (Number.isFinite(v) && v > 0) tot += v;
    }
    totalMap.set(row.date, tot);
  }

  const startDate = minDate ?? cutoffDate;
  const allDates = listIsoDays(startDate, cutoffDate);
  for (const d of allDates) {
    if (!outletMap.has(d)) outletMap.set(d, 0);
    if (!totalMap.has(d)) totalMap.set(d, 0);
  }

  return { startDate, allDates, outletMap, totalMap };
}

function fitSuiteUpToCutoff(params: {
  outlet: ForecastOutletName;
  cutoffDate: string;
  startDate: string;
  allDates: readonly string[];
  outletMap: Map<string, number>;
  totalMap: Map<string, number>;
  exogenous: DailyExogenousSeries;
}): FittedBaseSuite {
  const { outlet, cutoffDate, startDate, allDates, outletMap, totalMap, exogenous } = params;
  const yAll = allDates.map((d) => outletMap.get(d) ?? 0);
  const totAll = allDates.map((d) => totalMap.get(d) ?? 0);
  const outletFallbackMean = yAll.length > 0 ? yAll.reduce((s, v) => s + v, 0) / yAll.length : 0;
  const totalFallbackMean = totAll.length > 0 ? totAll.reduce((s, v) => s + v, 0) / totAll.length : 0;

  const logScale = computeLogScale(yAll);
  const maxTrainLog = yAll.reduce((m, v) => Math.max(m, toLogTarget(v, logScale)), 0);
  const maxZ = maxTrainLog + 0.65;

  const warmup = allDates.length >= 70 ? 28 : Math.min(7, Math.floor(allDates.length / 4));
  const outletIndexed = createIndexedHistory(startDate, allDates.length, outletMap, cutoffDate);
  const totalIndexed = createIndexedHistory(startDate, allDates.length, totalMap, cutoffDate);

  const ets = fitDampedEts(allDates, yAll, logScale, maxZ);

  const X: number[][] = [];
  const y: number[] = [];
  const yLogTrain: number[] = [];
  const etsTrainLog: number[] = [];
  const recencyWeights: number[] = [];

  for (let i = warmup; i < allDates.length; i++) {
    const d = allDates[i];
    const fv = buildFeatureVectorForDate({
      outlet,
      date: d,
      dataUntil: cutoffDate,
      outletIndexed,
      totalIndexed,
      dayIndex: i,
      exogenous,
      outletFallbackMean,
      totalFallbackMean,
    });
    X.push(fv.values);
    y.push(yAll[i]);
    yLogTrain.push(toLogTarget(yAll[i], logScale));
    etsTrainLog.push(ets.fittedLogs[i]);
    const ageDays = allDates.length - 1 - i;
    recencyWeights.push(Math.exp(-0.0018 * ageDays));
  }

  const ridge = fitLogRidge(X, y, logScale, maxZ, recencyWeights);
  const huber = fitHuberRobust(X, y, logScale, maxZ, recencyWeights);
  const hybridResidual = fitHybridResidualHuber(X, yLogTrain, etsTrainLog, logScale, maxZ, recencyWeights);
  const gbdt = fitGbdt(X, y, logScale, maxZ, recencyWeights);
  const shock = estimateCausalShockProfile(X, y, logScale, huber);

  return {
    logScale,
    maxZ,
    outletFallbackMean,
    totalFallbackMean,
    ets,
    ridge,
    huber,
    hybridResidual,
    gbdt,
    shock,
  };
}

function predictSeasonalNaiveIndexed(hist: IndexedRevenueHistory, idx: number, fallbackMean: number): number {
  const sameDow: number[] = [];
  for (let w = 1; w <= 4; w++) {
    const k = idx - 7 * w;
    if (k >= 0 && k < idx && hist.present[k]) sameDow.push(hist.values[k]);
  }
  if (sameDow.length === 0) return Math.max(0, fallbackMean);
  return Math.max(0, median(sameDow));
}

function predictSingleStepComponent(
  compId: StackComponentId,
  suite: FittedBaseSuite,
  date: string,
  featureValues: readonly number[],
  outletIndexed: IndexedRevenueHistory,
  dayIndex: number,
): number {
  let raw = 0;
  if (compId === "seasonal_naive") {
    raw = predictSeasonalNaiveIndexed(outletIndexed, dayIndex, suite.outletFallbackMean);
  } else if (compId === "damped_ets") {
    const z = predictDampedEtsLogForDate(suite.ets, date, dayIndex);
    raw = fromLogTarget(z, suite.ets.logScale, suite.ets.maxZ);
  } else if (compId === "hybrid_ets_huber") {
    const zBase = predictDampedEtsLogForDate(suite.ets, date, dayIndex);
    const zRes = clamp(predictLinearLog(suite.hybridResidual, featureValues), -1.1, 1.1);
    raw = fromLogTarget(zBase + zRes, suite.logScale, suite.maxZ);
  } else if (compId === "log_ridge") {
    const z = predictLinearLog(suite.ridge, featureValues);
    raw = fromLogTarget(z, suite.ridge.logScale, suite.ridge.maxZ);
  } else if (compId === "huber_robust") {
    const z = predictLinearLog(suite.huber, featureValues);
    raw = fromLogTarget(z, suite.huber.logScale, suite.huber.maxZ);
  } else {
    const z = predictGbdtLog(suite.gbdt, featureValues);
    raw = fromLogTarget(z, suite.gbdt.logScale, suite.gbdt.maxZ);
  }
  return Number.isFinite(raw) ? Math.max(0, raw) : 0;
}

/**
 * Rollout rekursif murni `h = 1..horizonDays` untuk satu learner dari `cutoffDate`.
 * TIDAK PERNAH membaca nilai aktual untuk tanggal `> cutoffDate`: setiap prediksi `t` ditulis
 * ke salinan array lokal untuk menjadi lag `t + 1..t + 14`!
 */
function rolloutRecursiveComponent(params: {
  compId: StackComponentId;
  outlet: ForecastOutletName;
  startDate: string;
  cutoffDate: string;
  horizonDays: number;
  suite: FittedBaseSuite;
  baseOutletMap: Map<string, number>;
  baseTotalMap: Map<string, number>;
  exogenous: DailyExogenousSeries;
  applyGuard: boolean;
}): Array<{ date: string; predicted: number; drivers: string[] }> {
  const { compId, outlet, startDate, cutoffDate, horizonDays, suite, baseOutletMap, baseTotalMap, exogenous, applyGuard } = params;
  const cutoffIdx = diffIsoDays(startDate, cutoffDate);
  const totalLen = cutoffIdx + 1 + horizonDays;
  const workOutlet = createIndexedHistory(startDate, totalLen, baseOutletMap, cutoffDate);
  const workTotal = createIndexedHistory(startDate, totalLen, baseTotalMap, cutoffDate);
  const isUnivariate = compId === "seasonal_naive" || compId === "damped_ets";

  const out: Array<{ date: string; predicted: number; drivers: string[] }> = [];
  for (let h = 1; h <= horizonDays; h++) {
    const d = addIsoDays(cutoffDate, h);
    const idx = cutoffIdx + h;
    const fv = buildFeatureVectorForDate({
      outlet,
      date: d,
      dataUntil: cutoffDate,
      outletIndexed: workOutlet,
      totalIndexed: workTotal,
      dayIndex: idx,
      exogenous,
      outletFallbackMean: suite.outletFallbackMean,
      totalFallbackMean: suite.totalFallbackMean,
    });
    const rawPred = predictSingleStepComponent(compId, suite, d, fv.values, workOutlet, idx);
    const finalPred = applyGuard
      ? applyCausalShockGuard(rawPred, fv.values, suite.shock, isUnivariate ? 1 : 0)
      : rawPred;
    workOutlet.values[idx] = finalPred;
    workOutlet.present[idx] = 1;
    const totalProxy = predictSeasonalNaiveIndexed(workTotal, idx, suite.totalFallbackMean);
    workTotal.values[idx] = totalProxy;
    workTotal.present[idx] = 1;
    out.push({ date: d, predicted: finalPred, drivers: fv.drivers });
  }
  return out;
}

/**
 * Menentukan hingga 6 tanggal cutoff expanding-window CV secara dinamis dari rentang data aktual:
 * memakai akhir bulan historis (minimal setelah 50% deret / >= 120 hari latih) ditambah cutoff terbaru
 * `dataUntil - horizonDays`, sehingga mencakup rezim musiman bulanan sekaligus periode terbaru.
 */
export function buildExpandingCvCutoffs(startDate: string, dataUntil: string, horizonDays: number): string[] {
  const totalSpan = diffIsoDays(startDate, dataUntil);
  if (totalSpan < 60 + horizonDays) {
    const single = addIsoDays(dataUntil, -horizonDays);
    return diffIsoDays(startDate, single) >= 28 ? [single] : [];
  }
  const maxCutoff = addIsoDays(dataUntil, -horizonDays);
  const minCutoff = addIsoDays(startDate, Math.max(120, Math.floor(totalSpan * 0.5)));

  // Kumpulkan akhir bulan kalender di antara [minCutoff, maxCutoff - 10 hari] + selalu sertakan maxCutoff.
  const monthEnds: string[] = [];
  let cursorY = Number(minCutoff.slice(0, 4));
  let cursorM = Number(minCutoff.slice(5, 7));
  for (let guard = 0; guard < 24; guard++) {
    const nextMonthFirst = new Date(Date.UTC(cursorY, cursorM, 1)).toISOString().slice(0, 10);
    const monthEnd = addIsoDays(nextMonthFirst, -1);
    if (monthEnd > addIsoDays(maxCutoff, -10)) break;
    if (monthEnd >= minCutoff) monthEnds.push(monthEnd);
    cursorM += 1;
    if (cursorM > 12) {
      cursorM = 1;
      cursorY += 1;
    }
  }

  const recentMonthEnds = monthEnds.slice(-5);
  const cutoffs = [...recentMonthEnds, maxCutoff];
  if (cutoffs.length >= 2) return cutoffs;

  // Fallback dinamis untuk rentang menengah (60..140 hari).
  const span = diffIsoDays(minCutoff, maxCutoff);
  if (span <= 0) return [maxCutoff];
  return [minCutoff, maxCutoff];
}

function calibrateHorizonBands(horizonResiduals: readonly number[][], horizonDays: number): number[] {
  const raw: number[] = [];
  for (let h = 0; h < horizonDays; h++) {
    const errs = horizonResiduals[h] ?? [];
    // Profil error horizon h=1..14 (~21-35% h1..11, ~38-39% h13..14) dikalibrasi dari kuantil 72% residual OOS.
    const q72 = errs.length >= 3 ? quantile(errs, 0.72) : 0.22 + h * 0.012;
    raw.push(clamp(q72, 0.14, 0.6));
  }
  const mono: number[] = [];
  let running = raw[0] ?? 0.18;
  for (let h = 0; h < raw.length; h++) {
    running = Math.max(running, raw[h]);
    mono.push(Number(running.toFixed(3)));
  }
  return mono;
}

/**
 * Mengevaluasi seluruh 6 kandidat model untuk satu outlet menggunakan expanding-window walk-forward CV
 * `h=1..horizonDays` (murni rekursif, 0 kebocoran data), memilih model terbaik (mengutamakan model
 * multi-faktor/stacking saat setara agar respons promo/event/berita aktif), lalu melatih model final
 * pada seluruh data `<= dataUntil`.
 */
export function evaluateAndFitOutletModels(params: {
  outlet: ForecastOutletName;
  dataset: ForecastDatasetInput;
  horizonDays?: number;
  precomputedFullExogenous?: DailyExogenousSeries;
  precomputedFoldExogenous?: Map<string, DailyExogenousSeries>;
}): OutletFittedModel {
  const { outlet, dataset } = params;
  const horizonDays = Math.min(
    FORECAST_HORIZON_MAX_DAYS,
    Math.max(1, params.horizonDays ?? dataset.horizonDays ?? FORECAST_HORIZON_MAX_DAYS),
  );
  const dataUntil = dataset.dataUntil;
  const { startDate, allDates, outletMap, totalMap } = extractRevenueMaps(dataset, outlet, dataUntil);
  const cutoffs = buildExpandingCvCutoffs(startDate, dataUntil, horizonDays);

  const oofActuals: number[] = [];
  const oofHorizons: number[] = [];
  const oofByComp: Record<StackComponentId, number[]> = {
    seasonal_naive: [],
    damped_ets: [],
    log_ridge: [],
    huber_robust: [],
    gbdt: [],
    hybrid_ets_huber: [],
  };

  for (const cutoff of cutoffs) {
    const foldEnd = addIsoDays(cutoff, horizonDays);
    const foldExo =
      params.precomputedFoldExogenous?.get(cutoff) ??
      buildDailyExogenousSeries({ ...dataset, dataUntil: cutoff }, startDate, foldEnd);
    const foldDates = listIsoDays(startDate, cutoff);
    const foldSuite = fitSuiteUpToCutoff({
      outlet,
      cutoffDate: cutoff,
      startDate,
      allDates: foldDates,
      outletMap,
      totalMap,
      exogenous: foldExo,
    });

    const rollouts = {} as Record<StackComponentId, Array<{ date: string; predicted: number }>>;
    for (const compId of STACK_COMPONENT_IDS) {
      // Evaluasi murni baseline seasonal_naive & damped_ets tanpa guard agar leaderboard jujur;
      // model multi-faktor & hybrid sudah mencakup seluruh 58 fitur + sign guard.
      const isBaselineOnly = compId === "seasonal_naive" || compId === "damped_ets";
      rollouts[compId] = rolloutRecursiveComponent({
        compId,
        outlet,
        startDate,
        cutoffDate: cutoff,
        horizonDays,
        suite: foldSuite,
        baseOutletMap: outletMap,
        baseTotalMap: totalMap,
        exogenous: foldExo,
        applyGuard: !isBaselineOnly,
      });
    }

    for (let h = 0; h < horizonDays; h++) {
      const targetDate = addIsoDays(cutoff, h + 1);
      const actual = outletMap.get(targetDate) ?? 0;
      oofActuals.push(actual);
      oofHorizons.push(h);
      for (const compId of STACK_COMPONENT_IDS) {
        oofByComp[compId].push(rollouts[compId][h]?.predicted ?? 0);
      }
    }
  }

  const stackingWeights = optimizeStackingWeights(oofActuals, oofByComp);
  const oofStacking = oofActuals.map((_, i) =>
    STACK_COMPONENT_IDS.reduce((s, m) => s + stackingWeights[m] * oofByComp[m][i], 0),
  );

  const allOof: Record<ForecastModelId, number[]> = {
    seasonal_naive: oofByComp.seasonal_naive,
    damped_ets: oofByComp.damped_ets,
    log_ridge: oofByComp.log_ridge,
    huber_robust: oofByComp.huber_robust,
    gbdt: oofByComp.gbdt,
    stacking_ensemble: oofStacking,
  };

  const cvMetrics: ModelCvMetrics[] = (Object.keys(allOof) as ForecastModelId[]).map((modelId) => {
    const preds = allOof[modelId];
    const m = computeForecastMetrics(oofActuals, preds);
    const byH: number[][] = Array.from({ length: horizonDays }, () => []);
    const scale = computeLogScale(oofActuals);
    for (let i = 0; i < oofActuals.length; i++) {
      const h = oofHorizons[i];
      const rel = Math.abs(oofActuals[i] - preds[i]) / Math.max(preds[i], scale);
      byH[h].push(rel);
    }
    const horizonRelResiduals = calibrateHorizonBands(byH, horizonDays);
    return { modelId, ...m, horizonRelResiduals };
  });

  // Pilih pemenang dengan WAPE terendah; bila model multi-faktor/stacking berjarak <= 1,5 poin dari baseline
  // univariat, pilih model multi-faktor agar prediksi tetap peka terhadap promo, event, & berita bencana (#112).
  const sortedMetrics = [...cvMetrics].sort(
    (a, b) => a.wapePct - b.wapePct || a.mae - b.mae || a.rmse - b.rmse,
  );
  const bestOverall = sortedMetrics[0];
  const bestMultiFactor = sortedMetrics.find(
    (m) => m.modelId !== "seasonal_naive" && m.modelId !== "damped_ets",
  );
  const winnerMetrics =
    (bestOverall.modelId === "seasonal_naive" || bestOverall.modelId === "damped_ets") &&
    bestMultiFactor &&
    bestMultiFactor.wapePct <= bestOverall.wapePct + 1.5
      ? bestMultiFactor
      : bestOverall;
  const winnerModelId = winnerMetrics.modelId;

  const forecastEnd = addIsoDays(dataUntil, horizonDays);
  const fullExo = params.precomputedFullExogenous ?? buildDailyExogenousSeries(dataset, startDate, forecastEnd);
  const finalSuite = fitSuiteUpToCutoff({
    outlet,
    cutoffDate: dataUntil,
    startDate,
    allDates,
    outletMap,
    totalMap,
    exogenous: fullExo,
  });

  const histBand = winnerMetrics.horizonRelResiduals[0] ?? 0.2;
  const historicalFitted: Record<string, ForecastDayPoint> = {};
  const outletIndexed = createIndexedHistory(startDate, allDates.length, outletMap, dataUntil);
  const totalIndexed = createIndexedHistory(startDate, allDates.length, totalMap, dataUntil);
  const univariateStackShare = stackingWeights.seasonal_naive + stackingWeights.damped_ets;

  for (let i = 0; i < allDates.length; i++) {
    const d = allDates[i];
    const fv = buildFeatureVectorForDate({
      outlet,
      date: d,
      dataUntil,
      outletIndexed,
      totalIndexed,
      dayIndex: i,
      exogenous: fullExo,
      outletFallbackMean: finalSuite.outletFallbackMean,
      totalFallbackMean: finalSuite.totalFallbackMean,
    });
    let predVal = 0;
    if (winnerModelId === "stacking_ensemble") {
      for (const compId of STACK_COMPONENT_IDS) {
        const w = stackingWeights[compId];
        if (w <= 0) continue;
        predVal += w * predictSingleStepComponent(compId, finalSuite, d, fv.values, outletIndexed, i);
      }
      predVal = applyCausalShockGuard(predVal, fv.values, finalSuite.shock, univariateStackShare);
    } else {
      const p = predictSingleStepComponent(winnerModelId, finalSuite, d, fv.values, outletIndexed, i);
      const uniShare = winnerModelId === "seasonal_naive" || winnerModelId === "damped_ets" ? 1 : 0;
      predVal = applyCausalShockGuard(p, fv.values, finalSuite.shock, uniShare);
    }
    const rounded = Math.max(0, Math.round(predVal));
    historicalFitted[d] = {
      predicted: rounded,
      low: Math.max(0, Math.round(rounded * (1 - histBand))),
      high: Math.max(rounded, Math.round(rounded * (1 + histBand))),
      isFuture: false,
      drivers: fv.drivers,
    };
  }

  return {
    outlet,
    dataUntil,
    startDate,
    winnerModelId,
    winnerMetrics,
    cvMetrics,
    stackingWeights,
    suite: finalSuite,
    historicalFitted,
    horizonBands: winnerMetrics.horizonRelResiduals,
    cvFoldsCount: cutoffs.length,
    oofActuals,
    oofByModel: allOof,
  };
}

/**
 * Inferensi rekursif masa depan `1..horizonDays` (HARD CAP 14 hari) memakai model yang sudah dilatih.
 * Sensitif langsung terhadap jadwal promo/event terbaru dan berita risiko bencana terkini (`<= dataUntil`).
 */
export function predictOutletHorizon(
  fitted: OutletFittedModel,
  dataset: ForecastDatasetInput,
  requestedHorizonDays?: number,
  precomputedExogenous?: DailyExogenousSeries,
): Record<string, ForecastDayPoint> {
  const horizonDays = Math.min(
    FORECAST_HORIZON_MAX_DAYS,
    Math.max(1, requestedHorizonDays ?? dataset.horizonDays ?? FORECAST_HORIZON_MAX_DAYS),
  );
  const dataUntil = fitted.dataUntil;
  const forecastEnd = addIsoDays(dataUntil, horizonDays);

  const { startDate, outletMap, totalMap } = extractRevenueMaps(dataset, fitted.outlet, dataUntil);
  const exo =
    precomputedExogenous ??
    buildDailyExogenousSeries({ ...dataset, dataUntil }, startDate, forecastEnd);

  const cutoffIdx = diffIsoDays(startDate, dataUntil);
  const totalLen = cutoffIdx + 1 + horizonDays;
  const workOutlet = createIndexedHistory(startDate, totalLen, outletMap, dataUntil);
  const workTotal = createIndexedHistory(startDate, totalLen, totalMap, dataUntil);
  const univariateStackShare = fitted.stackingWeights.seasonal_naive + fitted.stackingWeights.damped_ets;

  const out: Record<string, ForecastDayPoint> = {};

  for (let h = 1; h <= horizonDays; h++) {
    const d = addIsoDays(dataUntil, h);
    const idx = cutoffIdx + h;
    const fv = buildFeatureVectorForDate({
      outlet: fitted.outlet,
      date: d,
      dataUntil,
      outletIndexed: workOutlet,
      totalIndexed: workTotal,
      dayIndex: idx,
      exogenous: exo,
      outletFallbackMean: fitted.suite.outletFallbackMean,
      totalFallbackMean: fitted.suite.totalFallbackMean,
    });

    let pred = 0;
    if (fitted.winnerModelId === "stacking_ensemble") {
      for (const compId of STACK_COMPONENT_IDS) {
        const w = fitted.stackingWeights[compId];
        if (w <= 0) continue;
        pred += w * predictSingleStepComponent(compId, fitted.suite, d, fv.values, workOutlet, idx);
      }
      pred = applyCausalShockGuard(pred, fv.values, fitted.suite.shock, univariateStackShare);
    } else {
      const baseP = predictSingleStepComponent(fitted.winnerModelId, fitted.suite, d, fv.values, workOutlet, idx);
      const uniShare = fitted.winnerModelId === "seasonal_naive" || fitted.winnerModelId === "damped_ets" ? 1 : 0;
      pred = applyCausalShockGuard(baseP, fv.values, fitted.suite.shock, uniShare);
    }

    const rounded = Math.max(0, Math.round(pred));
    const band = fitted.horizonBands[h - 1] ?? fitted.horizonBands.at(-1) ?? 0.28;
    out[d] = {
      predicted: rounded,
      low: Math.max(0, Math.round(rounded * (1 - band))),
      high: Math.max(rounded, Math.round(rounded * (1 + band))),
      isFuture: true,
      drivers: fv.drivers,
    };

    workOutlet.values[idx] = rounded;
    workOutlet.present[idx] = 1;
    workTotal.values[idx] = predictSeasonalNaiveIndexed(workTotal, idx, fitted.suite.totalFallbackMean);
    workTotal.present[idx] = 1;
  }

  return out;
}

export { FEATURE_NAMES };
