import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseTpkTitle, syncBpsTpk } from "../../src/lib/market/bps-tpk";

// Judul asli rilis BPS Banten (banten.bps.go.id/id/pressrelease/2026/...).
const TITLE_MAR = "Tingkat Penghunian Kamar (TPK) hotel bintang di Banten pada Maret 2026 mencapai 47,14 persen";
const TITLE_AUG_DOUBLE_SPACE =
  "Tingkat Penghunian Kamar (TPK) hotel bintang di Banten pada Agustus 2026 mencapai  58,78 persen";
const TITLE_SEP_PERIOD =
  "Tingkat Penghunian Kamar (TPK) hotel bintang di Banten pada September 2026 mencapai 55,73 persen.";

test("TPK dan bulannya terbaca dari judul rilis BPS Banten termasuk spasi ganda dan titik akhir", () => {
  const parsedMar = parseTpkTitle(TITLE_MAR);
  assert.ok(parsedMar);
  assert.equal(parsedMar.value, 47.14);
  assert.equal(parsedMar.period.toISOString().slice(0, 10), "2026-03-01");

  const parsedAug = parseTpkTitle(TITLE_AUG_DOUBLE_SPACE);
  assert.ok(parsedAug, "spasi ganda asli BPS ('mencapai  58,78') wajib tetap terurai");
  assert.equal(parsedAug.value, 58.78);
  assert.equal(parsedAug.period.toISOString().slice(0, 10), "2026-08-01");

  const parsedSep = parseTpkTitle(TITLE_SEP_PERIOD);
  assert.ok(parsedSep, "titik akhir asli BPS ('55,73 persen.') wajib tetap terurai");
  assert.equal(parsedSep.value, 55.73);
  assert.equal(parsedSep.period.toISOString().slice(0, 10), "2026-09-01");
});

test("judul rilis lain atau angka tidak masuk akal ditolak", () => {
  assert.equal(parseTpkTitle("Jumlah kunjungan wisman ke Banten pada Maret 2026 mencapai 157.262 kunjungan"), null);
  assert.equal(parseTpkTitle("Tingkat Penghunian Kamar (TPK) hotel bintang di Banten pada Maret 2026 mencapai 147,14 persen"), null);
});

test("bps-tpk.ts tidak bergantung pada BPS_WEBAPI_KEY dan mengekstrak daftar BRS publik banten.bps.go.id", async () => {
  const src = readFileSync(path.resolve(process.cwd(), "src/lib/market/bps-tpk.ts"), "utf8");
  assert.doesNotMatch(src, /BPS_WEBAPI_KEY/, "bps-tpk.ts tidak boleh meminta atau menyebut BPS_WEBAPI_KEY");

  const mod = (await import("../../src/lib/market/bps-tpk")) as Record<string, unknown>;
  assert.equal(typeof mod.extractBpsPressReleaseLinks, "function", "extractBpsPressReleaseLinks wajib diekspor");

  const extractLinks = mod.extractBpsPressReleaseLinks as (
    content: string,
  ) => Array<{ url: string; title: string }>;

  const sampleHtml = `
    <main>
      <a href="/id/pressrelease/2026/11/02/169632/tingkat-penghunian-kamar--tpk--hotel-bintang-di-banten-pada-september-2026-mencapai-55-73-persen-.html">
        <p>2 November 2026</p>
        <h3>${TITLE_SEP_PERIOD}</h3>
      </a>
      <a href="https://banten.bps.go.id/id/pressrelease/2026/11/02/170363/inflasi-year-on-year--y-on-y--provinsi-banten-pada-oktober-2026-tercatat-sebesar-2-76-persen.html">
        <h3>Inflasi year on year (y-on-y) Provinsi Banten pada Oktober 2026 tercatat sebesar 2,76 persen</h3>
      </a>
    </main>
  `;
  const extracted = extractLinks(sampleHtml);
  assert.equal(extracted.length, 2);
  assert.equal(
    extracted[0].url,
    "https://banten.bps.go.id/id/pressrelease/2026/11/02/169632/tingkat-penghunian-kamar--tpk--hotel-bintang-di-banten-pada-september-2026-mencapai-55-73-persen-.html",
  );
  assert.match(extracted[0].title, /55,73 persen/);

  // syncBpsTpk menyimpan rilis TPK publik tanpa kunci API apa pun dan mematuhi robots.txt
  const savedItems: Array<{ period: string; value: number; sourceUrl: string }> = [];
  const synced = await (
    syncBpsTpk as (deps?: {
      checkRobots?: (url: string) => Promise<boolean>;
      listPressReleases?: () => Promise<Array<{ url: string; title: string }>>;
      save?: (obs: { period: Date; value: number; sourceTitle: string; sourceUrl: string }) => Promise<unknown>;
    }) => Promise<{ saved: number; listed: number; skippedReason?: string }>
  )({
    checkRobots: async () => true,
    listPressReleases: async () => [
      {
        url: "https://banten.bps.go.id/id/pressrelease/2026/11/02/169632/tingkat-penghunian-kamar--tpk--hotel-bintang-di-banten-pada-september-2026-mencapai-55-73-persen-.html",
        title: TITLE_SEP_PERIOD,
      },
      {
        url: "https://banten.bps.go.id/id/pressrelease/2026/10/01/169597/tingkat-penghunian-kamar--tpk--hotel-bintang-di-banten-pada-agustus-2026-mencapai--58-78-persen.html",
        title: TITLE_AUG_DOUBLE_SPACE,
      },
      {
        url: "https://banten.bps.go.id/id/pressrelease/2026/11/02/170363/inflasi-oktober-2026.html",
        title: "Inflasi Provinsi Banten Oktober 2026 sebesar 2,76 persen",
      },
    ],
    save: async (obs) => {
      savedItems.push({ period: obs.period.toISOString().slice(0, 10), value: obs.value, sourceUrl: obs.sourceUrl });
    },
  });
  assert.equal(synced.listed, 2, "hanya 2 kandidat BRS TPK yang dihitung di listed (bukan inflasi)");
  assert.equal(synced.saved, 2);
  assert.equal(synced.skippedReason, undefined);
  assert.deepEqual(
    savedItems.map((x) => [x.period, x.value]),
    [
      ["2026-09-01", 55.73],
      ["2026-08-01", 58.78],
    ],
  );

  // Jika robots.txt melarang, dilewati secara jujur tanpa menyebut BPS_WEBAPI_KEY
  const blocked = await (
    syncBpsTpk as (deps?: {
      checkRobots?: (url: string) => Promise<boolean>;
    }) => Promise<{ saved: number; listed: number; skippedReason?: string }>
  )({
    checkRobots: async () => false,
  });
  assert.equal(blocked.saved, 0);
  assert.equal(blocked.listed, 0);
  assert.match(blocked.skippedReason ?? "", /robots\.txt/i);
  assert.doesNotMatch(blocked.skippedReason ?? "", /BPS_WEBAPI_KEY/i);
});
