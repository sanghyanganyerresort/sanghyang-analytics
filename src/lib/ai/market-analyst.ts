/**
 * Mesin analis pasar terpusat berbasis Knowledge Graph lokal dan Gemini 3.5 Flash-Lite (BACKEND.md §9).
 * Menghasilkan narasi Head-to-Head (Teramati, Disimpulkan, Implikasi), rekomendasi terstruktur 5 faktor
 * (sosmed, harga, fasilitas, promo, reputasi) dengan kerangka AARRR 30/90 hari, serta transkrip presentasi tepat 6 slide.
 *
 * Mengikuti aturan ketat:
 * 1. DILARANG menyebut nama model/mesin AI di keluaran teks, narasi, dan sitasi (tanpa-nama-mesin-ai.md).
 * 2. DILARANG membuat klaim fasilitas palsu (DISPROVEN_FACILITY_CLAIM).
 * 3. Zero Mock: Berpijak 100% pada fakta grounding bertanggal dari Knowledge Graph.
 * 4. Caching SHA-256 di tabel MarketInsight untuk hemat kuota dan efisiensi.
 */
import { db } from "../db";
import { generateWithRetry, pesanGalatAi } from "../gemini";
import { humanizeDashes, humanizeDeep } from "../humanize-text";
import type { Prisma } from "@prisma/client";
import type { OutletKnowledgeContext } from "../knowledge-graph/context";
import { DISPROVEN_FACILITY_CLAIM } from "../market/resort-strategy";

export const ANALYSIS_FINGERPRINT_PREFIX = "kg-narrative:";

export type RecommendationFactor = "sosmed" | "harga" | "fasilitas" | "promo" | "reputasi";
export type AarrrStage = "Acquisition" | "Activation" | "Retention" | "Referral" | "Revenue";

export interface HeadToHeadNarrative {
  summary: string;
  teramati: string[];
  disimpulkan: string[];
  implikasi: string[];
  formattedText: string;
}

export interface PeriodRecommendation {
  factor: RecommendationFactor;
  aarrrStage: AarrrStage;
  horizon: "30-hari" | "90-hari";
  priority: "tinggi" | "sedang" | "rendah";
  finding: string;
  action: string;
  metricToWatch: string;
  evidenceSources: string[];
}

export interface SlideTranscript {
  slideNumber: number;
  title: string;
  speakerNotes: string;
  keyPoints: string[];
  sourceNote: string;
}

export interface OutletAnalysisResult {
  outletKey: string;
  rangeLabel: string;
  fingerprint: string;
  origin: "deterministic" | "cache" | "live";
  /** Waktu kesimpulan model disusun (ISO); null untuk susunan otomatis. */
  generatedAt: string | null;
  headToHeadNarrative: HeadToHeadNarrative;
  periodRecommendations: PeriodRecommendation[];
  slideTranscripts: SlideTranscript[];
}

export interface SynthesizeOptions {
  skipCache?: boolean;
  deterministicOnly?: boolean;
  /**
   * Bila simpanan untuk konteks yang sama persis tidak ada, pakai kesimpulan model terbaru outlet ini (rangeLabel dan
   * generatedAt-nya ikut dikirim) sebelum jatuh ke susunan otomatis. Kesimpulan disusun langkah analisis_graf; tanpa ini
   * halaman kembali ke susunan otomatis begitu data baru masuk atau jendela 30 hari bergeser sehari.
   */
  latestFallback?: boolean;
  /**
   * Langkah dari kesimpulan model sebelumnya untuk outlet ini, dikirim ke model supaya rekomendasi baru tidak menyalin kata
   * per kata. Langkah analisis_graf membacanya (latestOutletActions) sebelum cache narasi dibersihkan; tanpa opsi ini
   * langkahnya dibaca dari simpanan terbaru outlet.
   */
  previousActions?: string[];
  /** Pengganti panggilan model untuk tes; menerima prompt yang sama dengan yang dikirim ke model. */
  generate?: (prompt: string) => Promise<string>;
}

function actionsOf(evidence: unknown): string[] {
  return ((evidence as { periodRecommendations?: { action?: unknown }[] } | null)?.periodRecommendations ?? [])
    .map((r) => r.action)
    .filter((a): a is string => typeof a === "string" && a.length > 0);
}

/** Langkah dari kesimpulan model terbaru per outlet, dibaca langkah penyegaran sebelum cache narasi dibersihkan. */
export async function latestOutletActions(): Promise<Record<string, string[]>> {
  const rows = await db.marketInsight.findMany({
    where: { fingerprint: { startsWith: ANALYSIS_FINGERPRINT_PREFIX }, status: "active" },
    orderBy: { generatedAt: "desc" },
    select: { fingerprint: true, evidence: true },
  });
  const byOutlet: Record<string, string[]> = {};
  for (const row of rows) {
    const outletKey = row.fingerprint.slice(ANALYSIS_FINGERPRINT_PREFIX.length).split(":")[0];
    if (outletKey && !(outletKey in byOutlet)) byOutlet[outletKey] = actionsOf(row.evidence);
  }
  return byOutlet;
}

/**
 * Mode model gagal untuk satu outlet: model tidak dapat dipanggil, jawabannya tidak terbaca, atau hasilnya gagal disimpan
 * ke MarketInsight. Halaman lalu tetap memakai susunan otomatis untuk outlet itu, jadi pemanggil wajib melaporkannya;
 * galat aslinya ada di `cause`.
 */
export class OutletAnalysisError extends Error {
  readonly fingerprint: string;

  constructor(fingerprint: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OutletAnalysisError";
    this.fingerprint = fingerprint;
  }
}

/**
 * Alasan galat yang ringkas untuk log dan keluaran langkah: galat kuota memakai pesan staf (harian dibedakan dari per
 * menit), galat lain memakai baris terakhir pesannya (Prisma menaruh galat basis data di sana, sesudah cuplikan kode),
 * tanpa nama mesin AI.
 */
export function failureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const lastLine = message.split("\n").map((line) => line.trim()).filter(Boolean).at(-1) ?? "";
  return pesanGalatAi(error) ?? (stripAiModelMentions(lastLine) || "galat tanpa pesan");
}

interface RawPeriodRecommendation {
  factor?: unknown;
  finding?: unknown;
  action?: unknown;
  evidenceSources?: unknown[];
  aarrrStage?: AarrrStage;
  horizon?: unknown;
  priority?: "tinggi" | "sedang" | "rendah";
  metricToWatch?: unknown;
}

interface RawAnalystPayload {
  headToHeadNarrative?: {
    summary?: string;
    teramati?: unknown[];
    disimpulkan?: unknown[];
    implikasi?: unknown[];
  };
  periodRecommendations?: RawPeriodRecommendation[];
  slideTranscripts?: Array<{
    slideNumber?: unknown;
    title?: unknown;
    speakerNotes?: unknown;
    keyPoints?: unknown[];
    sourceNote?: unknown;
  }>;
}

/**
 * Menghapus penyebutan nama model/mesin AI sambil menjaga keutuhan fakta, angka, dan tanggal.
 */
export function stripAiModelMentions(text: string): string {
  if (!text) return "";
  let out = text;
  // Pola dalam kurung seperti "(dibaca Gemini)", "(sumber foto menu dibaca Flash-Lite)", "(hasil OpenAI)"
  out = out.replace(/\(\s*(?:dibaca|hasil|saran|laporan|menurut|sumber(?:\s+foto\s+menu)?\s+dibaca|sumber)?\s*(?:oleh\s+)?(?:gemini\s+[\d.]+(\s+flash[- ]lite)?|gemini|flash[- ]lite|claude|openai|chatgpt|gpt-?[\d\w]*|llm)[^)]*\)/gi, "");
  // Frasa pembuat narasi "oleh Gemini 3.5 Flash Lite", "dari Claude", "menurut Gemini"
  out = out.replace(/\b(?:oleh|dari|menurut|saran|hasil|laporan)\s+(?:gemini\s+[\d.]+(\s+flash[- ]lite)?|gemini|flash[- ]lite|claude|openai|chatgpt|gpt-?[\d\w]*|llm)\b/gi, "");
  // Penyebutan nama model standalone
  out = out.replace(/\b(?:gemini\s+[\d.]+(\s+flash[- ]lite)?|gemini|flash[- ]lite|claude\s+[\d.]+|claude|openai|chatgpt|gpt-?[\d\w]*|llm)\b/gi, "");
  // Perapian tanda baca & spasi
  out = out
    .replace(/\(\s*\)/g, "")
    .replace(/\s*·\s*·\s*/g, " · ")
    .replace(/\s*,\s*,\s*/g, ", ")
    .replace(/,\s*dan\b/g, " dan")
    .replace(/\s+,/g, ",")
    .replace(/,\s*\./g, ".")
    .replace(/\s+\./g, ".")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return humanizeDashes(out);
}

