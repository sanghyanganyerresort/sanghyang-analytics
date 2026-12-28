/**
 * Mesin pemodelan & validasi silang Pure-TypeScript untuk prediksi revenue harian multi-faktor
 * berhorizon hingga 30 hari (1 bulan) dengan guard anti-degradasi hyperparameter (base vs tuned)
 * dan seleksi model 100% adaptif.
 *
 * Prinsip inti:
 * - Transformasi scale-stable `z = log1p(y / S)` (`S = max(250_000, 0.35 * median(y_pos))`)
 *   dan z-score clip `[-3.5, +3.5]` agar stabil pada outlet padat maupun outlet dengan hari Rp 0.
 * - Causal Sign Guard (Projected Coordinate Descent pada model linear & kendala monotonik pada GBDT)
 *   mencegah pembalikan arah kausal (berita bencana/Krakatau <= 0, berita positif/promo/event >= 0).
 * - Guard Base vs Tuned: setiap keluarga model tunable (`damped_ets`, `log_ridge`, `huber_robust`,
 *   `gbdt`, `hybrid_ets_huber`) dievaluasi BOTH varian `base` dan `tuned` (pemilihan hyperparameter
 *   `tuned` strictly di dalam fold latih `<= cutoff`, 0% kebocoran) pada expanding-window CV h=1..30.
 *   Bila error CV `tuned` >= `base`, hasil tuning DITOLAK otomatis dan varian `base` dipakai.
 * - Seleksi 100% adaptif: seluruh 6 kandidat model (`seasonal_naive`, `damped_ets`, `log_ridge`,
 *   `huber_robust`, `gbdt`, `stacking_ensemble` dengan evaluasi Leave-One-Fold-Out jujur) dinilai
 *   adil; pemenang dipilih murni berdasarkan CV WAPE terendah (tie-break MAE, lalu RMSE).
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
  type ModelTuningAuditEntry,
  type TunableModelId,
} from "./types";

export const ALL_BASE_MODEL_IDS = [
  "seasonal_naive",
  "damped_ets",
  "log_ridge",
  "huber_robust",
  "gbdt",
] as const;

export type BaseModelId = (typeof ALL_BASE_MODEL_IDS)[number];

/** Lima keluarga model yang memiliki hyperparameter dan melalui guard anti-degradasi base vs tuned. */
export const TUNABLE_MODEL_IDS: readonly TunableModelId[] = [
  "damped_ets",
  "log_ridge",
  "huber_robust",
  "gbdt",
  "hybrid_ets_huber",
] as const;

/** Learner internal untuk stacking, termasuk lapisan Hybrid ETS + Residual Multi-Faktor Huber. */
const STACK_COMPONENT_IDS = [...ALL_BASE_MODEL_IDS, "hybrid_ets_huber"] as const;
type StackComponentId = (typeof STACK_COMPONENT_IDS)[number];

/* ----------------------------- Konfigurasi Base Kanonis & Ruang Grid Tuning ----------------------------- */

export interface EtsHyperparams {
  alpha: number;
  beta: number;
  gamma: number;
  phi: number;
}

export interface RidgeHyperparams {
  alpha: number;
}

export interface HuberHyperparams {
  alpha: number;
  deltaMult: number;
}

export interface HybridHyperparams {
  alpha: number;
}

export interface GbdtHyperparams {
  maxDepth: number;
  nTrees: number;
  learningRate: number;
  lambdaL2: number;
  minLeafSamples: number;
}

export const BASE_ETS_CONFIG: Readonly<EtsHyperparams> = {
  alpha: 0.1,
  beta: 0.015,
  gamma: 0.12,
  phi: 0.85,
};

export const TUNED_ETS_GRID: readonly EtsHyperparams[] = [
  { alpha: 0.06, beta: 0.01, gamma: 0.08, phi: 0.8 },
  { alpha: 0.1, beta: 0.015, gamma: 0.12, phi: 0.85 },
  { alpha: 0.14, beta: 0.02, gamma: 0.16, phi: 0.85 },
  { alpha: 0.08, beta: 0.01, gamma: 0.18, phi: 0.78 },
  { alpha: 0.18, beta: 0.02, gamma: 0.1, phi: 0.88 },
];

export const BASE_RIDGE_CONFIG: Readonly<RidgeHyperparams> = { alpha: 50 };

export const TUNED_RIDGE_GRID: readonly RidgeHyperparams[] = [
  { alpha: 20 },
  { alpha: 50 },
  { alpha: 100 },
  { alpha: 180 },
  { alpha: 300 },
];

export const BASE_HUBER_CONFIG: Readonly<HuberHyperparams> = {
  alpha: 45,
  deltaMult: 1.25,
};

export const TUNED_HUBER_GRID: readonly HuberHyperparams[] = [
  { alpha: 30, deltaMult: 1.25 },
  { alpha: 45, deltaMult: 1.25 },
  { alpha: 90, deltaMult: 1.25 },
  { alpha: 160, deltaMult: 1.25 },
  { alpha: 90, deltaMult: 1.0 },
];

export const BASE_HYBRID_CONFIG: Readonly<HybridHyperparams> = { alpha: 75 };

export const TUNED_HYBRID_GRID: readonly HybridHyperparams[] = [
  { alpha: 45 },
  { alpha: 75 },
  { alpha: 140 },
  { alpha: 240 },
];

export const BASE_GBDT_CONFIG: Readonly<GbdtHyperparams> = {
  maxDepth: 3,
  nTrees: 34,
  learningRate: 0.075,
  lambdaL2: 5,
  minLeafSamples: 7,
};

export const TUNED_GBDT_MAX_DEPTHS = [2, 3] as const;
export const TUNED_GBDT_N_TREES = [24, 34, 46] as const;
export const TUNED_GBDT_LEARNING_RATES = [0.055, 0.075] as const;
export const TUNED_GBDT_LAMBDA_L2S = [5, 12] as const;

export const TUNED_GBDT_GRID: readonly GbdtHyperparams[] = (() => {
  const grid: GbdtHyperparams[] = [];
  for (const maxDepth of TUNED_GBDT_MAX_DEPTHS) {
    for (const learningRate of TUNED_GBDT_LEARNING_RATES) {
      for (const lambdaL2 of TUNED_GBDT_LAMBDA_L2S) {
        for (const nTrees of TUNED_GBDT_N_TREES) {
          grid.push({ maxDepth, nTrees, learningRate, lambdaL2, minLeafSamples: 7 });
        }
      }
    }
  }
  return grid;
})();

/**
 * Batas tanda kausal per indeks fitur (ditegakkan di Projected Coordinate Descent & split monotonik GBDT):
 * `-1` memaksa efek `<= 0` (risiko berita bencana/Krakatau), `+1` memaksa `>= 0` (promo/event/berita positif),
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

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const s = Float64Array.from(values).sort();
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

function medianFloat64(values: Float64Array): number {
  const n = values.length;
  if (n === 0) return 0;
  const s = Float64Array.from(values).sort();
  const m = n >> 1;
  return (n & 1) === 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const s = Float64Array.from(values).sort();
  const pos = clamp(q, 0, 1) * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return s[lo];
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

function toParamRecord(obj: object): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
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

/**
 * Guard Anti-Degradasi Mutlak untuk hyperparameter tuning:
 * mengembalikan true HANYA bila varian `tuned` secara ketat lebih baik daripada `base`
 * menurut CV WAPE (tie-break MAE, lalu RMSE). Bila sama atau lebih buruk, tolak `tuned`!
 */
export function isTunedBetterThanBase(
  baseMetrics: ForecastMetricsSummary,
  tunedMetrics: ForecastMetricsSummary,
): boolean {
  if (tunedMetrics.wapePct < baseMetrics.wapePct) return true;
  if (tunedMetrics.wapePct > baseMetrics.wapePct) return false;
  if (tunedMetrics.mae < baseMetrics.mae) return true;
  if (tunedMetrics.mae > baseMetrics.mae) return false;
  return tunedMetrics.rmse < baseMetrics.rmse;
}

/**
 * Membandingkan prediksi OOF `base` vs `tuned` pada data aktual CV yang sama,
 * memilih varian terbaik tanpa pernah menerima degradasi error, dan menghasilkan jejak audit.
 */
