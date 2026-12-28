import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  calculateRelevanceScore,
  fallbackClassification,
  isExpiredEvent,
  isMarketRelevant,
} from "./classifier";
import { resolveEvidenceReviewDate } from "./ingest-crawlai-evidence";
import { buildNewsPrompt, loadCandidateNews } from "./news-relevance";
import { buildKindPrompt } from "./promo-kind";

describe("Market classifier, news relevance, promo-kind, & Crawl4AI evidence year-rollover", () => {
  it("tidak membuang berita terbit 31 Des tahun lalu pada pagi 1 Jan 2027, 2030, dan 2037", () => {
    for (const rolloverYear of [2027, 2030, 2037]) {
      const prevYear = rolloverYear - 1;
      const refJan1 = new Date(`${rolloverYear}-01-01T01:00:00.000Z`);
      const dec31Article = {
        title: `Perayaan Malam Tahun Baru ${prevYear} di Pantai Anyer Resmi Ditutup Meriah`,
        text: `Okupansi hotel dan resort di kawasan Anyer mencapai 95 persen sepanjang libur akhir tahun ${prevYear}.`,
        publishedAt: `${prevYear}-12-31T10:00:00.000Z`,
        referenceDate: refJan1,
      };

      expect(isExpiredEvent(dec31Article, refJan1), `rollover ${rolloverYear}`).toBe(false);
      expect(isMarketRelevant(dec31Article), `relevant ${rolloverYear}`).toBe(true);
      const cls = fallbackClassification(dec31Article);
      expect(cls.isExpired).toBe(false);
      expect(cls.relevanceScore).toBeGreaterThanOrEqual(75);
    }
  });

  it("mendeteksi tahun lawas (<= currentYear - 2) dan artikel > 365 hari secara dinamis melintasi 2027, 2030, 2037", () => {
    // Pada 2027-01-01: event 2025 adalah currentYear - 2 -> kedaluwarsa; event 2026 masih hangat
    const jan2027 = new Date("2027-01-01T00:00:00.000Z");
    expect(
      isExpiredEvent(
        {
          title: "Festival Budaya Pesisir Anyer 2025 Sukses Digelar",
          text: "Agenda wisata Anyer 2025 telah berakhir meriah.",
          referenceDate: jan2027,
        },
        jan2027,
      ),
    ).toBe(true);

    // Berita terbit > 365 hari lalu pada 2027-04-01 -> kedaluwarsa
    const apr2027 = new Date("2027-04-01T00:00:00.000Z");
    expect(
      isExpiredEvent(
        {
          title: "Promo Libur Lebaran Hotel Anyer",
          text: "Paket menginap pantai Anyer.",
          publishedAt: "2026-03-15T00:00:00.000Z",
          referenceDate: apr2027,
        },
        apr2027,
      ),
    ).toBe(true);

    // Frasa penutupan > 180 hari lalu -> kedaluwarsa, sedangkan <= 180 hari tetap aktif
    const aug2027 = new Date("2027-08-01T00:00:00.000Z");
    expect(
      isExpiredEvent(
        {
          title: "Konser Pantai Anyer Resmi Ditutup",
          text: "Acara konser pantai Anyer telah berakhir.",
          publishedAt: "2026-12-31T00:00:00.000Z",
          referenceDate: aug2027,
        },
        aug2027,
      ),
    ).toBe(true);

    // Pada 2030-01-01 & 2037-01-01: tahun <= currentYear - 2 otomatis terdeteksi kedaluwarsa
    expect(
      isExpiredEvent(
        { title: "Festival Wisata Anyer 2028", text: "Acara wisata bahari Anyer 2028." },
        new Date("2030-01-01T00:00:00.000Z"),
      ),
    ).toBe(true);
    expect(
      isExpiredEvent(
        { title: "Festival Wisata Anyer 2035", text: "Acara wisata bahari Anyer 2035." },
        new Date("2037-01-01T00:00:00.000Z"),
      ),
    ).toBe(true);
  });

  it("memperketat jendela hangat tahun lalu (currentYear - 1): hanya hangat pada Jan-Feb UTC atau umur <= 90 hari", () => {
    // Desember 2026 mengevaluasi "Festival Pantai Anyer 2025" tanpa publishedAt -> kedaluwarsa
    expect(
      isExpiredEvent(
        {
          title: "Festival Pantai Anyer 2025",
          text: "Agenda festival budaya bahari pesisir Anyer tahun 2025.",
        },
        new Date("2026-12-28T00:00:00.000Z"),
      ),
    ).toBe(true);

    // November 2027 mengevaluasi "Festival 2026" tanpa publishedAt -> kedaluwarsa
    expect(
      isExpiredEvent(
        {
          title: "Festival 2026 Pantai Anyer",
          text: "Parade wisata bahari pesisir Anyer 2026.",
        },
        new Date("2027-11-15T00:00:00.000Z"),
      ),
    ).toBe(true);

    // 1 Jan 2027 mengevaluasi "Event Nataru 2026" (tanpa publishedAt maupun terbit 31 Des 2026) -> masih hangat (tidak expired)
    expect(
      isExpiredEvent(
        {
          title: "Event Nataru 2026 di Pantai Anyer",
          text: "Rangkaian acara malam pergantian tahun 2026 di kawasan Anyer.",
        },
        new Date("2027-01-01T00:00:00.000Z"),
      ),
    ).toBe(false);
    expect(
      isExpiredEvent(
        {
          title: "Event Nataru 2026 di Pantai Anyer",
          text: "Rangkaian acara malam pergantian tahun 2026 di kawasan Anyer.",
          publishedAt: "2026-12-31T10:00:00.000Z",
        },
        new Date("2027-02-15T00:00:00.000Z"),
      ),
    ).toBe(false);

    // Artikel terbit 31 Des 2026 masih hangat saat umur <= 90 hari (15 Mar 2027), namun kedaluwarsa setelah > 90 hari (15 Apr 2027)
    expect(
      isExpiredEvent(
        {
          title: "Laporan Okupansi Nataru 2026 Anyer",
          text: "Evaluasi kunjungan wisata akhir tahun 2026.",
          publishedAt: "2026-12-31T00:00:00.000Z",
        },
        new Date("2027-03-15T00:00:00.000Z"),
      ),
    ).toBe(false);
    expect(
      isExpiredEvent(
        {
          title: "Laporan Okupansi Nataru 2026 Anyer",
          text: "Evaluasi kunjungan wisata akhir tahun 2026.",
          publishedAt: "2026-12-31T00:00:00.000Z",
        },
        new Date("2027-04-15T00:00:00.000Z"),
      ),
    ).toBe(true);

    // Menyebut tahun lalu sekaligus tahun berjalan tetap tidak kedaluwarsa di luar Jan-Feb
    expect(
      isExpiredEvent(
        {
          title: "Perbandingan Festival Anyer 2026 dan 2027",
          text: "Target wisatawan 2027 melampaui capaian 2026.",
        },
        new Date("2027-11-15T00:00:00.000Z"),
      ),
    ).toBe(false);
  });

  it("calculateRelevanceScore menghitung kesegaran dinamis dari referenceDate (tanpa hardcode 2026-11-13)", () => {
    const ref2030 = new Date("2030-01-01T00:00:00.000Z");
    const freshScore = calculateRelevanceScore(
      {
        title: "Hotel Anyer Sambut Libur Awal Tahun",
        text: "Tingkat hunian kamar hotel resort Anyer meningkat.",
        publishedAt: "2029-12-25T00:00:00.000Z",
        referenceDate: ref2030,
      },
      "hotel",
      "core",
      false,
    );
    const oldScore = calculateRelevanceScore(
      {
        title: "Hotel Anyer Sambut Libur Awal Tahun",
        text: "Tingkat hunian kamar hotel resort Anyer meningkat.",
        publishedAt: "2029-05-01T00:00:00.000Z",
        referenceDate: ref2030,
      },
      "hotel",
      "core",
      false,
    );
    expect(freshScore - oldScore).toBe(15);

    const classifierSource = readFileSync(
      path.resolve(process.cwd(), "src/lib/market/classifier.ts"),
      "utf8",
    );
    expect(classifierSource).not.toContain("2026-11-13");
    expect(classifierSource).not.toContain("202[0-5]");
  });

  it("loadCandidateNews meneruskan publishedAt dan referenceDate saat menyaring kandidat di 1 Jan 2027", async () => {
    const nowJan1 = new Date("2027-01-01T03:00:00.000Z");
    const fakeClient = {
      marketItem: {
        findMany: async () => [
          {
            id: "item-fresh-dec31",
            version: 1,
            description: "Hotel resort Anyer penuh saat malam tahun baru 2026 resmi ditutup meriah",
            article: {
              title: "Okupansi Hotel Anyer Libur Tahun Baru 2026 Resmi Ditutup Meriah - Banten News",
              publishedAt: new Date("2026-12-31T12:00:00.000Z"),
              publisherUrl: "https://example.com",
            },
          },
          {
            id: "item-stale-2025",
            version: 1,
            description: "Festival Wisata Anyer 2025 telah berakhir meriah",
            article: {
              title: "Festival Wisata Anyer 2025 Sukses Digelar - Banten News",
              publishedAt: new Date("2025-11-01T00:00:00.000Z"),
              publisherUrl: "https://example.com",
            },
          },
        ],
      },
    };

    const candidates = await loadCandidateNews(10, nowJan1, fakeClient as never);
    expect(candidates.map((c) => c.id)).toEqual(["item-fresh-dec31"]);
  });

  it("buildKindPrompt & buildNewsPrompt memakai contoh tahun dinamis sesuai referenceDate (2027, 2030, 2037)", () => {
    const row = [
      {
        id: "p1",
        competitor: "Aston Anyer",
        title: "NYE Gala Dinner",
        category: "Acara",
        description: "Makan malam akhir tahun",
        recordedDay: "2027-01-01",
      },
    ];
    expect(buildKindPrompt(row, new Date("2027-01-01T00:00:00Z"))).toContain("malam tahun baru 2027 = 2027-12-31");
    expect(buildKindPrompt(row, new Date("2030-01-01T00:00:00Z"))).toContain("malam tahun baru 2030 = 2030-12-31");
    expect(buildKindPrompt(row, new Date("2037-01-01T00:00:00Z"))).toContain("malam tahun baru 2037 = 2037-12-31");

    const site = { name: "Sanghyang Indah Spa Resort", address: "Anyer, Kabupaten Serang, Banten", lat: -6.1, lng: 105.9 };
    const outlets = [{ key: "resort" as const, label: "Kamar & Resort", desc: "Kamar resort" }];
    const articles = [
      {
        id: "n1",
        title: "Festival Anyer",
        publisher: "Banten News",
        publishedDay: "2027-01-01",
        text: "Festival pantai Anyer.",
      },
    ];
    expect(buildNewsPrompt(site, outlets, articles, new Date("2027-01-01T00:00:00Z"))).toContain('"Maret 2028"');
    expect(buildNewsPrompt(site, outlets, articles, new Date("2030-01-01T00:00:00Z"))).toContain('"Maret 2031"');
    expect(buildNewsPrompt(site, outlets, articles, new Date("2037-01-01T00:00:00Z"))).toContain('"Maret 2038"');

    const newsRelSrc = readFileSync(path.resolve(process.cwd(), "src/lib/market/news-relevance.ts"), "utf8");
    expect(newsRelSrc).not.toContain('mis. "Maret 2027"');
  });

  it("resolveEvidenceReviewDate memakai published_at sah atau capturedAt aktual tanpa hardcode 2026-01-01", () => {
    const cap2027 = new Date("2027-01-01T05:30:00.000Z");
    const cap2037 = new Date("2037-01-01T08:00:00.000Z");

    expect(resolveEvidenceReviewDate("2026-12-30T10:00:00.000Z", cap2027).toISOString()).toBe(
      "2026-12-30T10:00:00.000Z",
    );
    expect(resolveEvidenceReviewDate(undefined, cap2027).toISOString()).toBe(cap2027.toISOString());
    expect(resolveEvidenceReviewDate("invalid-date", cap2037).toISOString()).toBe(cap2037.toISOString());

    const libSrc = readFileSync(path.resolve(process.cwd(), "src/lib/market/ingest-crawlai-evidence.ts"), "utf8");
    const scriptSrc = readFileSync(path.resolve(process.cwd(), "scripts/ops/ingest-crawlai-evidence.ts"), "utf8");
    expect(libSrc).not.toContain("2026-01-01T00:00:00Z");
    expect(scriptSrc).not.toContain("2026-01-01T00:00:00Z");
  });
});