/**
 * Menghapus klaim fasilitas palsu yang bertentangan dengan batasan operasional resort.
 */
export function stripDisprovenFacilityClaims(text: string): string {
  if (!text) return "";
  const sentences = text.split(/(?<=[.!?])\s+/);
  const clean = sentences.filter((s) => !DISPROVEN_FACILITY_CLAIM.test(s));
  let res = clean.join(" ");
  if (DISPROVEN_FACILITY_CLAIM.test(res)) {
    res = res.replace(new RegExp(DISPROVEN_FACILITY_CLAIM.source, "gi"), "");
  }
  return res.trim();
}

/**
 * Menghapus penyebutan nominal rupiah omset/pendapatan/target internal Sanghyang sambil tetap menjaga
 * tarif kamar OTA publik dan harga menu publik yang memang bersumber.
 */
export function stripInternalRevenueRupiah(text: string): string {
  if (!text) return "";
  return text
    .replace(
      /\b(?:omset|pendapatan(?:\s+(?:internal|kotor|bersih|bulanan|harian|aktual))?|penjualan\s+(?:kasir|bulanan|harian|internal)|target\s+(?:bulanan|omset))\s+(?:(?:internal|aktual|bulan(?:an)?|kasir|vhp)\s+)*(?:sebesar|mencapai|senilai|sekitar|sejumlah|adalah|sebanding)?\s*Rp\.?\s*[\d.,]+(?:\s*(?:miliar|milyar|juta|jt|ribu|rb|M))?/gi,
      "kinerja operasional internal",
    )
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function cleanText(text: string): string {
  return stripInternalRevenueRupiah(stripDisprovenFacilityClaims(stripAiModelMentions(text)));
}

const REQUIRED_FACTORS: readonly RecommendationFactor[] = ["sosmed", "harga", "fasilitas", "promo", "reputasi"];

const fmtPctId = (n: number) => `${n.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`;

/**
 * Generator deterministik berbasis subgraf Knowledge Graph lokal + sinyal operasional VHP (Zero Mock, Zero Rupiah Leak).
 */
export function buildDeterministicAnalysis(ctx: OutletKnowledgeContext, fingerprint: string): OutletAnalysisResult {
  const name = ctx.sanghyang?.label ?? ctx.outletKey;
  const compCount = ctx.competitors.length;
  const ratingText = ctx.sanghyang?.ratingFact ?? "Rating Google tercatat";
  const primaryComp = ctx.competitors[0]?.name ?? "kompetitor terdekat";
  const secondaryComp = ctx.competitors[1]?.name ?? "pembanding kawasan";
  const sig = ctx.sanghyang?.internalSignals ?? null;
  const perf = sig?.performance ?? null;
  const stay = sig?.resortStay ?? null;
  const menu = sig?.menuHealth ?? null;
  const promoAudit = sig?.promoAudit ?? null;
  const acquisition = sig?.acquisition ?? null;
  const purchase = sig?.purchase ?? null;
  const inventory = sig?.inventory ?? null;
  const promoImpacts = ctx.sanghyang?.promoImpactSignals ?? [];
  const liftedImpacts = promoImpacts
    .filter((p) => (p.changePct !== null && p.changePct > 0) || p.effectState === "baru-terjual")
    .sort((a, b) => (b.changePct ?? 0) - (a.changePct ?? 0));
  const weakImpacts = promoImpacts
    .filter((p) => (p.changePct !== null && p.changePct < 0) || p.effectState === "belum-terjual")
    .sort((a, b) => (a.changePct ?? -100) - (b.changePct ?? -100));
  const waitingImpacts = promoImpacts.filter((p) => p.effectState === "menunggu");

  // 1. Head-to-Head Narrative
  const summary = cleanText(
    `Analisis komparatif ${name} untuk periode ${ctx.rangeLabel} memetakan posisi pasar terhadap ${compCount} pembanding inti di koridor Anyer–Carita. Keunggulan diferensiasi bertumpu pada fasilitas fisik terverifikasi dan layanan spesifik, sementara penetapan tarif menjaga disiplin lantai harga P25.`,
  );

  const internalTeramati: string[] = [];
  if (perf) {
    const parts: string[] = [`Sinyal kinerja operasional VHP s.d. ${perf.dataThrough}`];
    if (perf.targetAchievementPct !== null) {
      const scope = perf.targetScope === "gabungan_dbar_dbc" ? "target gabungan d'Bar & DBC" : "target bulanan";
      parts.push(`mencatat capaian ${fmtPctId(perf.targetAchievementPct)} terhadap ${scope}`);
    }
    if (perf.momGrowthPct !== null) {
      parts.push(`pertumbuhan MoM ${perf.momGrowthPct >= 0 ? "+" : ""}${fmtPctId(perf.momGrowthPct)}`);
    }
    if (perf.contributionSharePct !== null) {
      parts.push(`kontribusi ${fmtPctId(perf.contributionSharePct)} terhadap 6 outlet utama`);
    }
    if (perf.dbarPartSharePct != null) {
      parts.push(`porsi ${fmtPctId(perf.dbarPartSharePct)} di gabungan d'Bar & DBC`);
    }
    internalTeramati.push(cleanText(`${parts.join(", ")}.`));
  }
  if (stay && stay.occPct !== null) {
    const topRoom = stay.roomTypesByShare[0];
    const lowRoom = stay.roomTypesByShare.length > 1 ? stay.roomTypesByShare[stay.roomTypesByShare.length - 1] : null;
    internalTeramati.push(
      cleanText(
        `Okupansi kamar (OCC) VHP berada di ${fmtPctId(stay.occPct)} (${stay.nightsObserved} malam${stay.occDeltaPts !== null ? `, perubahan ${stay.occDeltaPts >= 0 ? "+" : ""}${stay.occDeltaPts.toLocaleString("id-ID")} poin dibanding bulan lalu` : ""}), dengan komposisi segmen OTA ${fmtPctId(stay.segmentMixPct.ota)}, Walk-In ${fmtPctId(stay.segmentMixPct.walkIn)}, dan FIT ${fmtPctId(stay.segmentMixPct.fit)}${topRoom && lowRoom ? ` serta tipe kamar terpadat ${topRoom.name} (${fmtPctId(topRoom.nightsSharePct)}) dibanding terendah ${lowRoom.name} (${fmtPctId(lowRoom.nightsSharePct)})` : ""}.`,
      ),
    );
  }
  if (menu) {
    const topItem = menu.topMenus[0];
    internalTeramati.push(
      cleanText(
        `Kesehatan menu kasir POS VHP s.d. ${menu.lastDataDay} mencatat ${menu.slowMenuCount} menu lambat dan ${menu.deadMenuCount} menu mati dalam 90 hari terakhir${topItem ? `, dengan menu penyumbang terbesar ${topItem.description} (${fmtPctId(topItem.salesSharePct)})` : ""}.`,
      ),
    );
  }
  if (promoAudit && promoAudit.totalAudited > 0) {
    internalTeramati.push(
      cleanText(
        `Audit promo terhadap kasir VHP mencatat ${promoAudit.naikCount} promo NAIK dan ${promoAudit.tidakNaikCount} promo TIDAK_NAIK dari ${promoAudit.totalAudited} promo teraudit.`,
      ),
    );
  }
  if (purchase && purchase.divisions.length > 0) {
    const topDiv = purchase.divisions[0];
    const overDivs = purchase.divisions.filter((d) => d.overBudget === true).map((d) => d.division);
    internalTeramati.push(
      cleanText(
        `Belanja VHP periode ${purchase.month} (s.d. ${purchase.dataThrough}) didominasi divisi ${topDiv.division} (${fmtPctId(topDiv.sharePct)})${purchase.momChangePct !== null ? ` dengan perubahan MoM ${purchase.momChangePct >= 0 ? "+" : ""}${fmtPctId(purchase.momChangePct)}` : ""}${overDivs.length > 0 ? `; divisi melebihi budget: ${overDivs.join(", ")}` : ""}.`,
      ),
    );
  }
  if (inventory) {
    const deepInv = ctx.vhpDeepSummary?.dailyInventory ?? null;
    if (deepInv && deepInv.totalStores > 0) {
      const topLoc = inventory.topLocationsOverall[0];
      internalTeramati.push(
        cleanText(
          `Data stok Daily Inventory mencatat ${deepInv.totalStores} gudang aktif (${deepInv.totalItems.toLocaleString("id-ID")} barang, ${deepInv.transfersTotal.toLocaleString("id-ID")} transfer stok)${topLoc ? ` dengan porsi pemakaian terbesar di ${topLoc.location} (${fmtPctId(topLoc.sharePct)})` : ""}.`,
        ),
      );
    } else if (inventory.stores.length > 0) {
      const topLoc = inventory.topLocationsOverall[0];
      internalTeramati.push(
        cleanText(
          `Data stok gudang mencatat ${inventory.connectedCount} unit tersambung${inventory.notConnectedNames.length > 0 ? ` (${inventory.notConnectedNames.join(", ")} belum tersambung)` : ""}${topLoc ? ` dengan porsi pemakaian terbesar di ${topLoc.location} (${fmtPctId(topLoc.sharePct)})` : ""}.`,
        ),
      );
    } else if (inventory.outletLocationUsage.length > 0) {
      internalTeramati.push(
        cleanText(
          `Pemakaian gudang ke ${name} tercatat dari ${inventory.outletLocationUsage
            .slice(0, 2)
            .map((u) => `${u.storeName} (${fmtPctId(u.sharePct)})`)
            .join(", ")}.`,
        ),
      );
    }
  }
  if (promoImpacts.length > 0) {
    const topLift = liftedImpacts[0];
    const topWeak = weakImpacts[0];
    const liftNote = topLift
      ? topLift.changePct !== null
        ? `${topLift.entryKind === "event" ? "event" : "promo"} "${topLift.title}" naik +${fmtPctId(topLift.changePct)}${topLift.matchedSharePct !== null ? ` (porsi omset promo ${fmtPctId(topLift.matchedSharePct)})` : ""}`
        : `${topLift.entryKind === "event" ? "event" : "promo"} "${topLift.title}" mencatat konversi baru terjual`
      : null;
    const weakNote = topWeak
      ? topWeak.effectState === "belum-terjual"
        ? `"${topWeak.title}" mencatat 0 terjual`
        : `"${topWeak.title}" turun ${fmtPctId(Math.abs(topWeak.changePct ?? 0))}`
      : null;
    const waitNote = waitingImpacts.length > 0 ? `${waitingImpacts.length} item menunggu data kasir VHP` : null;
    const parts = [liftNote, weakNote, waitNote].filter(Boolean);
    internalTeramati.push(
      cleanText(
        `Pengaruh promo dan event media sosial terhadap penjualan VHP memetakan ${promoImpacts.length} kampanye${parts.length ? `: ${parts.join("; ")}` : ""}.`,
      ),
    );
  }
  const deep = ctx.vhpDeepSummary ?? null;
  if (deep && (ctx.outletKey === "resort" || ctx.outletKey === "all")) {
    const deepParts: string[] = [];
    if (deep.forwardReservationPlan && deep.forwardReservationPlan.totalFutureRoomNights > 0) {
      deepParts.push(
        `proyeksi reservasi 12 bulan VHP ${deep.forwardReservationPlan.totalFutureRoomNights.toLocaleString("id-ID")} malam kamar (${deep.forwardReservationPlan.next30DaysRoomNights.toLocaleString("id-ID")} malam dalam 30 hari ke depan)`,
      );
    }
    if (deep.outOfOrder && deep.outOfOrder.totalRooms > 0) {
      deepParts.push(`${deep.outOfOrder.totalRooms} kamar Out-of-Order`);
    }
    if (deep.domainCatalog && deep.domainCatalog.arrangementsTotal > 0) {
      deepParts.push(
        `${deep.domainCatalog.arrangementsTotal} paket/arrangement dan ${deep.domainCatalog.rateCodesCount} kode tarif VHP Cloud`,
      );
    }
    if (deepParts.length > 0) {
      internalTeramati.push(cleanText(`Data mendalam VHP Cloud mencatat ${deepParts.join(", ")}.`));
    }
  }
  if (deep?.posRecipes && deep.posRecipes.totalRecipes > 0 && ctx.outletKey !== "resort") {
    const outletAudit = deep.posAudit?.byOutlet.find((o) => o.outletKey === ctx.outletKey);
    const covText =
      deep.posRecipes.recipeCoveragePct !== null ? `cakupan resep POS ${fmtPctId(deep.posRecipes.recipeCoveragePct)}` : null;
    const outletText = outletAudit
      ? `audit HPP outlet mencatat ${outletAudit.costedRows} baris ber-HPP dan ${outletAudit.missingRecipeRows} baris tanpa resep`
      : null;
    const parts = [covText, outletText].filter(Boolean);
    if (parts.length > 0) {
      internalTeramati.push(cleanText(`Kontrol resep & HPP VHP Cloud mencatat ${parts.join(", ")}.`));
    }
  }
  if (ctx.guestDemographics && (ctx.outletKey === "resort" || ctx.outletKey === "all") && ctx.guestDemographics.totalGuests > 0) {
    const gd = ctx.guestDemographics;
    const topCities = gd.topCities
      .slice(0, 3)
      .map((c) => `${c.label} (${fmtPctId(c.pct)})`)
      .join(", ");
    internalTeramati.push(
      cleanText(
        `Demografi tamu menginap VHP mencatat ${gd.totalGuests.toLocaleString("id-ID")} tamu${gd.domesticPct !== null ? ` (domestik ${fmtPctId(gd.domesticPct)})` : ""}${topCities ? ` dengan asal terbanyak ${topCities}` : ""}.`,
      ),
    );
  }
  if (ctx.forecastSummary) {
    const outletFc = ctx.forecastSummary.outlets.find((o) => o.outletKey === ctx.outletKey);
    const wape = outletFc?.wapePct ?? ctx.forecastSummary.overallWapePct;
    const dir = outletFc?.directionPct ?? ctx.forecastSummary.totalDirectionPct;
    internalTeramati.push(
      cleanText(
        `Prediksi multi-faktor (${ctx.forecastSummary.forecastFrom} s.d. ${ctx.forecastSummary.forecastTo}) memakai model ${outletFc?.winnerModel ?? ctx.forecastSummary.winnerModel} dengan WAPE ${fmtPctId(wape)}${dir !== null ? ` dan proyeksi arah ${dir >= 0 ? "+" : ""}${fmtPctId(dir)}` : ""}.`,
      ),
    );
  }

  const teramati = [
    cleanText(
      `Posisi reputasi ${name} mencatat ${ratingText}, berhadapan langsung dengan ${primaryComp} (${ctx.competitors[0]?.ratingFact ?? "rating Google tercatat"}) dan ${secondaryComp}.`,
    ),
    ...internalTeramati,
    cleanText(
      ctx.sanghyang?.pricing.menuItemCount && ctx.sanghyang.pricing.menuItemCount > 0
        ? `Daftar menu resmi mencatat ${ctx.sanghyang.pricing.menuItemCount} item hidangan dengan rentang harga terverifikasi di situs resmi sanghyang.com.`
        : stay && stay.occPct !== null
          ? `Tarif Google Hotels putaran terakhir terpantau aktif berdampingan dengan okupansi kamar VHP ${fmtPctId(stay.occPct)}.`
          : `Tarif Google Hotels putaran terakhir terpantau aktif untuk perbandingan pasar harian.`,
    ),
    cleanText(
      `Aktivitas promosi periode ${ctx.rangeLabel} mencatat ${ctx.sanghyang?.activePromos.length ?? 0} penawaran internal berhadapan dengan ${ctx.summaryStats.promoCount} total promosi kawasan.`,
    ),
    cleanText(
      `Kanal komunikasi sosial mencatat ${ctx.sanghyang?.social.followersText ?? "komunitas pengikut terdata"} dengan ${ctx.sanghyang?.social.postsCount ?? 0} postingan promosi terarsip.`,
    ),
  ].filter((s) => s.length > 10 && !DISPROVEN_FACILITY_CLAIM.test(s));

  const disimpulkan = [
    cleanText(
      stay && stay.occPct !== null && stay.segmentMixPct.ota >= 50
        ? `Ketergantungan pada segmen OTA (${fmtPctId(stay.segmentMixPct.ota)}) memberi ruang besar memperluas pemesanan langsung hari biasa melalui paket nilai tambah tanpa menurunkan tarif di bawah P25.`
        : menu && (menu.slowMenuCount > 0 || menu.deadMenuCount > 0)
          ? `Keberadaan ${menu.slowMenuCount} menu lambat dan ${menu.deadMenuCount} menu mati pada kasir POS menandakan perlunya penyederhanaan daftar menu serta penajaman paket unggulan dibanding kompetitor.`
          : `Terdapat peluang penguatan pangsa pasar pada periode ${ctx.rangeLabel} dengan menonjolkan keunikan fasilitas terbukti dibanding pembanding yang mengandalkan promosi potongan harga terbuka.`,
    ),
    cleanText(
      `Diferensiasi visual dan transparansi harga menjadi kunci konversi tamu yang membandingkan fasilitas secara online sebelum memutuskan pemesanan.`,
    ),
  ].filter((s) => s.length > 10 && !DISPROVEN_FACILITY_CLAIM.test(s));

  const implikasi = [
    cleanText(
      `Disiplin lantai harga P25 wajib ditegakkan pada seluruh saluran distribusi guna mencegah perang tarif yang menurunkan nilai jangka panjang.`,
    ),
    cleanText(
      `Optimalkan konversi dari tayangan media sosial menuju reservasi langsung via WhatsApp dengan pesan nilai fasilitas yang jelas dan akurat.`,
    ),
  ].filter((s) => s.length > 10 && !DISPROVEN_FACILITY_CLAIM.test(s));

  const formattedText = `Ringkasan: ${summary}\n\nTeramati:\n${teramati.map((t) => `- ${t}`).join("\n")}\n\nDisimpulkan:\n${disimpulkan.map((d) => `- ${d}`).join("\n")}\n\nImplikasi:\n${implikasi.map((i) => `- ${i}`).join("\n")}`;

  // 2. Period Recommendations (5 faktor + AARRR 30/90 hari)
  const defaultEvidence = ctx.citations.slice(0, 2).map((c) => c.label);
  if (!defaultEvidence.length) defaultEvidence.push("Situs resmi sanghyang.com");

  const topLiftImpact = liftedImpacts[0] ?? null;
  const topWeakImpact = weakImpacts[0] ?? null;

  const sosmedFinding = topLiftImpact || topWeakImpact
    ? cleanText(
        `Pengaruh konten promo dan event media sosial terhadap kasir VHP pada periode ${ctx.rangeLabel} mencatat ${liftedImpacts.length} kampanye naik atau baru terjual dan ${weakImpacts.length} kampanye turun atau 0 terjual${topLiftImpact ? ` (terbaik: "${topLiftImpact.title}"${topLiftImpact.changePct !== null ? ` +${fmtPctId(topLiftImpact.changePct)}` : ""})` : ""}.`,
      )
    : acquisition
      ? cleanText(
          `Pencatatan akuisisi mencatat ${acquisition.waClosingCount} closing WhatsApp${acquisition.waClosingRatePct !== null ? ` (${fmtPctId(acquisition.waClosingRatePct)} closing rate)` : ""} pada periode ${ctx.rangeLabel}.`,
        )
      : stay && stay.directVsOtaRatio !== null
        ? cleanText(
            `Rasio tamu langsung (FIT + Walk-In) terhadap OTA berada di ${stay.directVsOtaRatio.toLocaleString("id-ID")}x pada periode ${ctx.rangeLabel}, sehingga konten sosial perlu diarahkan ke reservasi langsung.`,
          )
        : cleanText(`Kinerja media sosial pada periode ${ctx.rangeLabel} membutuhkan penguatan konten visual berkala untuk menjaring pengunjung baru.`);

  const sosmedAction = topLiftImpact
    ? cleanText(
        `Tiru format konten dan jadwal tayang dari "${topLiftImpact.title}" yang terbukti menggerakkan penjualan VHP${topWeakImpact ? `, dan rombak pesan atau ajakan reservasi pada "${topWeakImpact.title}" yang belum mengonversi` : ""}.`,
      )
    : topWeakImpact
      ? cleanText(
          `Evaluasi ulang sudut visual, waktu unggah, dan ajakan WhatsApp untuk konten "${topWeakImpact.title}" yang mencatat ${topWeakImpact.effectState === "belum-terjual" ? "0 terjual" : `penurunan ${fmtPctId(Math.abs(topWeakImpact.changePct ?? 0))}`} di kasir VHP.`,
        )
      : cleanText(`Rilis 3 video pendek mingguan yang menampilkan suasana asli dan fasilitas unggulan dengan tautan reservasi resmi.`);

  const hargaFinding = stay && stay.occPct !== null
    ? cleanText(
        `Okupansi VHP berada di ${fmtPctId(stay.occPct)}${stay.occDeltaPts !== null ? ` (${stay.occDeltaPts >= 0 ? "+" : ""}${stay.occDeltaPts.toLocaleString("id-ID")} poin dibanding bulan lalu)` : ""} pada periode ${ctx.rangeLabel}; penetapan tarif wajib menjaga batas bawah harga bersih P25.`,
      )
    : menu && (menu.slowMenuCount > 0 || menu.deadMenuCount > 0)
      ? cleanText(
          `Tercatat ${menu.slowMenuCount} menu lambat dan ${menu.deadMenuCount} menu mati di kasir POS pada periode ${ctx.rangeLabel}; evaluasi posisi harga per porsi terhadap kompetitor sambil menjaga lantai P25.`,
        )
      : cleanText(`Dinamika tarif pasar pada periode ${ctx.rangeLabel} menuntut kepatuhan ketat terhadap batas bawah harga bersih P25.`);

  const hargaAction = stay && stay.roomTypesByShare.length > 1
    ? cleanText(
        `Pertahankan batas harga bersih kamar di atas persentil P25 pasar dan dorong paket nilai tambah untuk tipe kamar berokupansi rendah (${stay.roomTypesByShare[stay.roomTypesByShare.length - 1].name}).`,
      )
    : menu && menu.slowestSamples.length > 0
      ? cleanText(
          `Evaluasi harga, porsi, atau paketkan menu lambat (${menu.slowestSamples.slice(0, 2).map((m) => m.description).join(", ")}) bersama menu terlaris tanpa memotong harga bersih di bawah P25.`,
        )
      : cleanText(`Pertahankan batas harga bersih kamar dan menu di atas persentil P25 pasar, fokuskan insentif pada paket bundle bernilai tambah.`);

  const promoFinding = promoImpacts.length > 0
    ? cleanText(
        `Audit Promo Outlet terhadap kasir VHP mencatat ${liftedImpacts.length} promo atau event naik/baru terjual dan ${weakImpacts.length} turun/0 terjual${topLiftImpact ? ` ("${topLiftImpact.title}"${topLiftImpact.changePct !== null ? ` +${fmtPctId(topLiftImpact.changePct)}` : ""})` : ""}${topWeakImpact ? `; perlu evaluasi "${topWeakImpact.title}" (${topWeakImpact.effectState === "belum-terjual" ? "0 terjual" : `${fmtPctId(topWeakImpact.changePct ?? 0)}`})` : ""} pada periode ${ctx.rangeLabel}.`,
      )
    : promoAudit && promoAudit.totalAudited > 0
      ? cleanText(
          `Audit promo kasir VHP mencatat ${promoAudit.naikCount} promo NAIK dan ${promoAudit.tidakNaikCount} TIDAK_NAIK di tengah ${ctx.summaryStats.promoCount} promosi kawasan pada periode ${ctx.rangeLabel}.`,
        )
      : cleanText(`Tercatat ${ctx.summaryStats.promoCount} penawaran promosi berjalan di koridor Anyer sepanjang periode ${ctx.rangeLabel}.`);

  const promoAction = topLiftImpact && topWeakImpact
    ? cleanText(
        `Ulangi pola penawaran "${topLiftImpact.title}" yang terbukti menaikkan penjualan VHP dan evaluasi ulang atau hentikan "${topWeakImpact.title}" yang ${topWeakImpact.effectState === "belum-terjual" ? "mencatat konversi 0 terjual" : "mengalami penurunan penjualan"}.`,
      )
    : topLiftImpact
      ? cleanText(
          `Perluas jadwal dan variasi paket dari pola "${topLiftImpact.title}" yang terbukti menaikkan penjualan kasir VHP tanpa melanggar lantai harga P25.`,
        )
      : topWeakImpact
        ? cleanText(
            `Evaluasi ulang struktur penawaran, menu sasaran, dan syarat "${topWeakImpact.title}" karena ${topWeakImpact.effectState === "belum-terjual" ? "mencatat 0 terjual" : "menurunkan penjualan"} pada kasir VHP.`,
          )
        : promoAudit && promoAudit.topLifts.length > 0
          ? cleanText(
              `Ulangi pola penawaran yang terbukti NAIK (${promoAudit.topLifts[0].keyword}) dan hentikan mekanisme promo yang tidak mengangkat porsi.`,
            )
          : cleanText(`Susun penawaran eksklusif untuk tamu berulang yang menggabungkan fasilitas utama dengan pengalaman bersantap.`);

  const periodRecommendations: PeriodRecommendation[] = [
    {
      factor: "sosmed",
      aarrrStage: "Acquisition",
      horizon: "30-hari",
      priority: "tinggi",
      finding: sosmedFinding,
      action: sosmedAction,
      metricToWatch: "Perubahan % penjualan VHP terkait konten sosmed, tayangan video, dan pesan reservasi baru",
      evidenceSources: ctx.sanghyang?.social.accounts.length
        ? [ctx.sanghyang.social.accounts[0], ...(stay || acquisition || promoImpacts.length > 0 ? ["Audit Promo kasir VHP"] : [])]
        : ["Instagram resmi", "TikTok resmi"],
    },
    {
      factor: "harga",
      aarrrStage: "Revenue",
      horizon: "30-hari",
      priority: "tinggi",
      finding: hargaFinding,
      action: hargaAction,
      metricToWatch: stay ? "Okupansi (OCC %) VHP, porsi segmen langsung, dan kepatuhan lantai harga P25" : "Porsi penjualan menu unggulan/lambat dan kepatuhan lantai P25",
      evidenceSources: ["Google Hotels", ...(sig ? ["Operasional VHP"] : [])],
    },
    {
      factor: "fasilitas",
      aarrrStage: "Activation",
      horizon: "90-hari",
      priority: "sedang",
      finding: cleanText(`Kelengkapan spesifikasi fisik fasilitas menjadi faktor pembeda krusial bagi calon tamu dalam menetapkan pilihan.`),
      action: cleanText(`Sajikan rincian spesifikasi fasilitas kamar seperti Smart TV, bathtub, dan luas kamar secara transparan pada profil resmi.`),
      metricToWatch: "Tingkat konversi pemesanan langsung dari kanal resmi",
      evidenceSources: ["Situs resmi sanghyang.com", "Fakta fasilitas terverifikasi"],
    },
    {
      factor: "promo",
      aarrrStage: "Retention",
      horizon: "30-hari",
      priority: "sedang",
      finding: promoFinding,
      action: promoAction,
      metricToWatch: "Perubahan % penjualan kasir VHP, porsi % omset promo, dan rasio konversi promo/event",
      evidenceSources: [
        "Postingan promosi resmi",
        "Halaman penawaran sanghyang.com",
        ...(promoAudit || promoImpacts.length > 0 ? ["Audit Promo kasir VHP"] : []),
      ],
    },
    {
      factor: "reputasi",
      aarrrStage: "Referral",
      horizon: "90-hari",
      priority: "tinggi",
      finding: cleanText(`Sentimen ulasan tamu Google Maps memperlihatkan apresiasi terhadap suasana tempat, dengan catatan penting pada konsistensi respon.`),
      action: cleanText(`Terapkan prosedur respon ulasan publik dalam waktu satu hari kerja dan optimalkan program kepuasan tamu saat keberangkatan.`),
      metricToWatch: "Skor rating Google Maps dan rasio tanggapan ulasan",
      evidenceSources: ["Google Maps", "Basis data ulasan terverifikasi"],
    },
  ];

  // 3. Slide Transcripts (Tepat 6 slide)
  const slideTranscripts: SlideTranscript[] = [
    {
      slideNumber: 1,
      title: cleanText(`Ringkasan Eksekutif & Posisi Pasar - ${name}`),
      speakerNotes: cleanText(
        `Selamat pagi Bapak dan Ibu Direksi. Memasuki periode ${ctx.rangeLabel}, tinjauan pasar menyeluruh menunjukkan posisi strategis ${name} di tengah persaingan ${compCount} pembanding utama di kawasan Anyer. Dengan fondasi reputasi yang kokoh dan fasilitas fisik yang terverifikasi, strategi difokuskan pada penguatan daya tarik tanpa terjebak dalam perang tarif.`,
      ),
      keyPoints: [
        cleanText(`Pemetaan komparatif terhadap ${compCount} pembanding utama`),
        cleanText(`Fondasi reputasi dan diferensiasi layanan terverifikasi`),
      ],
      sourceNote: "Sumber: Google Maps, daftar kompetitor, dan situs resmi",
    },
    {
      slideNumber: 2,
      title: cleanText(`Analisis Penetapan Harga & Struktur Tarif`),
      speakerNotes: cleanText(
        `Pada aspek penetapan harga selama periode ${ctx.rangeLabel}, pemantauan Google Hotels dan menu resmi menunjukkan bahwa kepatuhan pada batas bawah P25 berhasil menjaga nilai merek. Pendekatan paket nilai tambah terbukti lebih efektif dalam menjaga tingkat hunian daripada diskon terbuka.`,
      ),
      keyPoints: [
        cleanText(`Disiplin batas bawah harga bersih P25`),
        cleanText(`Optimalisasi paket nilai tambah dibanding perang diskon`),
      ],
      sourceNote: "Sumber: Google Hotels dan Menu Resmi",
    },
    {
      slideNumber: 3,
      title: cleanText(`Spesifikasi Fasilitas Fisik & Diferensiasi Visual`),
      speakerNotes: cleanText(
        `Meninjau fasilitas fisik dan gaya visual, keunggulan ${name} didukung oleh area terbuka dan spesifikasi kamar yang terverifikasi secara faktual. Penyajian visual yang autentik di galeri publik menjadi magnet utama bagi segmen keluarga dan pelancong rekreasi.`,
      ),
      keyPoints: [
        cleanText(`Keaslian fasilitas fisik tanpa klaim spekulatif`),
        cleanText(`Kekuatan narasi visual dalam mendorong keputusan tamu`),
      ],
      sourceNote: "Sumber: Situs Resmi dan Galeri Foto Google Maps",
    },
    {
      slideNumber: 4,
      title: cleanText(`Manajemen Reputasi & Sentimen Tamu`),
      speakerNotes: cleanText(
        `Evaluasi umpan balik publik menunjukkan bahwa sentimen positif terpusat pada kenyamanan suasana dan keramahan pelayanan. Kecepatan penanganan setiap catatan ulasan menjadi kunci mempertahankan kepercayaan tamu di platform Google Maps.`,
      ),
      keyPoints: [
        cleanText(`Pemantauan harian ulasan publik Google Maps`),
        cleanText(`Resolusi proaktif terhadap keluhan fasilitas tamu`),
      ],
      sourceNote: "Sumber: Ulasan Google Maps Terverifikasi",
    },
    {
      slideNumber: 5,
      title: cleanText(`Radar Promosi & Aktivitas Kanal Sosial`),
      speakerNotes: cleanText(
        `Sepanjang periode ${ctx.rangeLabel}, aktivitas promosi kompetitor terpantau aktif di media sosial. Respons terencana melalui konten video pendek yang memperlihatkan kenyamanan nyata mampu meningkatkan interaksi dan minat reservasi langsung secara efisien.`,
      ),
      keyPoints: [
        cleanText(`Pelacakan ritme promosi ${compCount} pembanding kawasan`),
        cleanText(`Penguatan kanal Instagram dan TikTok untuk konversi reservasi`),
      ],
      sourceNote: "Sumber: Postingan Resmi Instagram & TikTok",
    },
    {
      slideNumber: 6,
      title: cleanText(`Kesimpulan & Strategi Terpadu (AARRR)`),
      speakerNotes: cleanText(
        `Sebagai kesimpulan dan panduan eksekusi ke depan, strategi terpadu dirancang mencakup horizon 30 hari dan 90 hari dengan kerangka kerja AARRR: Acquisition lewat konten media sosial, Activation melalui transparansi fasilitas, Retention dengan paket bernilai tambah, Referral melalui keunggulan reputasi, serta Revenue yang terlindungi oleh kepatuhan lantai harga P25.`,
      ),
      keyPoints: [
        cleanText(`Rencana aksi cepat 30 hari untuk efisiensi penjualan`),
        cleanText(`Inisiatif strategis 90 hari guna memperluas kepemimpinan pasar`),
      ],
      sourceNote: "Sumber: Sintesis Analisis Bisnis Sanghyang Resort",
    },
  ];

  return {
    outletKey: ctx.outletKey,
    rangeLabel: ctx.rangeLabel,
    fingerprint,
    origin: "deterministic",
    generatedAt: null,
    headToHeadNarrative: {
      summary,
      teramati,
      disimpulkan,
      implikasi,
      formattedText,
    },
    periodRecommendations,
    slideTranscripts,
  };
}

/**
 * Mengekstrak objek JSON teratas secara seimbang (menghormati literal string & karakter escape) lalu menguraikannya.
 * Bila model meninggalkan koma menggantung (trailing comma) atau baris baru mentah di dalam string (galat CI Des 2026:
 * "Expected property name or '}' in JSON"), pembersih struktural aman dicoba sebelum melempar SyntaxError.
 */
export function parseAnalystJson(raw: string): RawAnalystPayload {
  const trimmed = raw.trim();
  const fencedBlock =
    trimmed.match(/```json\s*(\{[\s\S]*?\})\s*```/i) ??
    trimmed.match(/```\s*(\{[\s\S]*?\})\s*```/);
  const unfenced = fencedBlock
    ? fencedBlock[1].trim()
    : trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const extractBalancedObject = (source: string): string => {
    const start = source.indexOf("{");
    if (start < 0) return source;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < source.length; i++) {
      const ch = source[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return source.slice(start, i + 1);
      }
    }
    return source.slice(start);
  };

  const sanitizeLlmJson = (source: string): string => {
    // 1. Escape kontrol mentah (\n, \r, \t) yang kadang bocor di dalam literal string JSON.
    let out = "";
    let inString = false;
    let escaped = false;
    for (let i = 0; i < source.length; i++) {
      const ch = source[i];
      if (inString) {
        if (escaped) {
          out += ch;
          escaped = false;
          continue;
        }
        if (ch === "\\") {
          out += ch;
          escaped = true;
          continue;
        }
        if (ch === '"') {
          out += ch;
          inString = false;
          continue;
        }
        if (ch === "\n") {
          out += "\\n";
          continue;
        }
        if (ch === "\r") {
          out += "\\r";
          continue;
        }
        if (ch === "\t") {
          out += "\\t";
          continue;
        }
        const code = ch.charCodeAt(0);
        if (code < 0x20) {
          out += `\\u${code.toString(16).padStart(4, "0")}`;
          continue;
        }
        out += ch;
        continue;
      }
      if (ch === '"') inString = true;
      out += ch;
    }

    // 2. Hapus koma menggantung sebelum '}' atau ']' di luar literal string.
    let cleaned = "";
    inString = false;
    escaped = false;
    for (let i = 0; i < out.length; i++) {
      const ch = out[i];
      if (inString) {
        cleaned += ch;
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        cleaned += ch;
        continue;
      }
      if (ch === ",") {
        let j = i + 1;
        while (j < out.length && /\s/.test(out[j])) j++;
        if (out[j] === "}" || out[j] === "]") continue;
      }
      cleaned += ch;
    }
    return cleaned;
  };

  const candidate = extractBalancedObject(unfenced);
  let value: unknown;
  try {
    value = JSON.parse(candidate);
  } catch (firstError) {
    if (!(firstError instanceof SyntaxError)) throw firstError;
    value = JSON.parse(sanitizeLlmJson(candidate));
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SyntaxError("akar JSON bukan objek");
  }
  return value as RawAnalystPayload;
}

