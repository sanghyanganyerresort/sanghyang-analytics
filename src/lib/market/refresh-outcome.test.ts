import { describe, expect, it } from "vitest";
import {
  isAiQuotaOrBlockMessage,
  newsOutcome,
  refreshFailed,
  taggingOutcome,
  websiteOutcome,
  type StepRecord,
} from "./refresh-outcome";
import { ALL_REFRESH_STEPS } from "./refresh-progress";

const AI_MODEL_LEAK = /\b(gemini|flash[- ]?lite|claude|openai|chatgpt|gpt-?\d|llm)\b/i;

describe("isAiQuotaOrBlockMessage", () => {
  it("mengenali galat kuota harian, free-tier 403, dan circuit breaker layanan AI", () => {
    const aiBlockMessages = [
      "Layanan analisis otomatis menolak proyek API saat ini (paket gratis tidak tersedia; aktifkan penagihan atau ganti kunci API).",
      "model tidak dapat dipanggil: Layanan analisis otomatis menolak proyek API saat ini (paket gratis tidak tersedia; aktifkan penagihan atau ganti kunci API).",
      "model tidak dapat dipanggil: Jatah harian AI sudah habis. Coba lagi besok siang.",
      "model tidak dapat dipanggil: Akses layanan analisis otomatis ditolak (kunci API tidak berlaku atau tidak memiliki izin).",
      "model tidak dapat dipanggil: Model layanan analisis otomatis tidak ditemukan. Periksa konfigurasi model.",
      "Layanan analisis otomatis menolak permintaan secara permanen. Periksa penagihan atau kunci API.",
      "403 The Gemini API free tier is not available for this project.",
      "429 RESOURCE_EXHAUSTED GenerateRequestsPerDay",
      "429 Quota exceeded for metric generate_content_free_tier_requests, limit: 0",
      "429 Rate limit exceeded (limit: 20 requests per day on Free Tier)",
      "AiServiceUnavailableError: paket gratis tidak tersedia",
      "model tidak dapat dipanggil: 403 permission_denied",
      "model tidak dapat dipanggil: 429 kuota habis",
    ];
    for (const msg of aiBlockMessages) {
      expect(isAiQuotaOrBlockMessage(msg), `seharusnya dikenali sebagai blokir AI: ${msg}`).toBe(true);
    }
  });

  it("menolak galat non-AI (HTTP 403 situs kompetitor/CAPTCHA, CDN, DB, JSON rusak, OCC, timeout) agar Zero Fallback terjaga", () => {
    const nonAiMessages = [
      null,
      undefined,
      "",
      "HTTP 403 dengan halaman tantangan anti-bot/CAPTCHA saat membuka https://anyer.astonhotelsinternational.com/rooms",
      "HTTP 403 saat membuka https://hotel.example/menu lewat browser",
      "HTTP 403 Forbidden from Instagram CDN",
      "gambar poster tidak dapat diunduh dan caption kosong (HTTP 403 Forbidden)",
      "hasil model gagal disimpan: invalid byte sequence for encoding UTF8: 0x00",
      "hasil model gagal disimpan: 429 deadlock",
      "jawaban model bukan JSON yang terbaca: Unexpected token",
      "jawaban model kosong",
      "jawaban Gemini tidak valid",
      "Mambruk: situs melarang perayap di robots.txt",
      "Mambruk: Timed out after waiting 30000ms",
      "ulasan r-1: OCC conflict",
      "Hotel A: konflik versi saat memperbarui promo",
      'Raw query failed. Code: `23514`. violates check constraint "CompetitorFact_section_check"',
      "model tidak dapat dipanggil: connect ECONNREFUSED 127.0.0.1:443",
    ];
    for (const msg of nonAiMessages) {
      expect(isAiQuotaOrBlockMessage(msg), `TIDAK boleh dianggap blokir AI: ${String(msg)}`).toBe(false);
    }
  });
});

