/**
 * Tarif kamar booking engine resmi kompetitor (be.dip.id, Jayakarta Group, Club Bali) untuk tanggal check-in hari
 * biasa dan akhir pekan lapisan OTA, lalu tulis src/lib/market/competitor-official-rates.data.json. Berkas hanya ditimpa
 * bila minimal satu engine aktif lolos validasi; data sehat sebelumnya tetap dipertahankan bila ada galat jaringan
 * sementara. Dijalankan job GitHub "room-rates" (nightly-market-scrape.yml) setelah crawl-room-rates.ts.
 *
 *   node node_modules/tsx/dist/cli.mjs scripts/ops/crawl-competitor-official-rates.ts
 *   node node_modules/tsx/dist/cli.mjs scripts/ops/crawl-competitor-official-rates.ts --dry
 */
import { refreshCompetitorOfficialRates } from "@/lib/market/competitor-official-rates-refresh";

async function main() {
  const dry = process.argv.includes("--dry");
  const { file, problems, preserved, written } = await refreshCompetitorOfficialRates({ dry });
  if (dry) {
    console.log(JSON.stringify(file, null, 2));
    if (problems.length) {
      console.error(`[tarif-resmi-kompetitor] catatan uji kering: ${problems.join("; ")}`);
      process.exitCode = 1;
    }
    return;
  }
  if (!written) {
    console.error(`[tarif-resmi-kompetitor] data tidak dipakai, berkas lama dipertahankan: ${problems.join("; ")}`);
    process.exitCode = 1;
    return;
  }
  const activeCount = file.hotels.filter((h) => h.engine !== "unavailable").length;
  const unavailCount = file.hotels.length - activeCount;
  console.log(
    `[tarif-resmi-kompetitor] berkas ditulis untuk ${activeCount} engine aktif + ${unavailCount} tanpa engine publik (check-in ${file.checkInWeekday} dan ${file.checkInWeekend})` +
      (preserved.length ? `; data sehat dipertahankan: ${preserved.join("; ")}` : "") +
      (problems.length ? `; catatan parsial: ${problems.join("; ")}` : "") +
      ".",
  );
}

if (/crawl-competitor-official-rates\.ts$/.test(process.argv[1] ?? "")) {
  main().catch((error) => {
    console.error(`[tarif-resmi-kompetitor] gagal: ${(error as Error).message}`);
    process.exit(1);
  });
}