export function selectGuardedModelVariant(params: {
  modelId: TunableModelId;
  actuals: readonly number[];
  basePreds: readonly number[];
  tunedPreds: readonly number[];
  baseParams: Record<string, number>;
  tunedParams: Record<string, number>;
}): {
  selectedVariant: "base" | "tuned";
  selectedPreds: number[];
  audit: ModelTuningAuditEntry;
} {
  const baseM = computeForecastMetrics(params.actuals, params.basePreds);
  const tunedM = computeForecastMetrics(params.actuals, params.tunedPreds);
  const acceptTuned = params.actuals.length > 0 && isTunedBetterThanBase(baseM, tunedM);
  const selectedVariant: "base" | "tuned" = acceptTuned ? "tuned" : "base";

  return {
    selectedVariant,
    selectedPreds: acceptTuned ? [...params.tunedPreds] : [...params.basePreds],
    audit: {
      modelId: params.modelId,
      baseWapePct: baseM.wapePct,
      tunedWapePct: tunedM.wapePct,
      baseMae: Math.round(baseM.mae),
      tunedMae: Math.round(tunedM.mae),
      baseRmse: Math.round(baseM.rmse),
      tunedRmse: Math.round(tunedM.rmse),
      selectedVariant,
      chosenParams: acceptTuned ? { ...params.tunedParams } : { ...params.baseParams },
    },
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
    // Ambang sd < 1e-4 -> 1.0 mencegah ledakan z-score pada fitur nyaris konstan.
    stds[j] = s >= 1e-4 ? s : 1;
  }
  return { means, stds };
}

function transformStandardized(row: readonly number[], std: Standardizer): Float64Array {
  const out = new Float64Array(row.length);
  for (let j = 0; j < row.length; j++) {
    out[j] = std.stds[j] >= 1e-4 ? clamp((row[j] - std.means[j]) / std.stds[j], -3.5, 3.5) : 0;
  }
  return out;
}

interface NormalEquations {
  dim: number;
  A0: Float64Array[];
  b0: Float64Array;
}

/** Pra-hitung matriks normal `(Z^T W Z, Z^T W y)` sekali agar pencarian grid `alpha` berjalan 10x lebih cepat. */
function assembleNormalEquations(
  Z: readonly ArrayLike<number>[],
  yTarget: readonly number[],
  sampleWeights: readonly number[],
): NormalEquations {
  const n = Z.length;
  const p = Z[0]?.length ?? 0;
  const dim = p + 1;
  const A0: Float64Array[] = Array.from({ length: dim }, () => new Float64Array(dim));
  const b0 = new Float64Array(dim);
  const A0Row0 = A0[0];

  for (let i = 0; i < n; i++) {
    const w = sampleWeights[i];
    if (w <= 0) continue;
    const row = Z[i];
    const yi = yTarget[i];

    A0Row0[0] += w;
    b0[0] += w * yi;
    for (let j = 0; j < p; j++) {
      const rj = row[j];
      if (rj === 0) continue;
      const wj = w * rj;
      A0Row0[j + 1] += wj;
      A0[j + 1][0] += wj;
      b0[j + 1] += wj * yi;
      const aj = A0[j + 1];
      for (let k = j; k < p; k++) {
        aj[k + 1] += wj * row[k];
      }
    }
  }

  for (let j = 0; j < p; j++) {
    const aj = A0[j + 1];
    for (let k = j + 1; k < p; k++) {
      A0[k + 1][j + 1] = aj[k + 1];
    }
  }

  return { dim, A0, b0 };
}

/**
 * Menyelesaikan `(A0 + alpha * I_p) beta = b0` dengan Projected Coordinate Descent
 * yang menegakkan Causal Sign Guard (`CAUSAL_SIGN_CONSTRAINTS`).
 */
function solveSignConstrainedRidgeFromNormal(
  normal: NormalEquations,
  alpha: number,
  initialBeta?: Float64Array,
): { intercept: number; weights: number[]; beta: Float64Array } {
  const { dim, A0, b0 } = normal;
  const p = dim - 1;
  const beta = initialBeta && initialBeta.length === dim ? Float64Array.from(initialBeta) : new Float64Array(dim);
  const diag0 = A0[0][0] + 1e-6;
  if (!initialBeta && diag0 > 0) {
    beta[0] = b0[0] / diag0;
  }

  for (let sweep = 0; sweep < 28; sweep++) {
    let maxDelta = 0;
    for (let j = 0; j < dim; j++) {
      const aj = A0[j];
      const ajj = aj[j];
      const reg = j === 0 ? 1e-6 : alpha;
      const diag = ajj + reg;
      if (diag <= 1e-12) continue;
      let dot = -ajj * beta[j];
      for (let k = 0; k < dim; k++) {
        dot += aj[k] * beta[k];
      }
      let next = (b0[j] - dot) / diag;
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
    if (maxDelta < 1e-4) break;
  }

  const weights = new Array<number>(p);
  for (let j = 0; j < p; j++) weights[j] = beta[j + 1];
  return { intercept: beta[0], weights, beta };
}

function solveSignConstrainedRidgeCore(
  Z: readonly ArrayLike<number>[],
  yTarget: readonly number[],
  sampleWeights: readonly number[],
  alpha: number,
  initialBeta?: Float64Array,
): { intercept: number; weights: number[]; beta: Float64Array } {
  const normal = assembleNormalEquations(Z, yTarget, sampleWeights);
  return solveSignConstrainedRidgeFromNormal(normal, alpha, initialBeta);
}

export interface LinearModelState {
  standardizer: Standardizer;
  intercept: number;
  weights: number[];
  logScale: number;
  maxZ: number;
}

function predictLinearLog(
  model: Pick<LinearModelState, "standardizer" | "intercept" | "weights">,
  x: readonly number[],
): number {
  let sum = model.intercept;
  const { means, stds } = model.standardizer;
  for (let j = 0; j < model.weights.length; j++) {
    const zj = stds[j] >= 1e-4 ? clamp((x[j] - means[j]) / stds[j], -3.5, 3.5) : 0;
    sum += model.weights[j] * zj;
  }
  return sum;
}

/** Konteks matriks fitur terstandarisasi yang dihitung sekali per fold dan dipakai ulang lintas learner linear. */
interface FoldLinearContext {
  standardizer: Standardizer;
  Z: Float64Array[];
  yLog: number[];
  normalFull: NormalEquations;
  hasInnerSplit: boolean;
  split: number;
  Ztr: Float64Array[];
  yLogTr: number[];
  wTr: number[];
  Zva: Float64Array[];
  yva: number[];
  normalTr: NormalEquations | null;
}

function prepareFoldLinearContext(
  X: readonly number[][],
  y: readonly number[],
  logScale: number,
  recencyWeights: readonly number[],
): FoldLinearContext {
  const standardizer = fitStandardizer(X);
  const Z = X.map((row) => transformStandardized(row, standardizer));
  const yLog = y.map((v) => toLogTarget(v, logScale));
  const normalFull = assembleNormalEquations(Z, yLog, recencyWeights);

  const hasInnerSplit = X.length >= 60;
  if (!hasInnerSplit) {
    return {
      standardizer,
      Z,
      yLog,
      normalFull,
      hasInnerSplit: false,
      split: X.length,
      Ztr: [],
      yLogTr: [],
      wTr: [],
      Zva: [],
      yva: [],
      normalTr: null,
    };
  }

  // Validasi dalam kronologis murni (maks 30 hari ekor fold latih, standardizer hanya dari [0..split)).
  const valSize = Math.min(30, Math.floor(X.length * 0.2));
  const split = X.length - valSize;
  const stdTr = fitStandardizer(X.slice(0, split));
  const Ztr = X.slice(0, split).map((row) => transformStandardized(row, stdTr));
  const yLogTr = yLog.slice(0, split);
  const wTr = recencyWeights.slice(0, split);
  const Zva = X.slice(split).map((row) => transformStandardized(row, stdTr));
  const yva = y.slice(split);
  const normalTr = assembleNormalEquations(Ztr, yLogTr, wTr);

  return {
    standardizer,
    Z,
    yLog,
    normalFull,
    hasInnerSplit: true,
    split,
    Ztr,
    yLogTr,
    wTr,
    Zva,
    yva,
    normalTr,
  };
}

function fitLogRidgeWithConfig(
  ctx: FoldLinearContext,
  logScale: number,
  maxZ: number,
  cfg: RidgeHyperparams,
): LinearModelState {
  const core = solveSignConstrainedRidgeFromNormal(ctx.normalFull, cfg.alpha);
  return {
    standardizer: ctx.standardizer,
    intercept: core.intercept,
    weights: core.weights,
    logScale,
    maxZ,
  };
}

function fitLogRidgeTuned(
  ctx: FoldLinearContext,
  logScale: number,
  maxZ: number,
): { state: LinearModelState; params: RidgeHyperparams } {
  let bestCfg: RidgeHyperparams = { ...BASE_RIDGE_CONFIG };

  if (ctx.hasInnerSplit && ctx.normalTr) {
    let bestErr = Infinity;
    let warm: Float64Array | undefined;
    for (const cfg of TUNED_RIDGE_GRID) {
      const core = solveSignConstrainedRidgeFromNormal(ctx.normalTr, cfg.alpha, warm);
      warm = core.beta;
      let absErr = 0;
      for (let i = 0; i < ctx.Zva.length; i++) {
        let zHat = core.intercept;
        const zRow = ctx.Zva[i];
        for (let j = 0; j < core.weights.length; j++) zHat += core.weights[j] * zRow[j];
        absErr += Math.abs(ctx.yva[i] - fromLogTarget(zHat, logScale, maxZ));
      }
      if (absErr < bestErr) {
        bestErr = absErr;
        bestCfg = cfg;
      }
    }
  }

  return {
    state: fitLogRidgeWithConfig(ctx, logScale, maxZ, bestCfg),
    params: { ...bestCfg },
  };
}

function fitHuberOnTarget(
  Z: readonly ArrayLike<number>[],
  yTarget: readonly number[],
  recencyWeights: readonly number[],
  alpha: number,
  iterations = 6,
  deltaMult = 1.25,
  initialBeta?: Float64Array,
  initialNormal?: NormalEquations,
): { intercept: number; weights: number[]; beta: Float64Array } {
  const n = Z.length;
  let core = initialNormal
    ? solveSignConstrainedRidgeFromNormal(initialNormal, alpha, initialBeta)
    : solveSignConstrainedRidgeCore(Z, yTarget, recencyWeights, alpha, initialBeta);
  const absRes = new Float64Array(n);
  const prevW = Float64Array.from(recencyWeights);
  const nextW = new Array<number>(n);

  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < n; i++) {
      let zHat = core.intercept;
      const row = Z[i];
      for (let j = 0; j < core.weights.length; j++) zHat += core.weights[j] * row[j];
      absRes[i] = Math.abs(yTarget[i] - zHat);
    }
    const mad = Math.max(0.06, medianFloat64(absRes) * 1.4826);
    const delta = deltaMult * mad;

    let maxWDelta = 0;
    for (let i = 0; i < n; i++) {
      const r = absRes[i];
      const nw = recencyWeights[i] * (r <= delta ? 1 : delta / r);
      const d = Math.abs(nw - prevW[i]);
      if (d > maxWDelta) maxWDelta = d;
      prevW[i] = nw;
      nextW[i] = nw;
    }
    if (iter > 0 && maxWDelta < 2e-3) break;
    core = solveSignConstrainedRidgeCore(Z, yTarget, nextW, alpha, core.beta);
  }
  return core;
}

