import { generateWithRetry } from "../gemini";
import { humanizeDeep } from "../humanize-text";
import { DISPROVEN_FACILITY_CLAIM } from "./resort-strategy";

export type ContentDraftVhpContext = {
  focusKind?: string;
  itemName?: string;
  insight?: string;
};

export type ContentDraftInput = {
  /** Opsional pada mode promo internal berbasis VHP; tetap diisi pada mode balasan promo kompetitor. */
  competitorName?: string;
  promoTitle: string;
  promoCategory: string;
  counterStrategy: string;
  outletName?: string;
  /** Konteks data VHP (menu kurang laku/terlaris, tipe kamar, hasil audit promo) tanpa nominal rupiah. */
  vhpContext?: ContentDraftVhpContext;
  /** Judul draf sebelumnya untuk topik yang sama; tiap klik meminta versi baru yang berbeda. */
  previousHeadlines?: string[];
};

export type SocialDraftReels = {
  format: "reels";
  headline: string;
  hook3Sec: string;
  visualDirection: string;
  caption: string;
  audioRecommendation: string;
  callToAction: string;
  hashtags: string[];
};

export type SocialDraftTikTok = {
  format: "tiktok";
  headline: string;
  hookPOV: string;
  storyline: string[];
  caption: string;
  soundTrend: string;
  callToAction: string;
  hashtags: string[];
};

export type GeneratedContentDraftBundle = {
  competitorContext: {
    competitorName: string;
    promoTitle: string;
    counterStrategy: string;
  };
  vhpContext?: ContentDraftVhpContext;
  generatedAt: string;
  reels: SocialDraftReels;
  tiktok: SocialDraftTikTok;
};

/**
 * Pola nominal rupiah atau angka omset yang dilarang masuk ke konteks VHP maupun draf publik.
 */
const RUPIAH_AMOUNT_RE = /\b(?:rp\.?|idr)\s*[\d.,]+/i;
const RUPIAH_WORD_UNIT_RE = /\b\d[\d.,]*\s*(?:juta|jt|miliar|milyar|ribu|rb)\b/i;
const OMSET_REVENUE_RE = /\b(?:omset|omzet|revenue|pendapatan)\b/i;

export function containsRupiahLeak(text: string | null | undefined): boolean {
  if (!text) return false;
  return RUPIAH_AMOUNT_RE.test(text) || RUPIAH_WORD_UNIT_RE.test(text) || OMSET_REVENUE_RE.test(text);
}

export type ParseContentDraftResult =
  | { ok: true; input: ContentDraftInput }
  | { ok: false; status: number; error: string };

function cleanOptionalText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

/**
 * Memvalidasi payload pembuat draf konten untuk mode promo internal berbasis VHP maupun mode lama berbasis kompetitor.
 * Menolak keras setiap nominal rupiah atau angka omset pada konteks VHP dan arahan promo (Zero Rupiah Leak).
 */
export function parseGenerateContentPayload(body: unknown): ParseContentDraftResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "Payload tidak valid" };
  }

  const raw = body as Record<string, unknown>;
  const promoTitle = cleanOptionalText(raw.promoTitle, 200);
  const counterStrategy = cleanOptionalText(raw.counterStrategy, 500);
  const competitorName = cleanOptionalText(raw.competitorName, 150);
  const promoCategory = cleanOptionalText(raw.promoCategory, 80) ?? "Promo Sanghyang";
  const outletName = cleanOptionalText(raw.outletName, 100);

  let vhpContext: ContentDraftVhpContext | undefined;
  if (raw.vhpContext !== undefined && raw.vhpContext !== null) {
    if (typeof raw.vhpContext !== "object" || Array.isArray(raw.vhpContext)) {
      return { ok: false, status: 400, error: "Format vhpContext tidak valid" };
    }
    const ctx = raw.vhpContext as Record<string, unknown>;
    const focusKind = cleanOptionalText(ctx.focusKind, 60);
    const itemName = cleanOptionalText(ctx.itemName, 140);
    const insight = cleanOptionalText(ctx.insight, 320);

    if (containsRupiahLeak(focusKind) || containsRupiahLeak(itemName) || containsRupiahLeak(insight)) {
      return {
        ok: false,
        status: 400,
        error: "Konteks VHP tidak boleh memuat nominal rupiah atau angka omset.",
      };
    }

    if (focusKind || itemName || insight) {
      vhpContext = {
        ...(focusKind ? { focusKind } : {}),
        ...(itemName ? { itemName } : {}),
        ...(insight ? { insight } : {}),
      };
    }
  }

  if (!promoTitle || !counterStrategy) {
    return {
      ok: false,
      status: 400,
      error: "promoTitle dan counterStrategy wajib diisi",
    };
  }

  if (containsRupiahLeak(promoTitle) || containsRupiahLeak(counterStrategy)) {
    return {
      ok: false,
      status: 400,
      error: "Judul dan arahan konten tidak boleh memuat nominal rupiah atau angka omset.",
    };
  }

  const previousHeadlines = Array.isArray(raw.previousHeadlines)
    ? raw.previousHeadlines
        .filter((h): h is string => typeof h === "string" && h.trim().length > 0)
        .slice(-9)
        .map((h) => h.trim().slice(0, 200))
    : undefined;

  return {
    ok: true,
    input: {
      ...(competitorName ? { competitorName } : {}),
      promoTitle,
      promoCategory,
      counterStrategy,
      ...(outletName ? { outletName } : {}),
      ...(vhpContext ? { vhpContext } : {}),
      ...(previousHeadlines && previousHeadlines.length > 0 ? { previousHeadlines } : {}),
    },
  };
}