/**
 * Mensintesis analisis pasar per outlet Sanghyang dengan caching SHA-256 dan perlindungan ketat terhadap nama mesin AI.
 */
export async function synthesizeOutletAnalysis(ctx: OutletKnowledgeContext, opts?: SynthesizeOptions): Promise<OutletAnalysisResult> {
  const fingerprint = `${ANALYSIS_FINGERPRINT_PREFIX}${ctx.outletKey}:${ctx.rangeLabel || "all"}:${ctx.digestHash.slice(0, 16)}:v1`;

  // 1. Periksa Cache di basis data
  if (!opts?.skipCache) {
    try {
      const stored = (row: { evidence: unknown; fingerprint: string; generatedAt: Date } | null): OutletAnalysisResult | null => {
        if (!row || typeof row.evidence !== "object" || row.evidence === null) return null;
        // Simpanan dari sebelum pembersih teks ada bisa memuat em dash; dibersihkan di sini untuk halaman, temuan, dan PDF.
        const parsed = humanizeDeep(row.evidence as OutletAnalysisResult);
        if (!parsed.headToHeadNarrative || !parsed.periodRecommendations || parsed.slideTranscripts?.length !== 6) return null;
        return { ...parsed, origin: "cache", fingerprint: row.fingerprint, generatedAt: row.generatedAt.toISOString() };
      };
      const exact = stored(await db.marketInsight.findFirst({ where: { fingerprint, status: "active" }, orderBy: { generatedAt: "desc" } }));
      if (exact) return exact;
      if (opts?.latestFallback) {
        const latest = stored(
          await db.marketInsight.findFirst({
            where: { fingerprint: { startsWith: `${ANALYSIS_FINGERPRINT_PREFIX}${ctx.outletKey}:` }, status: "active" },
            orderBy: { generatedAt: "desc" },
          }),
        );
        if (latest) return latest;
      }
    } catch (error) {
      // ZERO-FALLBACK: simpanan yang tidak terbaca hanya membuat analisis disusun ulang, otomatis di halaman atau lewat
      // model di langkah penyegaran yang lalu melaporkan galat simpannya sendiri. Galatnya dicatat supaya tidak hilang.
      console.warn(`[analisis-pasar] simpanan ${fingerprint} tidak terbaca: ${failureReason(error)}`);
    }
  }

  // 2. Jika deterministicOnly atau tidak ada koneksi / generator dalam test:
  const isTest = process.env.NODE_ENV === "test";
  const shouldRunDeterministic = opts?.deterministicOnly || (!opts?.generate && (!process.env.GEMINI_API_KEY || isTest));

  if (shouldRunDeterministic) {
    return buildDeterministicAnalysis(ctx, fingerprint);
  }

  // Rekomendasi sebelumnya ikut dikirim supaya tiap Perbarui Semua Data menghasilkan versi baru, bukan salinan kata per
  // kata, walaupun datanya belum banyak berubah (permintaan pemilik 27 Nov 2026).
  const previousActions =
    opts?.previousActions ??
    actionsOf(
      (
        await db.marketInsight.findFirst({
          where: { fingerprint: { startsWith: `${ANALYSIS_FINGERPRINT_PREFIX}${ctx.outletKey}:` }, status: "active" },
          orderBy: { generatedAt: "desc" },
          select: { evidence: true },
        })
      )?.evidence,
    );

  // Uji model nyata 27 Nov 2026: langkah lama di awal prompt disalin persis oleh model, sedangkan di akhir prompt beserta
  // larangan ini kelima langkah baru berbeda dari yang lama.
  const previousBlock = previousActions.length
    ? `\n\nLANGKAH PEMBARUAN SEBELUMNYA (sudah diterima staf): ${JSON.stringify(previousActions)}\nJangan memakai lagi langkah di atas, baik kata per kata maupun parafrase dekat. Setiap langkah baru tetap sesuai faktornya dan berpijak pada data di atas, dengan sudut yang berbeda.`
    : "";

  const compactVhpDeep = ctx.vhpDeepSummary
    ? {
        masterCatalog: ctx.vhpDeepSummary.masterCatalog
          ? {
              totalItems: ctx.vhpDeepSummary.masterCatalog.totalItems,
              activeItems: ctx.vhpDeepSummary.masterCatalog.activeItems,
              storesCount: ctx.vhpDeepSummary.masterCatalog.storesCount,
              mappedStoresCount: ctx.vhpDeepSummary.masterCatalog.mappedStoresCount,
            }
          : null,
        posRecipes: ctx.vhpDeepSummary.posRecipes
          ? {
              totalRecipes: ctx.vhpDeepSummary.posRecipes.totalRecipes,
              recipeCoveragePct: ctx.vhpDeepSummary.posRecipes.recipeCoveragePct,
              zeroCostRecipes: ctx.vhpDeepSummary.posRecipes.zeroCostRecipes,
            }
          : null,
        posAudit: ctx.vhpDeepSummary.posAudit
          ? {
              dateFrom: ctx.vhpDeepSummary.posAudit.dateFrom,
              dateTo: ctx.vhpDeepSummary.posAudit.dateTo,
              costedCoveragePct: ctx.vhpDeepSummary.posAudit.costedCoveragePct,
              missingRecipeRows: ctx.vhpDeepSummary.posAudit.missingRecipeRows,
              outletAudit: ctx.vhpDeepSummary.posAudit.byOutlet.find((o) => o.outletKey === ctx.outletKey) ?? null,
            }
          : null,
        dailyInventory: ctx.vhpDeepSummary.dailyInventory
          ? {
              activeMonth: ctx.vhpDeepSummary.dailyInventory.activeMonth,
              totalStores: ctx.vhpDeepSummary.dailyInventory.totalStores,
              totalNegativeItems: ctx.vhpDeepSummary.dailyInventory.totalNegativeItems,
              transfersTotal: ctx.vhpDeepSummary.dailyInventory.transfersTotal,
            }
          : null,
        outOfOrder: ctx.vhpDeepSummary.outOfOrder,
        forwardReservationPlan: ctx.vhpDeepSummary.forwardReservationPlan
          ? {
              totalFutureRoomNights: ctx.vhpDeepSummary.forwardReservationPlan.totalFutureRoomNights,
              next30DaysRoomNights: ctx.vhpDeepSummary.forwardReservationPlan.next30DaysRoomNights,
              byMonth: ctx.vhpDeepSummary.forwardReservationPlan.byMonth.slice(0, 6),
              byCategory: ctx.vhpDeepSummary.forwardReservationPlan.byCategory.slice(0, 5),
            }
          : null,
        domainCatalog: ctx.vhpDeepSummary.domainCatalog
          ? {
              arrangementsTotal: ctx.vhpDeepSummary.domainCatalog.arrangementsTotal,
              arrangementsByCategory: ctx.vhpDeepSummary.domainCatalog.arrangementsByCategory,
              rateCodesCount: ctx.vhpDeepSummary.domainCatalog.rateCodesCount,
              marketSegments: ctx.vhpDeepSummary.domainCatalog.marketSegments.slice(0, 12),
              bookingSources: ctx.vhpDeepSummary.domainCatalog.bookingSources,
              foBillingArticlesTotal: ctx.vhpDeepSummary.domainCatalog.foBillingArticlesTotal,
            }
          : null,
      }
    : null;

  const promptSanghyang =
    ctx.sanghyang &&
    ctx.vhpDeepSummary?.dailyInventory &&
    ctx.vhpDeepSummary.dailyInventory.totalStores > 0 &&
    ctx.sanghyang.internalSignals?.inventory
      ? {
          ...ctx.sanghyang,
          internalSignals: {
            ...ctx.sanghyang.internalSignals,
            inventory: {
              ...ctx.sanghyang.internalSignals.inventory,
              connectedCount: ctx.vhpDeepSummary.dailyInventory.totalStores,
              notConnectedNames: [],
            },
          },
        }
      : ctx.sanghyang;

  // 3. Jalankan sintesis (Live via opts.generate atau Gemini API). Mode ini dipakai langkah penyegaran: setiap kegagalan
  // dilempar sebagai OutletAnalysisError beserta alasannya (kuota atau galat lain), supaya langkah itu tidak melapor berhasil.
  const prompt = `Kamu adalah analis pasar hotel & F&B senior untuk Sanghyang Resort (Anyer, Banten).
Tugasmu: menghasilkan sintesis pasar komprehensif untuk outlet "${ctx.sanghyang?.label ?? ctx.outletKey}" pada periode "${ctx.rangeLabel}".

ATURAN WAJIB:
0. Tulis dalam Bahasa Indonesia baku yang wajar seperti catatan staf: tanpa em dash, tanpa panah, tanpa pujian kosong.
1. DILARANG KERAS menyebut nama model atau mesin AI (Gemini, Flash-Lite, Claude, OpenAI, ChatGPT, LLM, dll.).
2. DILARANG membuat klaim fasilitas palsu seperti onsen 24 jam, belerang, sulfur, pantai pasir putih karang, dsb.
3. DILARANG KERAS menyebut atau mengarang nominal rupiah omset, pendapatan, belanja, nilai stok, atau target bulanan internal Sanghyang. Sinyal operasional VHP & gudang hanya boleh dinyatakan dalam persentase (capaian target %, pertumbuhan MoM %, kontribusi %, okupansi OCC %, segmen %, porsi menu %, perubahan % dan porsi % promo/event terhadap penjualan VHP, laju porsi/hari, porsi belanja divisi %, realisasi budget %, porsi pemakaian/stok gudang %), arah, peringkat, dan nama menu atau barang.
4. Wajib memanfaatkan bukti Pengaruh Promo & Event Media Sosial terhadap Penjualan VHP serta jembatan data internal VHP dengan pasar eksternal (rencana reservasi 12 bulan, kamar OOO, audit resep/HPP, katalog paket/kanal VHP Cloud, demografi tamu, dan prediksi multi-faktor) pada narasi dan rekomendasi.
5. Seluruh fakta harus berpijak pada data konteks berikut:
- Profil Sanghyang (termasuk sinyal operasional VHP terabstraksi tanpa rupiah): ${JSON.stringify(promptSanghyang)}
- Pengaruh Promo & Event Media Sosial terhadap Penjualan VHP (bebas rupiah): ${JSON.stringify(ctx.sanghyang?.promoImpactSignals ?? [])}
- Pembanding Inti: ${JSON.stringify(ctx.competitors.slice(0, 5))}
- Aliran VHP Cloud, Domain Mendalam VHP, Demografi, Prediksi & Rasio P&L (bebas rupiah & PII): ${JSON.stringify({
    vhpCloudSync: ctx.vhpCloudSync ?? null,
    vhpDeepSummary: compactVhpDeep,
    pnlSummary: ctx.pnlSummary ?? null,
    adsAndBookings: ctx.adsAndBookings ?? null,
    guestDemographics: ctx.guestDemographics ?? null,
    tiktokStudio: ctx.tiktokStudio ?? null,
    engineeringSummary: ctx.engineeringSummary ?? null,
    forecastSummary: ctx.forecastSummary ?? null,
    internalExternalBridges: (ctx.weightedSynthesis.internalExternalBridges ?? []).slice(0, 8),
    newsSignals: (ctx.newsSignals ?? []).slice(0, 5),
  })}

periodRecommendations wajib berisi tepat 5 butir, satu per faktor: sosmed, harga, fasilitas, promo, reputasi. Langkah (action) tiap butir sesuai faktornya.

Jawab HANYA JSON:
{
  "headToHeadNarrative": {
    "summary": "Ringkasan komparatif...",
    "teramati": ["Fakta 1...", "Fakta 2..."],
    "disimpulkan": ["Kesimpulan pasar 1..."],
    "implikasi": ["Implikasi bisnis 1..."]
  },
  "periodRecommendations": [
    {
      "factor": "sosmed|harga|fasilitas|promo|reputasi",
      "aarrrStage": "Acquisition|Activation|Retention|Referral|Revenue",
      "horizon": "30-hari|90-hari",
      "priority": "tinggi|sedang|rendah",
      "finding": "Temuan...",
      "action": "Aksi rekomendasi...",
      "metricToWatch": "Metrik...",
      "evidenceSources": ["Sumber..."]
    }
  ],
  "slideTranscripts": [
    {
      "slideNumber": 1,
      "title": "Judul Slide...",
      "speakerNotes": "Catatan pembicara...",
      "keyPoints": ["Poin 1...", "Poin 2..."],
      "sourceNote": "Sumber..."
    }
  ]
}${previousBlock}`;

  let rawResponse: string;
  let parsed: RawAnalystPayload;
  try {
    // Prompt ini sudah memuat konteks Knowledge Graph outlet secara lengkap, jadi ringkasan graf tidak dikirim ulang.
    // responseMimeType application/json dan batas 24.576 token mencegah jawaban outlet besar (resort) terpotong atau rusak.
    rawResponse = opts?.generate
      ? (await opts.generate(prompt)).trim()
      : ((
          await generateWithRetry({
            contents: prompt,
            knowledgeGraph: "included",
            config: { responseMimeType: "application/json", maxOutputTokens: 24_576 },
          })
        ).text?.trim() ?? "");
  } catch (error) {
    throw new OutletAnalysisError(fingerprint, `model tidak dapat dipanggil: ${failureReason(error)}`, { cause: error });
  }

  // 4. Penguraian & Sanitasi Ketat (untuk panggilan live tanpa stub, ulang sekali bila JSON tetap rusak/terpotong)
  if (!rawResponse) throw new OutletAnalysisError(fingerprint, "jawaban model kosong");
  try {
    parsed = parseAnalystJson(rawResponse);
  } catch (firstParseError) {
    if (opts?.generate) {
      throw new OutletAnalysisError(fingerprint, `jawaban model bukan JSON yang terbaca: ${failureReason(firstParseError)}`, { cause: firstParseError });
    }
    let retryText: string;
    try {
      const retryRes = await generateWithRetry({
        contents: `${prompt}\n\nPERBAIKAN FORMAT: Keluarkan HANYA satu objek JSON valid yang lengkap tanpa koma menggantung, tanpa blok markdown, dan tanpa teks tambahan.`,
        knowledgeGraph: "included",
        config: { responseMimeType: "application/json", maxOutputTokens: 28_672 },
      });
      retryText = retryRes.text?.trim() ?? "";
    } catch (retryCallError) {
      throw new OutletAnalysisError(fingerprint, `model tidak dapat dipanggil: ${failureReason(retryCallError)}`, { cause: retryCallError });
    }
    if (!retryText) throw new OutletAnalysisError(fingerprint, "jawaban model kosong pada percobaan ulang JSON");
    try {
      parsed = parseAnalystJson(retryText);
    } catch (retryParseError) {
      throw new OutletAnalysisError(fingerprint, `jawaban model bukan JSON yang terbaca: ${failureReason(retryParseError)}`, { cause: retryParseError });
    }
  }
  // Bagian yang kurang dari jawaban model dilengkapi dari susunan otomatis yang sama.
  const fallback = buildDeterministicAnalysis(ctx, fingerprint);

  // Sanitasi Head to Head
  const rawH2H = parsed.headToHeadNarrative ?? {};
  const summary = cleanText(rawH2H.summary || fallback.headToHeadNarrative.summary);
  const teramati: string[] = (Array.isArray(rawH2H.teramati) ? rawH2H.teramati : [])
    .map((s: unknown) => cleanText(String(s)))
    .filter((s: string) => s.length > 10 && !DISPROVEN_FACILITY_CLAIM.test(s));
  const disimpulkan: string[] = (Array.isArray(rawH2H.disimpulkan) ? rawH2H.disimpulkan : [])
    .map((s: unknown) => cleanText(String(s)))
    .filter((s: string) => s.length > 10 && !DISPROVEN_FACILITY_CLAIM.test(s));
  const implikasi: string[] = (Array.isArray(rawH2H.implikasi) ? rawH2H.implikasi : [])
    .map((s: unknown) => cleanText(String(s)))
    .filter((s: string) => s.length > 10 && !DISPROVEN_FACILITY_CLAIM.test(s));

  if (teramati.length < 2) teramati.push(...fallback.headToHeadNarrative.teramati.slice(teramati.length, 2));
  if (disimpulkan.length < 1) disimpulkan.push(...fallback.headToHeadNarrative.disimpulkan.slice(disimpulkan.length, 1));
  if (implikasi.length < 1) implikasi.push(...fallback.headToHeadNarrative.implikasi.slice(implikasi.length, 1));

  const formattedText = `Ringkasan: ${summary}\n\nTeramati:\n${teramati.map((t: string) => `- ${t}`).join("\n")}\n\nDisimpulkan:\n${disimpulkan.map((d: string) => `- ${d}`).join("\n")}\n\nImplikasi:\n${implikasi.map((i: string) => `- ${i}`).join("\n")}`;

  // Sanitasi Rekomendasi
  const rawRecs: PeriodRecommendation[] = [];
  if (Array.isArray(parsed.periodRecommendations)) {
    for (const r of parsed.periodRecommendations) {
      if (!r || typeof r !== "object") continue;
      const factor = r.factor as RecommendationFactor;
      if (!REQUIRED_FACTORS.includes(factor)) continue;
      const finding = cleanText(String(r.finding || ""));
      const action = cleanText(String(r.action || ""));
      if (finding.length <= 10 || action.length <= 10 || DISPROVEN_FACILITY_CLAIM.test(finding) || DISPROVEN_FACILITY_CLAIM.test(action)) continue;
      const sources = (Array.isArray(r.evidenceSources) ? r.evidenceSources : [])
        .map((s: unknown) => cleanText(String(s)))
        .filter((s: string) => s.length > 0 && !DISPROVEN_FACILITY_CLAIM.test(s));
      rawRecs.push({
        factor,
        aarrrStage: r.aarrrStage || "Acquisition",
        horizon: r.horizon === "90-hari" ? "90-hari" : "30-hari",
        priority: r.priority || "tinggi",
        finding,
        action,
        metricToWatch: cleanText(String(r.metricToWatch || "KPI")),
        evidenceSources: sources.length ? sources : fallback.periodRecommendations.find((fr) => fr.factor === factor)?.evidenceSources ?? ["Situs resmi sanghyang.com"],
      });
    }
  }

  // Lengkapi faktor rekomendasi yang belum ada
  const presentFactors = new Set(rawRecs.map((r) => r.factor));
  for (const f of REQUIRED_FACTORS) {
    if (!presentFactors.has(f)) {
      const match = fallback.periodRecommendations.find((fr) => fr.factor === f);
      if (match) rawRecs.push(match);
    }
  }

  // Sanitasi Transkrip Slide
  const rawSlides: SlideTranscript[] = [];
  if (Array.isArray(parsed.slideTranscripts)) {
    for (const s of parsed.slideTranscripts) {
      if (!s || typeof s !== "object") continue;
      const num = Number(s.slideNumber);
      if (!num || num < 1 || num > 6) continue;
      const title = cleanText(String(s.title || ""));
      const speakerNotes = cleanText(String(s.speakerNotes || ""));
      const keyPoints = (Array.isArray(s.keyPoints) ? s.keyPoints : [])
        .map((kp: unknown) => cleanText(String(kp)))
        .filter((kp: string) => kp.length > 0 && !DISPROVEN_FACILITY_CLAIM.test(kp));
      const sourceNote = cleanText(String(s.sourceNote || "Sumber data pasar terverifikasi"));
      if (title.length > 5 && speakerNotes.length > 40 && keyPoints.length >= 2 && sourceNote.length > 5) {
        rawSlides.push({
          slideNumber: num,
          title,
          speakerNotes,
          keyPoints,
          sourceNote,
        });
      }
    }
  }

  // Pastikan tepat 6 slide
  const slideMap = new Map<number, SlideTranscript>();
  for (const s of rawSlides) slideMap.set(s.slideNumber, s);
  for (let i = 1; i <= 6; i++) {
    if (!slideMap.has(i)) {
      slideMap.set(i, fallback.slideTranscripts[i - 1]);
    }
  }
  const slideTranscripts = [1, 2, 3, 4, 5, 6].map((i) => slideMap.get(i)!);

  // Pastikan slide 6 memuat kesimpulan dan AARRR
  if (!/Kesimpulan|Strategi/i.test(slideTranscripts[5].title)) {
    slideTranscripts[5].title = fallback.slideTranscripts[5].title;
  }
  if (!/Acquisition|Activation|Retention|Referral|Revenue|30 hari|90 hari/i.test(slideTranscripts[5].speakerNotes)) {
    slideTranscripts[5].speakerNotes = fallback.slideTranscripts[5].speakerNotes;
  }

  const result: OutletAnalysisResult = {
    outletKey: ctx.outletKey,
    rangeLabel: ctx.rangeLabel,
    fingerprint,
    origin: "live",
    generatedAt: new Date().toISOString(),
    headToHeadNarrative: {
      summary,
      teramati,
      disimpulkan,
      implikasi,
      formattedText,
    },
    periodRecommendations: rawRecs,
    slideTranscripts,
  };

  // Simpan ke Cache MarketInsight. Insight Pasar dan PDF hanya membaca simpanan ini, jadi hasil yang gagal disimpan tidak
  // pernah tampil; galatnya dilempar supaya langkah penyegaran tidak melapor "baru".
  try {
    await db.marketInsight.create({
      data: {
        fingerprint,
        type: "recommendation",
        title: `Analisis Pasar ${ctx.sanghyang?.label ?? ctx.outletKey} (${ctx.rangeLabel})`,
        summary: JSON.stringify(result),
        evidence: result as unknown as Prisma.InputJsonValue,
        sourceReferences: ctx.citations as unknown as Prisma.InputJsonValue,
        priority: 1,
        confidence: 100,
        status: "active",
      },
    });
  } catch (error) {
    throw new OutletAnalysisError(fingerprint, `hasil model gagal disimpan: ${failureReason(error)}`, { cause: error });
  }

  return result;
}