function fitHuberRobustWithConfig(
  ctx: FoldLinearContext,
  logScale: number,
  maxZ: number,
  recencyWeights: readonly number[],
  cfg: HuberHyperparams,
): LinearModelState {
  const core = fitHuberOnTarget(ctx.Z, ctx.yLog, recencyWeights, cfg.alpha, 6, cfg.deltaMult, undefined, ctx.normalFull);
  return {
    standardizer: ctx.standardizer,
    intercept: core.intercept,
    weights: core.weights,
    logScale,
    maxZ,
  };
}

function fitHuberRobustTuned(
  ctx: FoldLinearContext,
  logScale: number,
  maxZ: number,
  recencyWeights: readonly number[],
): { state: LinearModelState; params: HuberHyperparams } {
  let bestCfg: HuberHyperparams = { ...BASE_HUBER_CONFIG };

  if (ctx.hasInnerSplit) {
    let bestErr = Infinity;
    let warm: Float64Array | undefined;
    for (const cfg of TUNED_HUBER_GRID) {
      const core = fitHuberOnTarget(
        ctx.Ztr,
        ctx.yLogTr,
        ctx.wTr,
        cfg.alpha,
        3,
        cfg.deltaMult,
        warm,
        ctx.normalTr ?? undefined,
      );
      warm = core.beta;
      let absErr = 0;
      for (let i = 0; i < ctx.Zva.length; i++) {
        let zHat = core.intercept;
        const zRow = ctx.Zva[i];
        for (let j = 0; j < core.weights.length; j++) zHat += core.weights[j] * zRow[j];
        absErr += Math.abs(ctx.yva[i] - fromLogTarget(zHat, logScale, maxZ));
      }
      if (absErr < bestErr) {
        bestErr = absErr;
        bestCfg = cfg;
      }
    }
  }

  return {
    state: fitHuberRobustWithConfig(ctx, logScale, maxZ, recencyWeights, bestCfg),
    params: { ...bestCfg },
  };
}

/** Lapisan Residual Multi-Faktor Huber di atas baseline `damped_ets`. */
function fitHybridResidualHuberWithConfig(
  ctx: FoldLinearContext,
  etsOneStepLog: readonly number[],
  logScale: number,
  maxZ: number,
  recencyWeights: readonly number[],
  cfg: HybridHyperparams,
): LinearModelState {
  const residuals = ctx.yLog.map((yl, i) => clamp(yl - etsOneStepLog[i], -1.8, 1.8));
  const core = fitHuberOnTarget(ctx.Z, residuals, recencyWeights, cfg.alpha, 5, 1.25);
  return {
    standardizer: ctx.standardizer,
    intercept: core.intercept,
    weights: core.weights,
    logScale,
    maxZ,
  };
}

function fitHybridResidualHuberTuned(
  ctx: FoldLinearContext,
  etsOneStepLog: readonly number[],
  logScale: number,
  maxZ: number,
  recencyWeights: readonly number[],
): { state: LinearModelState; params: HybridHyperparams } {
  let bestCfg: HybridHyperparams = { ...BASE_HYBRID_CONFIG };

  if (ctx.hasInnerSplit) {
    const residuals = ctx.yLog.map((yl, i) => clamp(yl - etsOneStepLog[i], -1.8, 1.8));
    const resTr = residuals.slice(0, ctx.split);
    const etsValLog = etsOneStepLog.slice(ctx.split);
    const resNormalTr = assembleNormalEquations(ctx.Ztr, resTr, ctx.wTr);
    let bestErr = Infinity;
    let warm: Float64Array | undefined;

    for (const cfg of TUNED_HYBRID_GRID) {
      const core = fitHuberOnTarget(ctx.Ztr, resTr, ctx.wTr, cfg.alpha, 3, 1.25, warm, resNormalTr);
      warm = core.beta;
      let absErr = 0;
      for (let i = 0; i < ctx.Zva.length; i++) {
        let zRes = core.intercept;
        const zRow = ctx.Zva[i];
        for (let j = 0; j < core.weights.length; j++) zRes += core.weights[j] * zRow[j];
        const zTot = etsValLog[i] + clamp(zRes, -1.1, 1.1);
        absErr += Math.abs(ctx.yva[i] - fromLogTarget(zTot, logScale, maxZ));
      }
      if (absErr < bestErr) {
        bestErr = absErr;
        bestCfg = cfg;
      }
    }
  }

  return {
    state: fitHybridResidualHuberWithConfig(ctx, etsOneStepLog, logScale, maxZ, recencyWeights, bestCfg),
    params: { ...bestCfg },
  };
}

/* ----------------------------- Histogram GBDT Teroptimasi (Pure TS + Kendala Monotonik) ----------------------------- */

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

interface PrebinnedMatrix {
  n: number;
  p: number;
  binThresholds: number[][];
  binnedX: Uint8Array[];
  activeFeatures: Int32Array;
  activeBinCounts: Int32Array;
  activeBinOffsets: Int32Array;
  totalHistSlots: number;
}

const GBDT_NUM_BINS = 16;