/**
 * Kata yang merusak posisi harga bintang 4, membocorkan istilah strategi internal, menyebut nama mesin AI,
 * menyebut omset/nominal rupiah internal, atau mengklaim fasilitas di luar situs resmi Sanghyang.
 */
const OFF_POSITIONING = new RegExp(
  `termurah|paling murah|harga miring|boncos|lantai pasar|harga bersih|paritas|fase [12]|gemini|chatgpt|openai|claude|flash-lite|\\bomset\\b|\\bomzet\\b|\\brevenue\\b|${DISPROVEN_FACILITY_CLAIM.source}`,
  "i",
);

export const violatesPricePositioning = (draft: unknown) => {
  const serialized = JSON.stringify(draft);
  return OFF_POSITIONING.test(serialized) || RUPIAH_AMOUNT_RE.test(serialized);
};

export function createFallbackContentDraft(input: ContentDraftInput): GeneratedContentDraftBundle {
  const outlet = input.outletName?.trim() || "Sanghyang Indah Spa Resort";
  const itemName = input.vhpContext?.itemName?.trim();
  const focusHeadline = itemName ? `${itemName} di ${outlet}: Momen Santai di Tepi Pantai Anyer` : `Satu-satunya Natural Hot Spring di Anyer: Hot Spring Aquamedic di ${outlet}`;

  return {
    competitorContext: {
      competitorName: input.competitorName?.trim() ?? "",
      promoTitle: input.promoTitle,
      counterStrategy: input.counterStrategy,
    },
    ...(input.vhpContext ? { vhpContext: input.vhpContext } : {}),
    generatedAt: new Date().toISOString(),
    reels: {
      format: "reels",
      headline: focusHeadline,
      hook3Sec: itemName
        ? `Sudah pernah coba ${itemName} sambil menikmati suasana pantai di ${outlet}?`
        : "Tahu gak kalau di Anyer ada resort tepi pantai yang punya natural hot spring sendiri?",
      visualDirection: itemName
        ? `Buka video dari suasana ${outlet} menjelang sore, lalu sorot dekat ${itemName} dengan latar taman tropis dan pantai Anyer.`
        : "Buka video dari teras kamar menuju dermaga saat sunset, lanjut ke kolam Hot Spring Aquamedic di bawah paviliun beratap ilalang.",
      caption: itemName
        ? `Waktu paling pas menikmati ${itemName} di ${outlet}.\n\nSuasana tepi pantai yang tenang, taman tropis yang rindang, dan pilihan pengalaman lengkap mulai dari kuliner dermaga hingga Hot Spring Aquamedic, satu-satunya natural hot spring di Anyer.\n\nAjak keluarga atau teman untuk datang akhir pekan ini.`
        : `Liburan yang benar-benar bikin pulih di tepi pantai Anyer.\n\nDi ${outlet}, kamu bisa menikmati taman tropis yang rindang, sunset Selat Sunda dari dermaga, plus berendam di Hot Spring Aquamedic, satu-satunya natural hot spring di Anyer.\n\nTag orang tersayangmu yang butuh healing akhir pekan ini.`,
      audioRecommendation: "Trending Acoustic Chill / Warm Sunset Surf Vibes",
      callToAction: `Kirim DM atau hubungi WhatsApp resmi kami untuk info jadwal dan penawaran ${outlet}.`,
      hashtags: ["#SanghyangResort", "#AnyerBeach", "#ExploreBanten", "#WisataAnyer", "#StaycationAnyer"],
    },
    tiktok: {
      format: "tiktok",
      headline: itemName ? `POV: Mampir ke ${outlet} Buat Coba ${itemName}` : "POV: Liburan Anti-Mainstream di Anyer",
      hookPOV: itemName
        ? `POV: Kamu lagi di Anyer dan nemu ${itemName} paling pas dinikmati sore hari di ${outlet}...`
        : "POV: Kamu nemu resort tepi pantai di Anyer yang punya natural hot spring sendiri...",
      storyline: itemName
        ? [
            `Detik 0-3: POV masuk ke area ${outlet} dengan pemandangan pantai dan taman tropis.`,
            `Detik 4-10: Sorotan dekat ${itemName} dan suasana meja bersama keluarga atau teman.`,
            "Detik 11-20: Lanjut jalan santai di dermaga menjelang sunset dan relaksasi di Hot Spring Aquamedic.",
          ]
        : [
            "Detik 0-3: POV membuka pintu kamar dengan pemandangan taman dan pohon kelapa.",
            "Detik 4-10: Menunjukkan suasana santai di beanbag Dragon Beach Club dan aroma seafood bakar Sunset Grill.",
            "Detik 11-20: Momen sore berendam di Hot Spring Aquamedic yang bikin badan rileks.",
          ],
      caption: itemName
        ? `Gak nyangka suasana di ${outlet} se-nyaman ini buat nikmati ${itemName}! Pas banget buat agenda sore atau akhir pekan bareng orang terdekat.`
        : `Gak nyangka nemu tempat se-cozy ini di Anyer! Suasananya tenang, sunsetnya cantik dari dermaga, dan ada natural hot spring satu-satunya di Anyer.\n\nYuk agendakan bareng bestie kamu.`,
      soundTrend: "Original Sound POV / Lo-fi Chill Surf Trip",
      callToAction: "Cek tautan di bio kami untuk reservasi langsung dan info penawaran terbaru.",
      hashtags: ["#TikTokTravel", "#HiddenGemAnyer", "#HealingAnyer", "#InfoAnyer", "#RekomendasiHotel"],
    },
  };
}

