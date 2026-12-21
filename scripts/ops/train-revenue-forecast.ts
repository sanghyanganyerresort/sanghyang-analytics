/**
 * Skrip CLI pelatihan mingguan model prediksi revenue 30 hari / 1 bulan (Senin 01:00 WIB / manual).
 *
 * Keamanan & nol kebocoran:
 * - Di lingkungan lokal, artefak hanya ditulis ke `data/forecast-cache/<propertyId>.json` (terabaikan git).
 * - Di CI / Vercel, artefak ditulis ke bucket privat `SOURCE_BUCKET` di Supabase Storage.
 * - Log standar & ringkasan GitHub Actions HANYA mencetak persentase WAPE, model pemenang,
 *   audit base vs tuned (WAPE%), cakupan tanggal, dan durasi (TIDAK PERNAH mencetak nominal omset Rupiah ke log publik).
 *
 * Penggunaan lokal:
 *   NODE_OPTIONS=--conditions=react-server node --env-file-if-exists=.env.development.local node_modules/tsx/dist/cli.mjs scripts/ops/train-revenue-forecast.ts
 */

import { appendFileSync } from "node:fs";
import { createAdminClient } from "../../src/lib/supabase/admin";
import {
  readLatestVhpFreshnessForForecast,
  readPersistedForecastArtifact,
  shouldSkipStaleForecastRetrain,
  trainAndPersistRevenueForecast,
} from "../../src/lib/forecast/pipeline";

const STALE_THRESHOLD_MS = 12 * 60 * 60 * 1000;

async function resolvePropertyId(): Promise<string> {
  const fromEnv =
    process.env.SHEETS_PROPERTY_ID?.trim() || process.env.MARKETING_PROPERTY_ID?.trim();
  if (fromEnv) return fromEnv;
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("properties")
    .select("id")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error || !data?.id) {
    throw new Error(`Property ID tidak ditemukan: ${error?.message ?? "tabel properties kosong"}`);
  }
  return String(data.id);
}

async function main() {
  const ifStale = process.argv.includes("--if-stale");
  const propertyId = await resolvePropertyId();

  if (ifStale) {
    const existing = await readPersistedForecastArtifact(propertyId);
    const freshness = await readLatestVhpFreshnessForForecast(propertyId);
    const decision = shouldSkipStaleForecastRetrain({
      existing,
      latestRevenueDate: freshness.latestRevenueDate,
      latestVhpChangedAt: freshness.latestVhpChangedAt,
      staleThresholdMs: STALE_THRESHOLD_MS,
    });
    if (decision.skip && existing) {
      const msg = `Model prediksi sudah segar (dilatih ${existing.trainedAt}, data s.d. ${existing.dataUntil}, pemenang ${existing.payload.winnerModel}, WAPE ${existing.payload.overallWapePct.toFixed(2)}%); pelatihan cadangan dilewati.`;
      console.log(msg);
      const summaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
      if (summaryPath) {
        appendFileSync(summaryPath, `### Pelatihan Model Prediksi Revenue ${existing.payload.horizonDays} Hari\n\n- ${msg}\n`, "utf8");
      }
      return;
    }
    console.log(`[train-revenue-forecast] Melatih ulang pada mode --if-stale: ${decision.reason}.`);
  }

  const { artifact, persisted } = await trainAndPersistRevenueForecast(propertyId);
  const { payload, diagnostics } = artifact;

  console.log("Pelatihan model prediksi revenue selesai.");
  console.log(`- Properti         : ${propertyId}`);
  console.log(`- Versi artefak    : v${artifact.version}`);
  console.log(`- Data aktual s.d. : ${payload.dataUntil} (${diagnostics.sampleDays} hari)`);
  console.log(`- Horizon prediksi : ${payload.forecastFrom} s.d. ${payload.forecastTo} (${payload.horizonDays} hari)`);
  console.log(`- Model pemenang   : ${payload.winnerModel} (CV WAPE ${payload.overallWapePct.toFixed(2)}%, ${diagnostics.cvFolds} fold)`);
  console.log(`- Durasi training  : ${diagnostics.trainingDurationMs} ms (${diagnostics.featureCount} fitur)`);
  console.log(`- Tujuan simpan    : ${persisted.target}`);
  console.log("- Leaderboard CV (WAPE%):");
  for (const row of payload.leaderboard) {
    console.log(`  * ${row.model}: WAPE ${row.wapePct.toFixed(2)}% | sMAPE ${row.smapePct.toFixed(2)}%`);
  }
  console.log("- Ringkasan pemenang per outlet (WAPE%):");
  for (const [outlet, meta] of Object.entries(payload.outletMeta)) {
    console.log(`  * ${outlet}: ${meta.winnerModel} (WAPE ${meta.wapePct.toFixed(2)}%)`);
  }
  console.log("- Audit Guard Base vs Tuned (WAPE%):");
  for (const [outlet, auditByModel] of Object.entries(diagnostics.tuningAudit)) {
    const parts = Object.entries(auditByModel).map(
      ([mId, a]) => `${mId}: base ${a.baseWapePct.toFixed(2)}% vs tuned ${a.tunedWapePct.toFixed(2)}% -> ${a.selectedVariant}`,
    );
    console.log(`  * ${outlet}: ${parts.join(" | ")}`);
  }

  const summaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (summaryPath) {
    const lines = [
      `### Pelatihan Model Prediksi Revenue ${payload.horizonDays} Hari`,
      "",
      `- **Versi artefak**: v${artifact.version}`,
      `- **Data aktual s.d.**: ${payload.dataUntil} (${diagnostics.sampleDays} hari)`,
      `- **Horizon proyeksi**: ${payload.forecastFrom} s.d. ${payload.forecastTo} (${payload.horizonDays} hari)`,
      `- **Model pemenang**: ${payload.winnerModel} (WAPE ${payload.overallWapePct.toFixed(2)}%, ${diagnostics.cvFolds} fold CV)`,
      `- **Durasi**: ${diagnostics.trainingDurationMs} ms (${diagnostics.featureCount} fitur)`,
      `- **Penyimpanan**: ${persisted.target}`,
      "",
    ];
    appendFileSync(summaryPath, `${lines.join("\n")}\n`, "utf8");
  }
}

main().catch((error) => {
  console.error("[train-revenue-forecast] Gagal:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