function prebinFeatures(X: readonly number[][]): PrebinnedMatrix {
  const n = X.length;
  const p = X[0]?.length ?? 0;
  const binThresholds: number[][] = new Array(p);
  const binnedX: Uint8Array[] = new Array(p);
  const activeList: number[] = [];
  const binCounts: number[] = [];
  const binOffsets: number[] = [];
  let totalHistSlots = 0;

  for (let j = 0; j < p; j++) {
    const col = new Float64Array(n);
    for (let i = 0; i < n; i++) col[i] = X[i][j];
    const sorted = Float64Array.from(col).sort();
    const minVal = sorted[0] ?? 0;
    const maxVal = sorted[n - 1] ?? 0;

    const thresholds: number[] = [];
    if (n > 0 && maxVal > minVal + 1e-12) {
      for (let b = 1; b < GBDT_NUM_BINS; b++) {
        const v = sorted[Math.floor((b * (n - 1)) / GBDT_NUM_BINS)];
        if (v >= maxVal - 1e-12) continue;
        if (thresholds.length === 0 || v > thresholds[thresholds.length - 1] + 1e-12) {
          thresholds.push(v);
        }
      }
      if (thresholds.length === 0) {
        thresholds.push(minVal);
      }
    }

    binThresholds[j] = thresholds;
    const bCol = new Uint8Array(n);
    const tLen = thresholds.length;
    if (tLen > 0) {
      activeList.push(j);
      const nb = tLen + 1;
      binCounts.push(nb);
      binOffsets.push(totalHistSlots);
      totalHistSlots += nb;
      for (let i = 0; i < n; i++) {
        const val = col[i];
        let idx = 0;
        while (idx < tLen && val > thresholds[idx]) idx++;
        bCol[i] = idx;
      }
    }
    binnedX[j] = bCol;
  }

  return {
    n,
    p,
    binThresholds,
    binnedX,
    activeFeatures: Int32Array.from(activeList),
    activeBinCounts: Int32Array.from(binCounts),
    activeBinOffsets: Int32Array.from(binOffsets),
    totalHistSlots,
  };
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

/** Buffer pra-alokasi yang dipakai ulang di seluruh pohon & kedalaman (0 alokasi per simpul + histogram subtraction). */
interface GbdtTreeBuildContext {
  binned: PrebinnedMatrix;
  grad: Float64Array;
  hess: Float64Array;
  pred: Float64Array;
  learningRate: number;
  maxDepth: number;
  minLeafSamples: number;
  lambdaL2: number;
  nodeG: Float64Array;
  nodeH: Float64Array;
  leftPool: Int32Array[];
  rightPool: Int32Array[];
  histGPool: Float64Array[];
  histHPool: Float64Array[];
  histCPool: Int32Array[];
}

function fillHistogramsForNode(
  ctx: GbdtTreeBuildContext,
  indices: Int32Array,
  len: number,
  isRoot: boolean,
  outG: Float64Array,
  outH: Float64Array,
  outC: Int32Array,
): void {
  const { binned, grad, hess, nodeG, nodeH } = ctx;
  const { activeFeatures, activeBinOffsets, binnedX, totalHistSlots } = binned;
  outG.fill(0, 0, totalHistSlots);
  outH.fill(0, 0, totalHistSlots);
  outC.fill(0, 0, totalHistSlots);

  const nActive = activeFeatures.length;
  if (isRoot) {
    for (let aj = 0; aj < nActive; aj++) {
      const bCol = binnedX[activeFeatures[aj]];
      const off = activeBinOffsets[aj];
      for (let i = 0; i < len; i++) {
        const slot = off + bCol[i];
        outG[slot] += grad[i];
        outH[slot] += hess[i];
        outC[slot] += 1;
      }
    }
    return;
  }

  for (let k = 0; k < len; k++) {
    const i = indices[k];
    nodeG[k] = grad[i];
    nodeH[k] = hess[i];
  }
  for (let aj = 0; aj < nActive; aj++) {
    const bCol = binnedX[activeFeatures[aj]];
    const off = activeBinOffsets[aj];
    for (let k = 0; k < len; k++) {
      const slot = off + bCol[indices[k]];
      outG[slot] += nodeG[k];
      outH[slot] += nodeH[k];
      outC[slot] += 1;
    }
  }
}

function buildGbdtNode(
  ctx: GbdtTreeBuildContext,
  indices: Int32Array,
  len: number,
  depth: number,
  loBound: number,
  hiBound: number,
  totalG: number,
  totalH: number,
  parentHistG: Float64Array | null,
  parentHistH: Float64Array | null,
  parentHistC: Int32Array | null,
): TreeNode {
  const { binned, pred, learningRate, maxDepth, minLeafSamples, lambdaL2 } = ctx;
  const clampedLo = Math.max(-1.2, loBound);
  const clampedHi = Math.min(1.2, hiBound);
  const leafValue = clamp(-totalG / (totalH + lambdaL2), clampedLo, clampedHi);

  if (depth >= maxDepth || len < minLeafSamples * 2) {
    const step = learningRate * leafValue;
    for (let k = 0; k < len; k++) pred[indices[k]] += step;
    return { leafValue };
  }

  let histG: Float64Array;
  let histH: Float64Array;
  let histC: Int32Array;
  if (parentHistG && parentHistH && parentHistC) {
    histG = parentHistG;
    histH = parentHistH;
    histC = parentHistC;
  } else {
    histG = ctx.histGPool[depth * 2];
    histH = ctx.histHPool[depth * 2];
    histC = ctx.histCPool[depth * 2];
    fillHistogramsForNode(ctx, indices, len, depth === 0, histG, histH, histC);
  }

  const { activeFeatures, activeBinCounts, activeBinOffsets, binThresholds, binnedX, totalHistSlots } = binned;
  const nActive = activeFeatures.length;
  const parentScore = (totalG * totalG) / (totalH + lambdaL2);
  let bestGain = 1e-5;
  let bestFeat = -1;
  let bestBin = -1;
  let bestLeftVal = leafValue;
  let bestRightVal = leafValue;
  let bestLeftG = 0;
  let bestLeftH = 0;

  for (let aj = 0; aj < nActive; aj++) {
    const j = activeFeatures[aj];
    const nBins = activeBinCounts[aj];
    const off = activeBinOffsets[aj];
    const causalSign = CAUSAL_SIGN_CONSTRAINTS[j];
    let leftG = 0;
    let leftH = 0;
    let leftC = 0;

    for (let b = 0; b < nBins - 1; b++) {
      const slot = off + b;
      leftG += histG[slot];
      leftH += histH[slot];
      leftC += histC[slot];
      const rightC = len - leftC;
      if (leftC < minLeafSamples || rightC < minLeafSamples) continue;
      const rightG = totalG - leftG;
      const rightH = totalH - leftH;

      const lVal = clamp(-leftG / (leftH + lambdaL2), clampedLo, clampedHi);
      const rVal = clamp(-rightG / (rightH + lambdaL2), clampedLo, clampedHi);
      if (causalSign > 0 && rVal < lVal) continue;
      if (causalSign < 0 && rVal > lVal) continue;

      const gain =
        (leftG * leftG) / (leftH + lambdaL2) +
        (rightG * rightG) / (rightH + lambdaL2) -
        parentScore;
      if (gain > bestGain) {
        bestGain = gain;
        bestFeat = j;
        bestBin = b;
        bestLeftVal = lVal;
        bestRightVal = rVal;
        bestLeftG = leftG;
        bestLeftH = leftH;
      }
    }
  }

  if (bestFeat < 0) {
    const step = learningRate * leafValue;
    for (let k = 0; k < len; k++) pred[indices[k]] += step;
    return { leafValue };
  }

  const leftIdx = ctx.leftPool[depth];
  const rightIdx = ctx.rightPool[depth];
  let leftLen = 0;
  let rightLen = 0;
  const bCol = binnedX[bestFeat];
  for (let k = 0; k < len; k++) {
    const i = indices[k];
    if (bCol[i] <= bestBin) leftIdx[leftLen++] = i;
    else rightIdx[rightLen++] = i;
  }

  const chosenSign = CAUSAL_SIGN_CONSTRAINTS[bestFeat];
  const mid = 0.5 * (bestLeftVal + bestRightVal);
  let leftLo = loBound;
  let leftHi = hiBound;
  let rightLo = loBound;
  let rightHi = hiBound;
  if (chosenSign > 0) {
    leftHi = Math.min(hiBound, mid);
    rightLo = Math.max(loBound, mid);
  } else if (chosenSign < 0) {
    leftLo = Math.max(loBound, mid);
    rightHi = Math.min(hiBound, mid);
  }

  const rightG = totalG - bestLeftG;
  const rightH = totalH - bestLeftH;
  const nextDepth = depth + 1;

  // Histogram Subtraction: bangun histogram hanya untuk anak terkecil, anak terbesar = induk - terkecil!
  let leftNode: TreeNode;
  let rightNode: TreeNode;
  if (nextDepth < maxDepth && leftLen >= minLeafSamples * 2 && rightLen >= minLeafSamples * 2) {
    const smallG = ctx.histGPool[nextDepth * 2];
    const smallH = ctx.histHPool[nextDepth * 2];
    const smallC = ctx.histCPool[nextDepth * 2];
    const largeG = ctx.histGPool[nextDepth * 2 + 1];
    const largeH = ctx.histHPool[nextDepth * 2 + 1];
    const largeC = ctx.histCPool[nextDepth * 2 + 1];

    if (leftLen <= rightLen) {
      fillHistogramsForNode(ctx, leftIdx, leftLen, false, smallG, smallH, smallC);
      for (let s = 0; s < totalHistSlots; s++) {
        largeG[s] = histG[s] - smallG[s];
        largeH[s] = histH[s] - smallH[s];
        largeC[s] = histC[s] - smallC[s];
      }
      leftNode = buildGbdtNode(ctx, leftIdx, leftLen, nextDepth, leftLo, leftHi, bestLeftG, bestLeftH, smallG, smallH, smallC);
      rightNode = buildGbdtNode(ctx, rightIdx, rightLen, nextDepth, rightLo, rightHi, rightG, rightH, largeG, largeH, largeC);
    } else {
      fillHistogramsForNode(ctx, rightIdx, rightLen, false, smallG, smallH, smallC);
      for (let s = 0; s < totalHistSlots; s++) {
        largeG[s] = histG[s] - smallG[s];
        largeH[s] = histH[s] - smallH[s];
        largeC[s] = histC[s] - smallC[s];
      }
      leftNode = buildGbdtNode(ctx, leftIdx, leftLen, nextDepth, leftLo, leftHi, bestLeftG, bestLeftH, largeG, largeH, largeC);
      rightNode = buildGbdtNode(ctx, rightIdx, rightLen, nextDepth, rightLo, rightHi, rightG, rightH, smallG, smallH, smallC);
    }
  } else {
    leftNode = buildGbdtNode(ctx, leftIdx, leftLen, nextDepth, leftLo, leftHi, bestLeftG, bestLeftH, null, null, null);
    rightNode = buildGbdtNode(ctx, rightIdx, rightLen, nextDepth, rightLo, rightHi, rightG, rightH, null, null, null);
  }

  return {
    featureIdx: bestFeat,
    threshold: binThresholds[bestFeat][bestBin],
    left: leftNode,
    right: rightNode,
  };
}

/**
 * Melatih Histogram GBDT dengan Huber loss, histogram subtraction LightGBM, kendala split monotonik
 * pada 8 fitur kausal, serta opsi evaluasi checkpoint `nTrees` dalam satu lintasan.
 */
function fitGbdtFromBinned(params: {
  binned: PrebinnedMatrix;
  yLog: readonly number[];
  logScale: number;
  maxZ: number;
  recencyWeights: readonly number[];
  cfg: GbdtHyperparams;
  validation?: {
    Xva: readonly number[][];
    yva: readonly number[];
    checkpoints: readonly number[];
  };
}): { state: GbdtModelState; checkpointErrors?: Map<number, number> } {
  const { binned, yLog, logScale, maxZ, recencyWeights, cfg, validation } = params;
  const { n, p, activeFeatures, totalHistSlots } = binned;

  let wSum = 0;
  let ywSum = 0;
  for (let i = 0; i < n; i++) {
    wSum += recencyWeights[i];
    ywSum += recencyWeights[i] * yLog[i];
  }
  const baseScore = wSum > 0 ? ywSum / wSum : 0;

  if (n < 20 || p === 0 || activeFeatures.length === 0) {
    return {
      state: { baseScore, learningRate: cfg.learningRate, trees: [], logScale, maxZ },
    };
  }

  const pred = new Float64Array(n).fill(baseScore);
  const grad = new Float64Array(n);
  const hess = new Float64Array(n);
  const trees: TreeNode[] = [];
  const { learningRate, nTrees, maxDepth, minLeafSamples, lambdaL2 } = cfg;
  const allIndices = Int32Array.from({ length: n }, (_, i) => i);

  const depthSlots = Math.max(1, maxDepth) + 1;
  const ctx: GbdtTreeBuildContext = {
    binned,
    grad,
    hess,
    pred,
    learningRate,
    maxDepth,
    minLeafSamples,
    lambdaL2,
    nodeG: new Float64Array(n),
    nodeH: new Float64Array(n),
    leftPool: Array.from({ length: depthSlots }, () => new Int32Array(n)),
    rightPool: Array.from({ length: depthSlots }, () => new Int32Array(n)),
    histGPool: Array.from({ length: depthSlots * 2 }, () => new Float64Array(totalHistSlots)),
    histHPool: Array.from({ length: depthSlots * 2 }, () => new Float64Array(totalHistSlots)),
    histCPool: Array.from({ length: depthSlots * 2 }, () => new Int32Array(totalHistSlots)),
  };

  const valPred = validation ? new Float64Array(validation.Xva.length).fill(baseScore) : null;
  const checkpointSet = validation ? new Set(validation.checkpoints) : null;
  const checkpointErrors = validation ? new Map<number, number>() : undefined;
  const absR = new Float64Array(n);

  for (let t = 0; t < nTrees; t++) {
    for (let i = 0; i < n; i++) absR[i] = Math.abs(pred[i] - yLog[i]);
    const delta = Math.max(0.1, 1.35 * medianFloat64(absR) * 1.4826);

    let rootG = 0;
    let rootH = 0;
    for (let i = 0; i < n; i++) {
      const diff = pred[i] - yLog[i];
      const w = recencyWeights[i];
      if (Math.abs(diff) <= delta) {
        const gi = w * diff;
        grad[i] = gi;
        hess[i] = w;
        rootG += gi;
        rootH += w;
      } else {
        const gi = w * delta * Math.sign(diff);
        const hi = w * 0.25;
        grad[i] = gi;
        hess[i] = hi;
        rootG += gi;
        rootH += hi;
      }
    }

    const tree = buildGbdtNode(ctx, allIndices, n, 0, -1.2, 1.2, rootG, rootH, null, null, null);
    trees.push(tree);

    if (validation && valPred && checkpointSet && checkpointErrors) {
      for (let i = 0; i < validation.Xva.length; i++) {
        valPred[i] += learningRate * predictTree(tree, validation.Xva[i]);
      }
      const count = t + 1;
      if (checkpointSet.has(count)) {
        let absErr = 0;
        for (let i = 0; i < validation.yva.length; i++) {
          absErr += Math.abs(validation.yva[i] - fromLogTarget(valPred[i], logScale, maxZ));
        }
        checkpointErrors.set(count, absErr);
      }
    }
  }

  return {
    state: { baseScore, learningRate, trees, logScale, maxZ },
    checkpointErrors,
  };
}

function fitGbdtWithConfig(
  binnedFull: PrebinnedMatrix,
  yLog: readonly number[],
  logScale: number,
  maxZ: number,
  recencyWeights: readonly number[],
  cfg: GbdtHyperparams,
): GbdtModelState {
  return fitGbdtFromBinned({
    binned: binnedFull,
    yLog,
    logScale,
    maxZ,
    recencyWeights,
    cfg,
  }).state;
}

function fitGbdtTuned(
  X: readonly number[][],
  y: readonly number[],
  yLog: readonly number[],
  binnedFull: PrebinnedMatrix,
  logScale: number,
  maxZ: number,
  recencyWeights: readonly number[],
): { state: GbdtModelState; params: GbdtHyperparams } {
  let bestCfg: GbdtHyperparams = { ...BASE_GBDT_CONFIG };

  if (X.length >= 60) {
    const valSize = Math.min(30, Math.floor(X.length * 0.2));
    const split = X.length - valSize;
    const Xtr = X.slice(0, split);
    const yLogTr = yLog.slice(0, split);
    const wTr = recencyWeights.slice(0, split);
    const Xva = X.slice(split);
    const yva = y.slice(split);
    const binnedTr = prebinFeatures(Xtr);
    const maxTrees = TUNED_GBDT_N_TREES[TUNED_GBDT_N_TREES.length - 1];

    let bestErr = Infinity;
    for (const maxDepth of TUNED_GBDT_MAX_DEPTHS) {
      for (const learningRate of TUNED_GBDT_LEARNING_RATES) {
        for (const lambdaL2 of TUNED_GBDT_LAMBDA_L2S) {
          const { checkpointErrors } = fitGbdtFromBinned({
            binned: binnedTr,
            yLog: yLogTr,
            logScale,
            maxZ,
            recencyWeights: wTr,
            cfg: { maxDepth, nTrees: maxTrees, learningRate, lambdaL2, minLeafSamples: 7 },
            validation: { Xva, yva, checkpoints: TUNED_GBDT_N_TREES },
          });
          if (!checkpointErrors) continue;
          for (const nTrees of TUNED_GBDT_N_TREES) {
            const err = checkpointErrors.get(nTrees);
            if (err !== undefined && err < bestErr) {
              bestErr = err;
              bestCfg = { maxDepth, nTrees, learningRate, lambdaL2, minLeafSamples: 7 };
            }
          }
        }
      }
    }
  }

  return {
    state: fitGbdtWithConfig(binnedFull, yLog, logScale, maxZ, recencyWeights, bestCfg),
    params: { ...bestCfg },
  };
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

function fitDampedEtsWithConfig(
  dates: readonly string[],
  y: readonly number[],
  logScale: number,
  maxZ: number,
  cfg: EtsHyperparams,
): DampedEtsState {
  const yLog = y.map((v) => toLogTarget(v, logScale));
  const fallbackYearStart = `${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }).slice(0, 4)}-01-01`;
  const lastDate = dates[dates.length - 1] ?? fallbackYearStart;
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

  let level = initLevel;
  let trend = 0;
  const seasonals = [...initSeasonals];
  const fittedLogs = new Array<number>(dates.length);

  for (let i = 0; i < dates.length; i++) {
    const dow = new Date(`${dates[i]}T00:00:00Z`).getUTCDay();
    const zHat = level + cfg.phi * trend + seasonals[dow];
    fittedLogs[i] = zHat;
    const prevLevel = level;
    level = cfg.alpha * (yLog[i] - seasonals[dow]) + (1 - cfg.alpha) * (prevLevel + cfg.phi * trend);
    trend = cfg.beta * (level - prevLevel) + (1 - cfg.beta) * cfg.phi * trend;
    seasonals[dow] = cfg.gamma * (yLog[i] - level) + (1 - cfg.gamma) * seasonals[dow];
    const sMean =
      (seasonals[0] + seasonals[1] + seasonals[2] + seasonals[3] + seasonals[4] + seasonals[5] + seasonals[6]) / 7;
    for (let k = 0; k < 7; k++) seasonals[k] -= sMean;
    level += sMean;
  }

  return {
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

function fitDampedEtsTuned(
  dates: readonly string[],
  y: readonly number[],
  logScale: number,
  maxZ: number,
): { state: DampedEtsState; params: EtsHyperparams } {
  let bestCfg: EtsHyperparams = { ...BASE_ETS_CONFIG };

  if (dates.length >= 60) {
    const valSize = Math.min(30, Math.floor(dates.length * 0.2));
    const split = dates.length - valSize;
    const trDates = dates.slice(0, split);
    const trY = y.slice(0, split);
    let bestErr = Infinity;

    for (const cfg of TUNED_ETS_GRID) {
      const candidate = fitDampedEtsWithConfig(trDates, trY, logScale, maxZ, cfg);
      let absErr = 0;
      for (let i = split; i < dates.length; i++) {
        const zHat = predictDampedEtsLogForDate(candidate, dates[i]);
        absErr += Math.abs(y[i] - fromLogTarget(zHat, logScale, maxZ));
      }
      if (absErr < bestErr) {
        bestErr = absErr;
        bestCfg = cfg;
      }
    }
  }

  return {
    state: fitDampedEtsWithConfig(dates, y, logScale, maxZ, bestCfg),
    params: { ...bestCfg },
  };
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
 * untuk melindungi respons promo/event/bencana sekalipun model univariat sedang menang.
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
 * Penjaga respons kausal agar event terjadwal, promo aktif, dan shock berita bencana Krakatau
 * selalu memengaruhi prediksi ke arah yang tepat terlepas dari model mana yang sedang menang.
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

/* ----------------------------- Stacking Weights Optimization (Bebas & Jujur) ----------------------------- */

/**
 * Mencari bobot konveks optimal (`sum w = 1, w >= 0`) pada seluruh komponen stacking
 * yang meminimalkan WAPE out-of-fold. Dievaluasi Leave-One-Fold-Out agar tidak mencuri kemenangan
 * lewat overfitting in-sample terhadap prediksi OOF.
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

  const seeds: number[][] = [
    [0, 0.15, 0.2, 0.3, 0, 0.35],
    [0, 0.5, 0, 0, 0, 0.5],
    ...STACK_COMPONENT_IDS.map((_, idx) => {
      const u = new Array<number>(k).fill(0);
      u[idx] = 1;
      return u;
    }),
  ];
  for (const cand of seeds) {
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

/**
 * Mengevaluasi `stacking_ensemble` secara Leave-One-Fold-Out (LOFO):
 * bobot stacking untuk memprediksi fold `f` hanya dipelajari dari fold `j !== f`,
 * sehingga model tunggal (mis. GBDT) tidak pernah dikalahkan oleh overfitting in-sample meta-learner.
 */
function evaluateStackingOutOfFold(
  actuals: readonly number[],
  foldIds: readonly number[],
  foldCount: number,
  oofByComp: Record<StackComponentId, number[]>,
): { oofStacking: number[]; finalWeights: Record<StackComponentId, number> } {
  const finalWeights = optimizeStackingWeights(actuals, oofByComp);
  const n = actuals.length;
  if (n === 0) return { oofStacking: [], finalWeights };

  if (foldCount < 2) {
    const oofStacking = actuals.map((_, i) =>
      STACK_COMPONENT_IDS.reduce((s, m) => s + finalWeights[m] * oofByComp[m][i], 0),
    );
    return { oofStacking, finalWeights };
  }

  const oofStacking = new Array<number>(n).fill(0);
  for (let heldOutFold = 0; heldOutFold < foldCount; heldOutFold++) {
    const trainActuals: number[] = [];
    const trainByComp: Record<StackComponentId, number[]> = {
      seasonal_naive: [],
      damped_ets: [],
      log_ridge: [],
      huber_robust: [],
      gbdt: [],
      hybrid_ets_huber: [],
    };
    const testIdx: number[] = [];

    for (let i = 0; i < n; i++) {
      if (foldIds[i] === heldOutFold) {
        testIdx.push(i);
      } else {
        trainActuals.push(actuals[i]);
        for (const compId of STACK_COMPONENT_IDS) {
          trainByComp[compId].push(oofByComp[compId][i]);
        }
      }
    }

    const wFold =
      trainActuals.length > 0 ? optimizeStackingWeights(trainActuals, trainByComp) : finalWeights;
    for (const i of testIdx) {
      let pred = 0;
      for (const compId of STACK_COMPONENT_IDS) {
        pred += wFold[compId] * oofByComp[compId][i];
      }
      oofStacking[i] = pred;
    }
  }

  return { oofStacking, finalWeights };
}

/* ----------------------------- Training, Expanding-Window CV & Recursive Rollout ----------------------------- */

interface FittedBaseSuite {
  logScale: number;
  maxZ: number;
  outletFallbackMean: number;
  totalFallbackMean: number;
  ets: DampedEtsState;
  /** Baseline ETS kanonis yang menjadi tumpuan konsisten bagi lapisan `hybrid_ets_huber`. */
  etsForHybrid: DampedEtsState;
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
  /** Pita ketidakpastian relatif per horizon h=1..30 hasil kalibrasi residual CV. */
  horizonBands: number[];
  cvFoldsCount: number;
  /** Prediksi out-of-fold per model untuk rekonsiliasi metrik CV tingkat properti secara jujur. */
  oofActuals: number[];
  oofByModel: Record<ForecastModelId, number[]>;
  /** Audit lengkap perbandingan base vs tuned pada CV untuk seluruh 5 keluarga model tunable. */
  tuningAudit: Record<TunableModelId, ModelTuningAuditEntry>;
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

interface PreparedFoldData {
  yAll: number[];
  outletFallbackMean: number;
  totalFallbackMean: number;
  logScale: number;
  maxZ: number;
  etsBase: DampedEtsState;
  X: number[][];
  y: number[];
  etsTrainLog: number[];
  recencyWeights: number[];
  linearCtx: FoldLinearContext;
  binnedFull: PrebinnedMatrix;
}

function prepareFoldTrainingData(params: {
  outlet: ForecastOutletName;
  cutoffDate: string;
  startDate: string;
  allDates: readonly string[];
  outletMap: Map<string, number>;
  totalMap: Map<string, number>;
  exogenous: DailyExogenousSeries;
}): PreparedFoldData {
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

  const etsBase = fitDampedEtsWithConfig(allDates, yAll, logScale, maxZ, BASE_ETS_CONFIG);

  const X: number[][] = [];
  const y: number[] = [];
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
      skipDrivers: true,
    });
    X.push(fv.values);
    y.push(yAll[i]);
    etsTrainLog.push(etsBase.fittedLogs[i]);
    const ageDays = allDates.length - 1 - i;
    recencyWeights.push(Math.exp(-0.0018 * ageDays));
  }

  const linearCtx = prepareFoldLinearContext(X, y, logScale, recencyWeights);
  const binnedFull = prebinFeatures(X);

  return {
    yAll,
    outletFallbackMean,
    totalFallbackMean,
    logScale,
    maxZ,
    etsBase,
    X,
    y,
    etsTrainLog,
    recencyWeights,
    linearCtx,
    binnedFull,
  };
}

/** Melatih BOTH suite `base` kanonis DAN suite `tuned` (inner-CV <= cutoff) dengan berbagi prapemrosesan fitur. */
function fitBaseAndTunedSuitesForFold(params: {
  outlet: ForecastOutletName;
  cutoffDate: string;
  startDate: string;
  allDates: readonly string[];
  outletMap: Map<string, number>;
  totalMap: Map<string, number>;
  exogenous: DailyExogenousSeries;
}): {
  baseSuite: FittedBaseSuite;
  tunedSuite: FittedBaseSuite;
  tunedParams: Record<TunableModelId, Record<string, number>>;
} {
  const prep = prepareFoldTrainingData(params);
  const {
    yAll,
    outletFallbackMean,
    totalFallbackMean,
    logScale,
    maxZ,
    etsBase,
    X,
    y,
    etsTrainLog,
    recencyWeights,
    linearCtx,
    binnedFull,
  } = prep;

  const ridgeBase = fitLogRidgeWithConfig(linearCtx, logScale, maxZ, BASE_RIDGE_CONFIG);
  const huberBase = fitHuberRobustWithConfig(linearCtx, logScale, maxZ, recencyWeights, BASE_HUBER_CONFIG);
  const hybridBase = fitHybridResidualHuberWithConfig(
    linearCtx,
    etsTrainLog,
    logScale,
    maxZ,
    recencyWeights,
    BASE_HYBRID_CONFIG,
  );
  const gbdtBase = fitGbdtWithConfig(binnedFull, linearCtx.yLog, logScale, maxZ, recencyWeights, BASE_GBDT_CONFIG);
  const shockBase = estimateCausalShockProfile(X, y, logScale, huberBase);

  const etsTunedRes = fitDampedEtsTuned(params.allDates, yAll, logScale, maxZ);
  const ridgeTunedRes = fitLogRidgeTuned(linearCtx, logScale, maxZ);
  const huberTunedRes = fitHuberRobustTuned(linearCtx, logScale, maxZ, recencyWeights);
  const hybridTunedRes = fitHybridResidualHuberTuned(linearCtx, etsTrainLog, logScale, maxZ, recencyWeights);
  const gbdtTunedRes = fitGbdtTuned(X, y, linearCtx.yLog, binnedFull, logScale, maxZ, recencyWeights);
  const shockTuned = estimateCausalShockProfile(X, y, logScale, huberTunedRes.state);

  const baseSuite: FittedBaseSuite = {
    logScale,
    maxZ,
    outletFallbackMean,
    totalFallbackMean,
    ets: etsBase,
    etsForHybrid: etsBase,
    ridge: ridgeBase,
    huber: huberBase,
    hybridResidual: hybridBase,
    gbdt: gbdtBase,
    shock: shockBase,
  };

  const tunedSuite: FittedBaseSuite = {
    logScale,
    maxZ,
    outletFallbackMean,
    totalFallbackMean,
    ets: etsTunedRes.state,
    etsForHybrid: etsBase,
    ridge: ridgeTunedRes.state,
    huber: huberTunedRes.state,
    hybridResidual: hybridTunedRes.state,
    gbdt: gbdtTunedRes.state,
    shock: shockTuned,
  };

  return {
    baseSuite,
    tunedSuite,
    tunedParams: {
      damped_ets: toParamRecord(etsTunedRes.params),
      log_ridge: toParamRecord(ridgeTunedRes.params),
      huber_robust: toParamRecord(huberTunedRes.params),
      gbdt: toParamRecord(gbdtTunedRes.params),
      hybrid_ets_huber: toParamRecord(hybridTunedRes.params),
    },
  };
}

/** Melatih suite final `<= dataUntil` tepat mengikuti keputusan guard `selectedVariants` untuk tiap keluarga model. */
function fitFinalGuardedSuite(params: {
  outlet: ForecastOutletName;
  cutoffDate: string;
  startDate: string;
  allDates: readonly string[];
  outletMap: Map<string, number>;
  totalMap: Map<string, number>;
  exogenous: DailyExogenousSeries;
  selectedVariants: Record<TunableModelId, "base" | "tuned">;
}): { suite: FittedBaseSuite; chosenParams: Record<TunableModelId, Record<string, number>> } {
  const prep = prepareFoldTrainingData(params);
  const {
    yAll,
    outletFallbackMean,
    totalFallbackMean,
    logScale,
    maxZ,
    etsBase,
    X,
    y,
    etsTrainLog,
    recencyWeights,
    linearCtx,
    binnedFull,
  } = prep;
  const sel = params.selectedVariants;

  const etsChosen =
    sel.damped_ets === "tuned"
      ? fitDampedEtsTuned(params.allDates, yAll, logScale, maxZ)
      : { state: etsBase, params: { ...BASE_ETS_CONFIG } };

  const ridgeChosen =
    sel.log_ridge === "tuned"
      ? fitLogRidgeTuned(linearCtx, logScale, maxZ)
      : { state: fitLogRidgeWithConfig(linearCtx, logScale, maxZ, BASE_RIDGE_CONFIG), params: { ...BASE_RIDGE_CONFIG } };

  const huberChosen =
    sel.huber_robust === "tuned"
      ? fitHuberRobustTuned(linearCtx, logScale, maxZ, recencyWeights)
      : {
          state: fitHuberRobustWithConfig(linearCtx, logScale, maxZ, recencyWeights, BASE_HUBER_CONFIG),
          params: { ...BASE_HUBER_CONFIG },
        };

  const hybridChosen =
    sel.hybrid_ets_huber === "tuned"
      ? fitHybridResidualHuberTuned(linearCtx, etsTrainLog, logScale, maxZ, recencyWeights)
      : {
          state: fitHybridResidualHuberWithConfig(
            linearCtx,
            etsTrainLog,
            logScale,
            maxZ,
            recencyWeights,
            BASE_HYBRID_CONFIG,
          ),
          params: { ...BASE_HYBRID_CONFIG },
        };

  const gbdtChosen =
    sel.gbdt === "tuned"
      ? fitGbdtTuned(X, y, linearCtx.yLog, binnedFull, logScale, maxZ, recencyWeights)
      : {
          state: fitGbdtWithConfig(binnedFull, linearCtx.yLog, logScale, maxZ, recencyWeights, BASE_GBDT_CONFIG),
          params: { ...BASE_GBDT_CONFIG },
        };

  const shock = estimateCausalShockProfile(X, y, logScale, huberChosen.state);

  return {
    suite: {
      logScale,
      maxZ,
      outletFallbackMean,
      totalFallbackMean,
      ets: etsChosen.state,
      etsForHybrid: etsBase,
      ridge: ridgeChosen.state,
      huber: huberChosen.state,
      hybridResidual: hybridChosen.state,
      gbdt: gbdtChosen.state,
      shock,
    },
    chosenParams: {
      damped_ets: toParamRecord(etsChosen.params),
      log_ridge: toParamRecord(ridgeChosen.params),
      huber_robust: toParamRecord(huberChosen.params),
      gbdt: toParamRecord(gbdtChosen.params),
      hybrid_ets_huber: toParamRecord(hybridChosen.params),
    },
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
    const zBase = predictDampedEtsLogForDate(suite.etsForHybrid, date, dayIndex);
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
 * Rollout rekursif murni `h = 1..horizonDays` (hingga 30 langkah) untuk satu learner dari `cutoffDate`.
 * TIDAK PERNAH membaca nilai aktual untuk tanggal `> cutoffDate`: setiap prediksi `t` ditulis
 * ke salinan array lokal untuk menjadi lag `t + 1..t + 30`.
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
      skipDrivers: true,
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
 * Menentukan 5-6 tanggal cutoff expanding-window CV bulanan secara dinamis dari rentang data aktual:
 * menjaga minimal >= 120 hari latih per fold (saat rentang mencukupi) dan selalu menyertakan cutoff
 * terbaru `dataUntil - horizonDays` tanpa kebocoran masa depan.
 */
export function buildExpandingCvCutoffs(startDate: string, dataUntil: string, horizonDays: number): string[] {
  const totalSpan = diffIsoDays(startDate, dataUntil);
  if (totalSpan < 60 + horizonDays) {
    const single = addIsoDays(dataUntil, -horizonDays);
    return diffIsoDays(startDate, single) >= 28 ? [single] : [];
  }
  const maxCutoff = addIsoDays(dataUntil, -horizonDays);
  const minTrainDays =
    totalSpan >= 120 + horizonDays
      ? Math.max(120, Math.floor(totalSpan * 0.42))
      : Math.max(60, Math.floor(totalSpan * 0.5));
  const rawMinCutoff = addIsoDays(startDate, minTrainDays);
  const minCutoff = rawMinCutoff <= maxCutoff ? rawMinCutoff : maxCutoff;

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

  const span = diffIsoDays(minCutoff, maxCutoff);
  if (span <= 0) return [maxCutoff];
  return [minCutoff, maxCutoff];
}

/**
 * Kalibrasi pita ketidakpastian h=1..30 dari kuantil 72% residual OOS per horizon,
 * dihaluskan dengan jendela 3-titik lalu dibuat melebar monoton secara halus tanpa lonjakan mendadak.
 */
function calibrateHorizonBands(horizonResiduals: readonly number[][], horizonDays: number): number[] {
  const raw: number[] = [];
  for (let h = 0; h < horizonDays; h++) {
    const errs = horizonResiduals[h] ?? [];
    const q72 = errs.length >= 3 ? quantile(errs, 0.72) : 0.22 + h * 0.01;
    raw.push(clamp(q72, 0.14, 0.65));
  }

  const smoothed = raw.map((_, h) => {
    const lo = Math.max(0, h - 1);
    const hi = Math.min(raw.length - 1, h + 1);
    let sum = 0;
    for (let k = lo; k <= hi; k++) sum += raw[k];
    return sum / (hi - lo + 1);
  });

  const mono: number[] = [];
  let running = smoothed[0] ?? 0.18;
  for (let h = 0; h < smoothed.length; h++) {
    if (h > 0) {
      running = Math.min(0.68, Math.max(running + 0.002, smoothed[h]));
    } else {
      running = Math.min(0.68, smoothed[h]);
    }
    mono.push(Number(running.toFixed(3)));
  }
  return mono;
}

/**
 * Urutan komparator adil untuk seleksi model adaptif:
 * CV WAPE terendah -> MAE terendah -> RMSE terendah -> model tunggal didahulukan daripada stacking saat seri.
 */
export function compareModelMetrics(
  a: Pick<ModelCvMetrics, "modelId" | "wapePct" | "mae" | "rmse">,
  b: Pick<ModelCvMetrics, "modelId" | "wapePct" | "mae" | "rmse">,
): number {
  if (a.wapePct !== b.wapePct) return a.wapePct - b.wapePct;
  if (a.mae !== b.mae) return a.mae - b.mae;
  if (a.rmse !== b.rmse) return a.rmse - b.rmse;
  if (a.modelId === "stacking_ensemble" && b.modelId !== "stacking_ensemble") return 1;
  if (b.modelId === "stacking_ensemble" && a.modelId !== "stacking_ensemble") return -1;
  return 0;
}

const BASE_PARAMS_BY_MODEL: Record<TunableModelId, Record<string, number>> = {
  damped_ets: toParamRecord(BASE_ETS_CONFIG),
  log_ridge: toParamRecord(BASE_RIDGE_CONFIG),
  huber_robust: toParamRecord(BASE_HUBER_CONFIG),
  gbdt: toParamRecord(BASE_GBDT_CONFIG),
  hybrid_ets_huber: toParamRecord(BASE_HYBRID_CONFIG),
};

/**
 * Mengevaluasi seluruh 6 kandidat model untuk satu outlet menggunakan expanding-window walk-forward CV
 * `h=1..horizonDays` (murni rekursif, 0% kebocoran), menegakkan Guard Base vs Tuned pada seluruh
 * 5 keluarga model tunable, lalu memilih pemenang 100% adaptif berdasarkan CV WAPE terendah.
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
  const oofFoldIds: number[] = [];
  const oofSeasonalNaive: number[] = [];

  const oofBase: Record<TunableModelId, number[]> = {
    damped_ets: [],
    log_ridge: [],
    huber_robust: [],
    gbdt: [],
    hybrid_ets_huber: [],
  };
  const oofTuned: Record<TunableModelId, number[]> = {
    damped_ets: [],
    log_ridge: [],
    huber_robust: [],
    gbdt: [],
    hybrid_ets_huber: [],
  };
  let lastFoldTunedParams: Record<TunableModelId, Record<string, number>> = {
    ...BASE_PARAMS_BY_MODEL,
  };

  for (let foldIdx = 0; foldIdx < cutoffs.length; foldIdx++) {
    const cutoff = cutoffs[foldIdx];
    const foldEnd = addIsoDays(cutoff, horizonDays);
    const foldExo =
      params.precomputedFoldExogenous?.get(cutoff) ??
      buildDailyExogenousSeries({ ...dataset, dataUntil: cutoff }, startDate, foldEnd);
    const foldDates = listIsoDays(startDate, cutoff);

    const { baseSuite, tunedSuite, tunedParams } = fitBaseAndTunedSuitesForFold({
      outlet,
      cutoffDate: cutoff,
      startDate,
      allDates: foldDates,
      outletMap,
      totalMap,
      exogenous: foldExo,
    });
    lastFoldTunedParams = tunedParams;

    const naiveRoll = rolloutRecursiveComponent({
      compId: "seasonal_naive",
      outlet,
      startDate,
      cutoffDate: cutoff,
      horizonDays,
      suite: baseSuite,
      baseOutletMap: outletMap,
      baseTotalMap: totalMap,
      exogenous: foldExo,
      applyGuard: false,
    });

    const baseRolls = {} as Record<TunableModelId, Array<{ date: string; predicted: number }>>;
    const tunedRolls = {} as Record<TunableModelId, Array<{ date: string; predicted: number }>>;
    for (const mId of TUNABLE_MODEL_IDS) {
      const applyGuard = mId !== "damped_ets";
      baseRolls[mId] = rolloutRecursiveComponent({
        compId: mId,
        outlet,
        startDate,
        cutoffDate: cutoff,
        horizonDays,
        suite: baseSuite,
        baseOutletMap: outletMap,
        baseTotalMap: totalMap,
        exogenous: foldExo,
        applyGuard,
      });
      tunedRolls[mId] = rolloutRecursiveComponent({
        compId: mId,
        outlet,
        startDate,
        cutoffDate: cutoff,
        horizonDays,
        suite: tunedSuite,
        baseOutletMap: outletMap,
        baseTotalMap: totalMap,
        exogenous: foldExo,
        applyGuard,
      });
    }

    for (let h = 0; h < horizonDays; h++) {
      const targetDate = addIsoDays(cutoff, h + 1);
      const actual = outletMap.get(targetDate) ?? 0;
      oofActuals.push(actual);
      oofHorizons.push(h);
      oofFoldIds.push(foldIdx);
      oofSeasonalNaive.push(naiveRoll[h]?.predicted ?? 0);
      for (const mId of TUNABLE_MODEL_IDS) {
        oofBase[mId].push(baseRolls[mId][h]?.predicted ?? 0);
        oofTuned[mId].push(tunedRolls[mId][h]?.predicted ?? 0);
      }
    }
  }

  // Terapkan Guard Anti-Degradasi Base vs Tuned per keluarga model pada seluruh OOF CV.
  const selectedVariants = {} as Record<TunableModelId, "base" | "tuned">;
  const tuningAudit = {} as Record<TunableModelId, ModelTuningAuditEntry>;
  const guardedOofByComp: Record<StackComponentId, number[]> = {
    seasonal_naive: oofSeasonalNaive,
    damped_ets: [],
    log_ridge: [],
    huber_robust: [],
    gbdt: [],
    hybrid_ets_huber: [],
  };

  for (const mId of TUNABLE_MODEL_IDS) {
    const guarded = selectGuardedModelVariant({
      modelId: mId,
      actuals: oofActuals,
      basePreds: oofBase[mId],
      tunedPreds: oofTuned[mId],
      baseParams: BASE_PARAMS_BY_MODEL[mId],
      tunedParams: lastFoldTunedParams[mId],
    });
    selectedVariants[mId] = guarded.selectedVariant;
    guardedOofByComp[mId] = guarded.selectedPreds;
    tuningAudit[mId] = guarded.audit;
  }

  // Evaluasi stacking secara Leave-One-Fold-Out jujur pada komponen yang sudah lolos guard.
  const { oofStacking, finalWeights: stackingWeights } = evaluateStackingOutOfFold(
    oofActuals,
    oofFoldIds,
    cutoffs.length,
    guardedOofByComp,
  );

  const allOof: Record<ForecastModelId, number[]> = {
    seasonal_naive: guardedOofByComp.seasonal_naive,
    damped_ets: guardedOofByComp.damped_ets,
    log_ridge: guardedOofByComp.log_ridge,
    huber_robust: guardedOofByComp.huber_robust,
    gbdt: guardedOofByComp.gbdt,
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

  // Seleksi model 100% adaptif berdasarkan CV WAPE terendah (tie-break MAE, RMSE, lalu model tunggal).
  const sortedMetrics = [...cvMetrics].sort(compareModelMetrics);
  const winnerMetrics = sortedMetrics[0];
  const winnerModelId = winnerMetrics.modelId;

  // Latih suite final <= dataUntil sesuai varian pemenang guard (base vs tuned) dan catat parameter finalnya.
  const forecastEnd = addIsoDays(dataUntil, horizonDays);
  const fullExo = params.precomputedFullExogenous ?? buildDailyExogenousSeries(dataset, startDate, forecastEnd);
  const { suite: finalSuite, chosenParams: finalChosenParams } = fitFinalGuardedSuite({
    outlet,
    cutoffDate: dataUntil,
    startDate,
    allDates,
    outletMap,
    totalMap,
    exogenous: fullExo,
    selectedVariants,
  });

  for (const mId of TUNABLE_MODEL_IDS) {
    tuningAudit[mId] = {
      ...tuningAudit[mId],
      chosenParams: finalChosenParams[mId],
    };
  }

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
    tuningAudit,
  };
}

/**
 * Inferensi rekursif masa depan `1..horizonDays` (HARD CAP 30 hari / 1 bulan) memakai model pemenang adaptif.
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
    const band = fitted.horizonBands[h - 1] ?? fitted.horizonBands.at(-1) ?? 0.32;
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