function buildContentPrompt(input: ContentDraftInput, previous: string[]): string {
  const outlet = input.outletName?.trim() || "Sanghyang Indah Spa Resort";
  const competitor = input.competitorName?.trim() || "";
  const isVhpMode = Boolean(input.vhpContext) || !competitor;

  const contextSection = isVhpMode
    ? `Tugasmu adalah membuat DRAF KONTEN PROMO MEDIA SOSIAL SANGHYANG SENDIRI (Instagram Reels dan TikTok POV) berdasarkan data operasional internal VHP berikut:

<KONTEKS_PROMO_SANGHYANG>
Outlet: ${outlet}
Judul / Topik Promo: ${input.promoTitle}
Kategori Kampanye: ${input.promoCategory}
${input.vhpContext?.focusKind ? `Fokus Data VHP: ${input.vhpContext.focusKind}\n` : ""}${input.vhpContext?.itemName ? `Item / Tipe Kamar / Promo Acuan: ${input.vhpContext.itemName}\n` : ""}${input.vhpContext?.insight ? `Catatan Sinyal VHP: ${input.vhpContext.insight}\n` : ""}Arahan Penawaran: ${input.counterStrategy}
</KONTEKS_PROMO_SANGHYANG>${
        competitor
          ? `\n<CELAH_PASAR_OPSIONAL>\nReferensi pembanding sekitar (opsional, jangan disebut namanya di caption): ${competitor}\n</CELAH_PASAR_OPSIONAL>\n`
          : ""
      }`
    : `Tugasmu adalah membuat STRATEGI BALASAN KONTEN MEDIA SOSIAL (Instagram Reels dan TikTok POV) untuk mengimbangi promo kompetitor berikut:

<KOMPETITOR>
Nama Kompetitor: ${competitor}
Judul Promo/Event: ${input.promoTitle}
Kategori: ${input.promoCategory}
</KOMPETITOR>

<TAKTIK_BALASAN_SANGHYANG>
Rekomendasi Taktis: ${input.counterStrategy}
Outlet Terkait: ${outlet}
</TAKTIK_BALASAN_SANGHYANG>`;

  return `Kamu adalah Creative Social Media Director profesional untuk Sanghyang Indah Spa Resort Anyer (resort tepi pantai dengan 7 tipe kamar, suite, dan villa; Sunset Grill di tepi dermaga; Dragon Beach Club; D'Bistro; D'Bar & Karaoke; D'Spa yang memiliki Hot Spring Aquamedic, satu-satunya natural hot spring di Anyer, buka 09.00-22.00).

${contextSection}
${previous.length ? `\n<DRAF_SEBELUMNYA>\nJudul draf sebelumnya untuk promo yang sama: ${JSON.stringify(previous)}\nBuat versi baru: sudut cerita, hook, judul, dan caption harus berbeda dari draf sebelumnya.\n</DRAF_SEBELUMNYA>\n` : ""}
<GAYA_TULISAN>
Tulis seperti admin media sosial manusia: tanpa em dash (—), tanpa pujian kosong, tanpa menyebut nama mesin AI, dan tanpa membocorkan data internal (omset, persentase VHP, jumlah porsi kasir) ke teks publik.
</GAYA_TULISAN>

<ATURAN_POSISI_HARGA_WAJIB>
- Sanghyang adalah resort bintang 4 yang menjual nilai (natural hot spring satu-satunya di Anyer, taman tropis, sunset di dermaga), bukan hotel murah.
- Jangan menulis "termurah", "paling murah", "harga miring", "anti boncos", atau membandingkan harga dengan kompetitor.
- Jangan menjanjikan potongan harga kamar dan jangan mencantumkan angka rupiah karangan atau angka omset. Penawaran berupa nilai tambah: bundling menu, voucher Hot Spring Aquamedic, sesi D'Spa, sarapan, atau voucher F&B.
- Sebut hot spring sebagai "Hot Spring Aquamedic" atau "natural hot spring". Jangan menyebutnya "onsen", "belerang", atau "vulkanik", dan jangan menyebut suhu air, akses "24 jam", gratis untuk tamu menginap, "pasir putih", atau kolam renang di Dragon Beach Club, karena tidak tercantum di situs resmi.
- Arahan strategi dan sinyal VHP di atas adalah bahan internal: jangan menyalinnya mentah dan jangan menyebut istilah "lantai pasar", "harga bersih", "paritas", "VHP", atau "Fase".
- Jangan mengarang harga, tanggal, atau fasilitas di luar data di atas.
</ATURAN_POSISI_HARGA_WAJIB>

Instruksi:
Keluarkan HANYA JSON valid (tanpa markdown pembuka/penutup) dengan struktur:
{
  "reels": {
    "format": "reels",
    "headline": "string",
    "hook3Sec": "string",
    "visualDirection": "string",
    "caption": "string",
    "audioRecommendation": "string",
    "callToAction": "string",
    "hashtags": ["string"]
  },
  "tiktok": {
    "format": "tiktok",
    "headline": "string",
    "hookPOV": "string",
    "storyline": ["string"],
    "caption": "string",
    "soundTrend": "string",
    "callToAction": "string",
    "hashtags": ["string"]
  }
}`;
}