describe("websiteOutcome: isolasi blokir AI vs kegagalan nyata non-AI", () => {
  const aiBlock =
    "Layanan analisis otomatis menolak proyek API saat ini (paket gratis tidak tersedia; aktifkan penagihan atau ganti kunci API).";

  it("mengembalikan 'sebagian' ketika semua situs gagal semata-mata karena aiBlockedReason dan penawaran situs Sanghyang berhasil diperiksa", () => {
    const outcome = websiteOutcome({
      sites: 6,
      saved: 2,
      siteFailures: [
        `Mambruk: ${aiBlock}`,
        `Aston: ${aiBlock}`,
        `Novus: ${aiBlock}`,
        `Jayakarta: ${aiBlock}`,
        `Marbella: ${aiBlock}`,
        `Pisita: ${aiBlock}`,
      ],
      ownFailure: null,
      aiBlockedReason: aiBlock,
      nonAiSiteFailures: 0,
      ownOffersChecked: true,
    });
    expect(outcome.status).toBe("sebagian");
    expect(outcome.detail).not.toMatch(AI_MODEL_LEAK);
    expect(outcome.detail).toMatch(/ditunda|kuota|paket/i);
    expect(outcome.issue).toBeTruthy();
    expect(outcome.issue).not.toMatch(AI_MODEL_LEAK);
  });

  it("mengembalikan 'dilewati' ketika semua situs gagal semata-mata karena aiBlockedReason dan tidak ada data non-AI pada langkah itu", () => {
    const outcome = websiteOutcome({
      sites: 6,
      saved: 0,
      siteFailures: [`Mambruk: ${aiBlock}`, `Aston: ${aiBlock}`, `Novus: ${aiBlock}`, `Jayakarta: ${aiBlock}`, `Marbella: ${aiBlock}`, `Pisita: ${aiBlock}`],
      ownFailure: null,
      aiBlockedReason: aiBlock,
      nonAiSiteFailures: 0,
      ownOffersChecked: false,
    });
    expect(outcome.status).toBe("dilewati");
    expect(outcome.detail).not.toMatch(AI_MODEL_LEAK);
    expect(outcome.issue).toBeTruthy();
  });

  it("tetap mengembalikan 'gagal' bila ownFailure terjadi walau aiBlockedReason aktif (Zero Fallback)", () => {
    const outcome = websiteOutcome({
      sites: 2,
      saved: 0,
      siteFailures: [`Mambruk: ${aiBlock}`, `Aston: ${aiBlock}`],
      ownFailure: "connect ECONNREFUSED",
      aiBlockedReason: aiBlock,
      nonAiSiteFailures: 0,
      ownOffersChecked: false,
    });
    expect(outcome.status).toBe("gagal");
  });

  it("tetap mengembalikan 'gagal' bila ada kegagalan situs non-AI (mis. browser crash / robots.txt / DB error) meski aiBlockedReason juga aktif", () => {
    const outcome = websiteOutcome({
      sites: 2,
      saved: 0,
      siteFailures: ["Mambruk: Timed out after waiting 30000ms", `Aston: ${aiBlock}`],
      ownFailure: null,
      aiBlockedReason: aiBlock,
      nonAiSiteFailures: 1,
      ownOffersChecked: true,
    });
    expect(outcome.status).toBe("gagal");
  });

  it("tetap mengembalikan 'gagal' bila ada kegagalan non-AI pada klasifikasi jenis promo (mis. konflik OCC/DB) ketika 0 situs terbaca", () => {
    const outcome = websiteOutcome({
      sites: 2,
      saved: 0,
      kindFailures: 1,
      nonAiKindFailures: 1,
      siteFailures: [`Mambruk: ${aiBlock}`, `Aston: ${aiBlock}`],
      ownFailure: null,
      aiBlockedReason: aiBlock,
      nonAiSiteFailures: 0,
      ownOffersChecked: true,
    });
    expect(outcome.status).toBe("gagal");
  });

  it("tetap mengembalikan 'gagal' bila semua situs gagal tanpa aiBlockedReason", () => {
    const outcome = websiteOutcome({
      sites: 2,
      saved: 0,
      siteFailures: ["Mambruk: HTTP 500", "Aston: HTTP 503"],
      ownFailure: null,
      aiBlockedReason: null,
      nonAiSiteFailures: 2,
      ownOffersChecked: true,
    });
    expect(outcome.status).toBe("gagal");
  });
});

