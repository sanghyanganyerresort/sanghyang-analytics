import { appendFileSync } from "node:fs";
import { db } from "@/lib/db";
import { runFullRefresh, type FullRefreshOptions } from "@/lib/market/full-refresh";
import { refreshMarkdownSummary } from "@/lib/market/refresh-outcome";
import { silentReporter } from "@/lib/market/refresh-progress";

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function readArgValue(prefix: string): string | undefined {
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function resolveForceDynamicRefresh(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (argv.includes("--no-force-dynamic")) return false;
  if (argv.includes("--force-dynamic")) return true;
  const raw = env.DYNAMIC_REFRESH_FORCE?.trim().toLowerCase();
  if (raw === "0" || raw === "false") return false;
  if (raw === "1" || raw === "true") return true;
  return true;
}

// Cron malam menyegarkan spesifikasi tipe kamar & daftar menu pesaing setiap malam (tanpa skip 7 hari)
// dengan batas 40 panggilan ekstraksi per langkah agar seluruh kompetitor terbaca tanpa melampaui kuota harian.
const refreshOptions: FullRefreshOptions = {
  staleAfterDays: parsePositiveInt(readArgValue("--stale-days=") ?? process.env.DYNAMIC_REFRESH_STALE_DAYS, 7),
  forceDynamicRefresh: resolveForceDynamicRefresh(process.argv, process.env),
  skipDynamicSteps: process.argv.includes("--skip-dynamic") || process.env.DYNAMIC_REFRESH_SKIP === "1",
  maxDynamicAiCalls: parsePositiveInt(readArgValue("--max-dynamic-calls=") ?? process.env.DYNAMIC_REFRESH_MAX_CALLS, 40),
  include14NightRoomRates: process.argv.includes("--include-14night-rates") || process.env.REFRESH_14NIGHT_RATES === "1",
  skipHolisticClassification: process.argv.includes("--skip-holistic") || process.env.REFRESH_SKIP_HOLISTIC === "1",
};

runFullRefresh("github", silentReporter, refreshOptions)
  .then(({ failed, steps }) => {
    // Tabel per langkah di ringkasan job GitHub Actions, supaya langkah yang gagal atau dilewati terlihat tanpa membuka log.
    const summaryFile = process.env.GITHUB_STEP_SUMMARY;
    if (summaryFile) appendFileSync(summaryFile, refreshMarkdownSummary(steps));
    if (failed) process.exitCode = 1;
  })
  .catch((error) => {
    console.error("[nightly] unexpected failure:", error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