/**
 * Menghasilkan 2 draf konten media sosial (Reels, TikTok) berbasis sinyal VHP Sanghyang
 * atau konteks promo pasar, dengan pagar ketat posisi merek, tanpa em dash, tanpa rupiah omset, dan tanpa nama mesin AI.
 */
export async function generateSocialContentDrafts(
  input: ContentDraftInput,
  deps: { generate?: (prompt: string) => Promise<string> } = {},
): Promise<GeneratedContentDraftBundle> {
  // Template hanya pengganti draf yang melanggar aturan posisi merek/keamanan. Galat layanan dilempar ke route agar transparan.
  const fallback = createFallbackContentDraft(input);
  const generate = deps.generate ?? (async (prompt: string) => (await generateWithRetry({ contents: prompt })).text);
  const previous = (input.previousHeadlines ?? []).filter((h) => h.trim().length > 0);

  const prompt = buildContentPrompt(input, previous);
  const text = (await generate(prompt)).trim();
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error("jawaban AI tidak terbaca sebagai draf konten");

  const parsed = humanizeDeep(JSON.parse(jsonMatch[0]) as Partial<GeneratedContentDraftBundle>);
  const compliant = <T,>(draft: T | undefined, backup: T, format: string): T => {
    if (!draft) return backup;
    if (!violatesPricePositioning(draft)) return draft;
    console.warn(`[ai-content-generator] Draf ${format} melanggar pagar posisi harga atau keamanan, memakai template.`);
    return backup;
  };

  return {
    competitorContext: {
      competitorName: input.competitorName?.trim() ?? "",
      promoTitle: input.promoTitle,
      counterStrategy: input.counterStrategy,
    },
    ...(input.vhpContext ? { vhpContext: input.vhpContext } : {}),
    generatedAt: new Date().toISOString(),
    reels: compliant(parsed.reels, fallback.reels, "reels"),
    tiktok: compliant(parsed.tiktok, fallback.tiktok, "tiktok"),
  };
}