describe("taggingOutcome: isolasi blokir AI vs kegagalan nyata non-AI", () => {
  const aiBlock =
    "Layanan analisis otomatis menolak proyek API saat ini (paket gratis tidak tersedia; aktifkan penagihan atau ganti kunci API).";

  it("mengembalikan 'dilewati' saat checked=0 semata-mata karena aiBlockedReason dengan keterangan jujur bahwa ulasan baru tetap tersimpan", () => {
    const outcome = taggingOutcome({
      attempted: 45,
      checked: 0,
      tagged: 0,
      failures: [aiBlock],
      aiBlockedReason: aiBlock,
      nonAiFailures: 0,
    });
    expect(outcome.status).toBe("dilewati");
    expect(outcome.detail).toMatch(/ditunda/i);
    expect(outcome.detail).toMatch(/ulasan baru tetap tersimpan/i);
    expect(outcome.detail).not.toMatch(AI_MODEL_LEAK);
    expect(outcome.issue).toBeTruthy();
    expect(outcome.issue).not.toMatch(AI_MODEL_LEAK);
  });

  it("tetap mengembalikan 'gagal' saat ada kegagalan non-AI (JSON rusak / OCC / DB) walau aiBlockedReason juga terisi", () => {
    const outcome = taggingOutcome({
      attempted: 45,
      checked: 0,
      tagged: 0,
      failures: ["ulasan r-1: OCC conflict", aiBlock],
      aiBlockedReason: aiBlock,
      nonAiFailures: 1,
    });
    expect(outcome.status).toBe("gagal");
  });

  it("tetap mengembalikan 'gagal' saat checked=0 tanpa aiBlockedReason", () => {
    const outcome = taggingOutcome({
      attempted: 45,
      checked: 0,
      tagged: 0,
      failures: ["jawaban layanan ekstraksi tidak valid"],
      aiBlockedReason: null,
      nonAiFailures: 1,
    });
    expect(outcome.status).toBe("gagal");
  });
});

describe("refreshFailed: simulasi 12 langkah Nightly Run #30", () => {
  const buildSteps = (overrides: Partial<Record<StepRecord["key"], StepRecord["status"]>>): StepRecord[] =>
    ALL_REFRESH_STEPS.map((s) => ({
      key: s.key,
      label: s.label,
      status: overrides[s.key] ?? "berhasil",
      detail: `${s.label} selesai.`,
    }));

  it("tidak gagal palsu (failed=false) ketika seluruh scraper non-AI berhasil dan langkah AI ditunda/sebagian karena blokir kuota/free-tier", () => {
    const steps = buildSteps({
      berita: "sebagian",
      sosmed: "dilewati",
      situs: "sebagian",
      penandaan: "dilewati",
      tipe_kamar: "dilewati",
      menu_pesaing: "sebagian",
      analisis_graf: "sebagian",
    });
    expect(refreshFailed(steps)).toBe(false);
  });

  it("tetap gagal (failed=true) jika ada satu langkah non-AI yang gagal sungguhan (mis. tarif / ulasan / rating)", () => {
    const steps = buildSteps({
      tarif: "gagal",
      situs: "sebagian",
      penandaan: "dilewati",
      tipe_kamar: "dilewati",
      menu_pesaing: "dilewati",
      analisis_graf: "sebagian",
    });
    expect(refreshFailed(steps)).toBe(true);
  });

  it("regresi adversarial: menolak false-positive quota infrastruktur non-AI dan membersihkan GEMINI_API_KEY / nama model bertanda hubung", () => {
    expect(isAiQuotaOrBlockMessage("Hotel A: disk quota exceeded")).toBe(false);
    expect(isAiQuotaOrBlockMessage("Hotel A: CloudFront quota exceeded")).toBe(false);
    expect(isAiQuotaOrBlockMessage("storage quota exceeded on table")).toBe(false);

    const newsOut = newsOutcome("success", { error: "GEMINI_API_KEY belum diisi (models/gemini-3.5-flash-lite)" });
    expect(newsOut.detail).not.toMatch(/gemini/i);
    expect(newsOut.issue).not.toMatch(/gemini/i);
    expect(newsOut.detail).not.toContain("GEMINI_API_KEY");

    const siteOut = websiteOutcome({
      sites: 3,
      saved: 0,
      siteFailures: ["A: GEMINI_API_KEY invalid for models/gemini-3.5-flash-lite"],
      ownFailure: null,
      aiBlockedReason: "GEMINI_API_KEY invalid for models/gemini-3.5-flash-lite",
      nonAiSiteFailures: 0,
      ownOffersChecked: true,
    });
    expect(siteOut.status).toBe("sebagian");
    expect(siteOut.detail).not.toMatch(/gemini/i);
    expect(siteOut.issue).not.toMatch(/gemini/i);
    expect(siteOut.issue).not.toContain("-3.5-");
  });
});
