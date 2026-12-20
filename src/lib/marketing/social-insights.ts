/**
 * Mesin analitik deterministik untuk tab Marketing > Media Sosial:
 * - Klasifikasi komentar, deteksi pertanyaan, status balasan admin, dan ringkasan "kenapa postingan ini ramai komentar"
 * - Analisa "Yang Disukai di Akun Ini" (tipe konten terbaik, topik paling ramai, jam tayang aktif WIB, pemicu komentar)
 * - Agregasi demografi penonton (Pengikut, Yang Dijangkau, Yang Berinteraksi)
 * - Parser file ekspor TikTok Studio (.csv / .xlsx) untuk demografi, kunjungan profil, dan lama tonton TikTok
 *
 * Seluruh angka berpijak pada data observasi nyata (Zero Mock Data, tanpa nama mesin AI).
 */
import type {
  InstagramAccountDemographics,
  InstagramAudienceDemographicRaw,
  InstagramDemographicAudience,
} from "@/lib/marketing/meta-instagram";
import type { Ga4SocialJourney } from "@/lib/marketing/ga4";
import type { OutletChoice, OutletKey, SnSocialPost } from "@/lib/marketing/market-intelligence-types";
import { parseCsvText } from "@/lib/marketing/tiktok-ads";

export type SocialPlatformFilter = "all" | "instagram" | "tiktok";

export const OFFICIAL_SANGHYANG_HANDLES: ReadonlySet<string> = new Set([
  "sanghyangresort",
  "sunsetgrillsanghyang",
  "sunset_grillsanghyang",
  "dragonbeachclub",
  "dbistro.anyer",
  "dspasanghyang",
  "sanghyangsparesort",
  "sunsetgrill.sanghyang",
]);

export type CommentReasonKey =
  | "tanya_harga"
  | "tanya_lokasi"
  | "tanya_reservasi"
  | "tanya_fasilitas"
  | "pujian_minat"
  | "tag_ajakan"
  | "keluhan_masukan"
  | "komentar_umum";

export const COMMENT_REASON_LABELS: Record<CommentReasonKey, string> = {
  tanya_harga: "Tanya harga / paket",
  tanya_lokasi: "Tanya lokasi / rute",
  tanya_reservasi: "Tanya cara pesan / jadwal",
  tanya_fasilitas: "Tanya fasilitas / aturan",
  pujian_minat: "Pujian & tertarik berkunjung",
  tag_ajakan: "Tag teman / ajak bareng",
  keluhan_masukan: "Keluhan / masukan",
  komentar_umum: "Komentar umum",
};

export interface NormalizedCommentReply {
  id: string;
  text: string;
  timestamp: string | null;
  username: string | null;
  likeCount: number;
  isAdmin: boolean;
}

export interface NormalizedSocialComment {
  id: string;
  source: "meta" | "extension";
  text: string;
  timestamp: string | null;
  username: string | null;
  likeCount: number;
  replies: NormalizedCommentReply[];
  /** true = balasan dari akun resmi ditemukan, false = belum ada balasan admin (sumber Meta), null = sumber ekstensi tanpa thread balasan. */
  repliedByAdmin: boolean | null;
  isQuestion: boolean;
  needsAdminReply: boolean;
  reasonKey: CommentReasonKey;
  reasonLabel: string;
}

export interface CommentDriverStat {
  key: CommentReasonKey;
  label: string;
  count: number;
  pct: number;
}

export interface PostCommentAnalysis {
  totalComments: number;
  questionCount: number;
  repliedByAdminCount: number;
  unrepliedQuestionCount: number;
  /** True bila sumber komentar mendukung deteksi balasan admin secara pasti (Meta Graph API). */
  replyStatusVerified: boolean;
  drivers: CommentDriverStat[];
  whyManyComments: string[];
  comments: NormalizedSocialComment[];
}

export interface RawSocialCommentInput {
  id: string;
  source: "meta" | "extension";
  text: string;
  timestamp: string | null;
  username: string | null;
  likeCount?: number;
  replies?: Array<{
    id: string;
    text: string;
    timestamp: string | null;
    username: string | null;
    likeCount?: number;
  }>;
}

const QUESTION_WORD_RE =
  /\?|(?:\b(?:berapa|brp|brapa|hrg|harga|tarif|biaya|htm|tiket|dimana|dmn|di\s*mana|lokasi(?:nya)?|alamat(?:nya)?|spil|spill|kapan|jam\s*buka|buka\s*jam|sampai\s*jam|sampe\s*jam|bisa\s*kah|bisakah|bisa\s+(?:ga|gak|nggak|engga|enggak|kah|min|kak|bang)|apakah|boleh(?:\s*kah|\s+(?:ga|gak|nggak|min|kak))?|gimana|gmna|gmn|bagaimana|caranya|cara\s+(?:pesan|booking|reservasi|daftar|beli|ke\s*sana)|ada\s+(?:kamar|menu|paket|promo|kolam|parkir|tempat|ga|gak|nggak)|masih\s+(?:ada|berlaku|buka)|jauh\s+(?:ga|gak|nggak|engga|kah)|ready|open\s+jam|kontak(?:nya)?|nomor\s*wa|wa\s*nya|dm\s*dong|info(?:nya)?|kisaran|rate(?:nya)?|mulai\s*dari|minimal\s*order|min\s*order|buat\s+\d+\s+orang|kalo\s+ajak|kalau\s+ajak|cuma\s+nonton|ikan\s+apa|ikan\s+pa|menu\s+apa|fasilitas(?:nya)?\s+apa|dibalikin\s+apa)\b)/i;

const PRICE_RE =
  /\b(?:harga(?:nya)?|hrg|berapa|brp|brapa|tarif(?:nya)?|biaya(?:nya)?|htm(?:nya)?|tiket(?:nya)?|paket(?:nya)?|promo(?:nya)?|diskon(?:nya)?|bayar|budget|kisaran|rate(?:nya)?|idr|rp\s*\d|\d+\s*(?:k|rb|ribu|jt|juta)|per\s*orang|buat\s+\d+\s+orang|min(?:imal)?\s*order|deposit(?:nya)?|deposti(?:nya)?|dp)\b/i;

const EXPLICIT_LOCATION_RE =
  /\b(?:dimana|dmn|di\s*mana|lokasi(?:nya)?|alamat(?:nya)?|rute(?:nya)?|arah(?:nya)?|patokan(?:nya)?|spot(?:nya)?|pantai\s*mana|anyer\s*mana|jauh|jarak(?:nya)?|\d*\s*km\b|brp\s*km|berapa\s*km|maps|gmaps|spil\s*lokasi(?:nya)?|spill\s*lokasi(?:nya)?|sebelah\s*mana|daerah\s*mana)\b/i;

const EXPLICIT_SCHEDULE_RE =
  /\b(?:jam\s*buka|buka\s*jam|tutup\s*jam|sampai\s*jam|sampe\s*jam|jam\s*berapa|jam\s*brp)\b/i;

const BOOKING_RE =
  /\b(?:reservasi(?:nya)?|booking(?:nya)?|book|pesan|cara\s*pesan|cara\s*booking|jam\s*buka|buka\s*jam|tutup\s*jam|sampai\s*jam|sampe\s*jam|kapan|jadwal(?:nya)?|tanggal|weekend|weekday|sabtu|minggu|kontak(?:nya)?|wa\b|whatsapp|nomor|dm|admin|min\b|open|masih\s*berlaku|sampai\s*kapan|sampe\s*kapan)\b/i;

const FACILITY_RE =
  /\b(?:fasilitas(?:nya)?|aturan(?:nya)?|boleh|bisa\s*kah|bisakah|anak|bayi|keluarga|rombongan|parkir(?:nya)?|kolam(?:nya)?|air\s*panas|hot\s*spring|mancing|ikan(?:nya)?|umpan(?:nya)?|alat(?:nya)?|menu(?:nya)?|makanan(?:nya)?|minuman(?:nya)?|halal|kamar(?:nya)?|villa|vila|karaoke|dj|live\s*music|spa|pijat|nonton|bawa\s*makanan|extra\s*bed|sarapan|breakfast)\b/i;

const COMPLAINT_RE =
  /\b(?:kecewa|mahal|kotor|lama|lambat|bau|rusak|panas|kurang|jelek|parah|mengecewakan|pelayanan\s*buruk|tidak\s*ramah|ga\s*dibales|nggak\s*dibalas|slow\s*res|slow\s*respon|zonk)\b/i;

const PRAISE_RE =
  /\b(?:keren|bagus|indah|mantap|mantul|cakep|cantik|asik|asyik|seru|enak|lezat|nyaman|recommended|rekomen|menarik|penasaran|wishlist|pengen|mau\s+dong|gas+|gass+|yuk+|ayok|ayuk|suka|love|wow|amazing|best|top|kece|adem|syahdu|aesthetic|estetik|view\s*nya)\b|[😍❤️🔥👏🙌💯👍✨🌊🌅]/u;

export function normalizeSocialHandleLower(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/^@+/, "").toLowerCase();
  return clean || null;
}

export function isOfficialAdminHandle(
  username: string | null | undefined,
  extraHandles?: Iterable<string>,
): boolean {
  const clean = normalizeSocialHandleLower(username);
  if (!clean) return false;
  if (OFFICIAL_SANGHYANG_HANDLES.has(clean)) return true;
  if (extraHandles) {
    for (const h of extraHandles) {
      if (normalizeSocialHandleLower(h) === clean) return true;
    }
  }
  return false;
}

/** Mendeteksi apakah teks komentar berisi pertanyaan atau permintaan info dari audiens. */
export function isQuestionComment(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 2) return false;
  return QUESTION_WORD_RE.test(clean);
}

/** Mengelompokkan satu komentar ke alasan utama orang berkomentar. */
export function classifyCommentReason(text: string): CommentReasonKey {
  const clean = text.trim();
  if (!clean) return "komentar_umum";
  if (COMPLAINT_RE.test(clean)) return "keluhan_masukan";

  const hasMentionOnly = /^(?:@[a-z0-9._]+\s*)+$/i.test(clean);
  const mentionsCount = (clean.match(/@[a-z0-9._]+/gi) ?? []).length;

  const isQ = isQuestionComment(clean);
  // Cek lokasi/jarak ("Brp km dari...") dan jam buka ("jam buka sampai jam berapa") sebelum kata generik "berapa/brp" di PRICE_RE.
  if (EXPLICIT_LOCATION_RE.test(clean) && !/\b(?:harga|hrg|tarif|biaya|htm|tiket|deposit|deposti|paket|promo|diskon)\b/i.test(clean)) {
    return "tanya_lokasi";
  }
  if (EXPLICIT_SCHEDULE_RE.test(clean) && !/\b(?:harga|hrg|tarif|biaya|htm|tiket|deposit|deposti|paket|promo|diskon)\b/i.test(clean)) {
    return "tanya_reservasi";
  }
  if (PRICE_RE.test(clean)) return "tanya_harga";
  if (EXPLICIT_LOCATION_RE.test(clean)) return "tanya_lokasi";
  if (BOOKING_RE.test(clean) && (isQ || /\b(?:reservasi|booking|pesan|kontak|wa|whatsapp|jam\s*buka|kapan)\b/i.test(clean))) {
    return "tanya_reservasi";
  }
  if (isQ && FACILITY_RE.test(clean)) return "tanya_fasilitas";
  if (isQ) return "tanya_fasilitas";
  if (hasMentionOnly || (mentionsCount >= 1 && /\b(?:yuk|gas|kesini|ke\s*sini|ajak|bareng|kuy|cuss|cus|sini|liat|lihat)\b/i.test(clean))) {
    return "tag_ajakan";
  }
  if (PRAISE_RE.test(clean)) return "pujian_minat";
  if (mentionsCount >= 1 && clean.length <= 60) return "tag_ajakan";
  return "komentar_umum";
}

/**
 * Menganalisis daftar komentar asli satu postingan:
 * menandai pertanyaan, memeriksa apakah sudah dibalas admin resmi, dan menyusun alasan konkret kenapa ramai komentar.
 */
export function analyzePostComments(
  rawComments: readonly RawSocialCommentInput[],
  options: {
    officialHandles?: Iterable<string>;
    accountAvgComments?: number | null;
    totalReportedComments?: number | null;
  } = {},
): PostCommentAnalysis {
  const extraHandles = options.officialHandles ? [...options.officialHandles] : [];
  const normalized: NormalizedSocialComment[] = [];

  for (const item of rawComments) {
    const text = item.text.trim();
    if (!text) continue;
    // Jangan hitung komentar yang dikirim sendiri oleh akun resmi sebagai pertanyaan audiens.
    const authorIsAdmin = isOfficialAdminHandle(item.username, extraHandles);
    const replies: NormalizedCommentReply[] = (item.replies ?? [])
      .filter((r) => r.text.trim().length > 0)
      .map((r) => ({
        id: r.id,
        text: r.text.trim(),
        timestamp: r.timestamp ?? null,
        username: r.username?.trim() || null,
        likeCount: typeof r.likeCount === "number" && Number.isFinite(r.likeCount) ? r.likeCount : 0,
        isAdmin: isOfficialAdminHandle(r.username, extraHandles),
      }));

    const isQuestion = !authorIsAdmin && isQuestionComment(text);
    const reasonKey: CommentReasonKey = authorIsAdmin ? "komentar_umum" : classifyCommentReason(text);
    const repliedByAdmin: boolean | null =
      item.source === "meta"
        ? authorIsAdmin
          ? true
          : replies.some((r) => r.isAdmin)
        : null;
    const needsAdminReply = isQuestion && repliedByAdmin === false;

    normalized.push({
      id: item.id,
      source: item.source,
      text,
      timestamp: item.timestamp ?? null,
      username: item.username?.trim() || null,
      likeCount: typeof item.likeCount === "number" && Number.isFinite(item.likeCount) ? item.likeCount : 0,
      replies,
      repliedByAdmin,
      isQuestion,
      needsAdminReply,
      reasonKey,
      reasonLabel: COMMENT_REASON_LABELS[reasonKey],
    });
  }

  // Urutkan: pertanyaan belum dibalas admin di atas, lalu terbaru dulu.
  normalized.sort((a, b) => {
    if (a.needsAdminReply !== b.needsAdminReply) return a.needsAdminReply ? -1 : 1;
    if (a.isQuestion !== b.isQuestion) return a.isQuestion ? -1 : 1;
    return (b.timestamp ?? "").localeCompare(a.timestamp ?? "");
  });

  const audienceComments = normalized.filter((c) => !isOfficialAdminHandle(c.username, extraHandles));
  const totalAud = audienceComments.length;
  const questionCount = audienceComments.filter((c) => c.isQuestion).length;
  const repliedByAdminCount = audienceComments.filter((c) => c.repliedByAdmin === true).length;
  const unrepliedQuestionCount = audienceComments.filter((c) => c.needsAdminReply).length;
  const replyStatusVerified = normalized.some((c) => c.source === "meta");

  const counts = new Map<CommentReasonKey, number>();
  for (const c of audienceComments) {
    counts.set(c.reasonKey, (counts.get(c.reasonKey) ?? 0) + 1);
  }
  const drivers: CommentDriverStat[] = [...counts.entries()]
    .map(([key, count]) => ({
      key,
      label: COMMENT_REASON_LABELS[key],
      count,
      pct: totalAud > 0 ? Math.round((count / totalAud) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "id"));

  const whyManyComments: string[] = [];
  const effectiveCount = options.totalReportedComments ?? totalAud;
  if (
    typeof options.accountAvgComments === "number" &&
    options.accountAvgComments > 0 &&
    effectiveCount > options.accountAvgComments * 1.4 &&
    effectiveCount >= 3
  ) {
    const ratio = (effectiveCount / options.accountAvgComments).toLocaleString("id-ID", { maximumFractionDigits: 1 });
    whyManyComments.push(
      `Postingan ini menerima ${effectiveCount.toLocaleString("id-ID")} komentar (${ratio}x lebih ramai dari rata-rata akun ${options.accountAvgComments.toLocaleString("id-ID", { maximumFractionDigits: 1 })} komentar/postingan).`,
    );
  }

  if (totalAud === 0) {
    if ((options.totalReportedComments ?? 0) > 0) {
      whyManyComments.push(
        "Jumlah komentar tercatat di angka postingan, tetapi teks komentarnya belum terbaca dari sambungan Meta atau sinkronisasi ekstensi.",
      );
    } else {
      whyManyComments.push("Belum ada komentar audiens yang tercatat pada postingan ini.");
    }
  } else {
    if (questionCount > 0) {
      const qPct = Math.round((questionCount / totalAud) * 100);
      const topInquiry = drivers
        .filter((d) => d.key.startsWith("tanya_"))
        .slice(0, 2)
        .map((d) => `${d.label.toLowerCase()} (${d.count})`)
        .join(" dan ");
      whyManyComments.push(
        `${questionCount} dari ${totalAud} komentar (${qPct}%) berupa pertanyaan calon tamu${topInquiry ? `, terbanyak ${topInquiry}` : ""}.`,
      );
    }
    const nonInquiryTop = drivers.find((d) => d.key === "pujian_minat" || d.key === "tag_ajakan" || d.key === "keluhan_masukan");
    if (nonInquiryTop && nonInquiryTop.count > 0) {
      whyManyComments.push(
        `${nonInquiryTop.label} menyumbang ${nonInquiryTop.count} komentar (${nonInquiryTop.pct}%).`,
      );
    }
    if (replyStatusVerified) {
      if (unrepliedQuestionCount > 0) {
        whyManyComments.push(
          `${unrepliedQuestionCount} pertanyaan belum dibalas oleh akun admin, balas segera agar calon tamu tidak pindah ke tempat lain.`,
        );
      } else if (questionCount > 0) {
        whyManyComments.push(`Semua ${questionCount} pertanyaan audiens sudah ditanggapi akun admin.`);
      }
    } else if (questionCount > 0) {
      whyManyComments.push(
        "Komentar ini berasal dari sinkronisasi ekstensi (balasan admin tidak ikut terbaca), silakan cek status balasannya langsung di aplikasi.",
      );
    }
  }

  return {
    totalComments: normalized.length,
    questionCount,
    repliedByAdminCount,
    unrepliedQuestionCount,
    replyStatusVerified,
    drivers,
    whyManyComments,
    comments: normalized,
  };
}

// ---------------------------------------------------------------------------
// Analisa "Yang Disukai di Akun Ini" (Konten, Topik, Jam Tayang, Pemicu Komentar)
// ---------------------------------------------------------------------------

export interface PreferenceRankRow {
  label: string;
  postsCount: number;
  avgInteractions: number;
  avgComments: number;
  avgViews: number | null;
  detail: string;
}

export interface AccountPreferencesSummary {
  basedOnPostsCount: number;
  scopeLabel: string;
  bestFormat: PreferenceRankRow | null;
  formatRanking: PreferenceRankRow[];
  topTopics: PreferenceRankRow[];
  bestTimeSlot: {
    slotLabel: string;
    bestDayLabel: string | null;
    postsWithTimeCount: number;
    avgInteractions: number;
    detail: string;
  } | null;
  topCommentTriggers: Array<{
    label: string;
    count: number;
    pct: number | null;
    detail: string;
  }>;
}

const POST_TOPICS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  {
    label: "Aktivitas Pantai & Memancing",
    pattern: /\b(?:mancing|memancing|fishing|snorkeling|banana\s*boat|jetski|bermain|pantai|ombak|pasir|outbound|gathering)\b/i,
  },
  {
    label: "Kuliner & Seafood",
    pattern: /\b(?:seafood|grill|bakar|ikan|udang|cumi|lobster|kepiting|menu|makan|dinner|lunch|sarapan|breakfast|buffet|kopi|mocktail|cocktail|kuliner|hidangan|chef|bistro)\b/i,
  },
  {
    label: "Promo & Harga Spesial",
    pattern: /\b(?:promo|diskon|disc|hemat|spesial|special|gratis|free|bundling|paket|voucher|cashback|potongan|early\s*bird|flash\s*sale|penawaran)\b/i,
  },
  {
    label: "Kamar & Staycation",
    pattern: /\b(?:kamar|room|suite|villa|vila|staycation|menginap|inap|check.?in|resort|kolam\s*renang|pool|balkon|liburan\s*keluarga)\b/i,
  },
  {
    label: "Acara, DJ & Live Music",
    pattern: /\b(?:dj|live\s*music|musik|party|pesta|karaoke|event|acara|tahun\s*baru|new\s*year|natal|nataru|malam\s*minggu|weekend\s*vibes|hiburan)\b/i,
  },
  {
    label: "Spa & Air Panas Aquamedic",
    pattern: /\b(?:spa|hot\s*spring|air\s*panas|aquamedic|pijat|massage|relaksasi|treatment|wellness|aromaterapi|refleksi)\b/i,
  },
  {
    label: "Pemandangan & Sunset",
    pattern: /\b(?:sunset|senja|matahari\s*terbenam|sore|pemandangan|view|laut|ocean|sea\s*view|syahdu|tenang|santai)\b/i,
  },
];

const POST_TYPE_DISPLAY: Record<SnSocialPost["postType"], string> = {
  reels: "Reels (Video Pendek IG)",
  feed: "Foto Feed",
  carousel: "Carousel (Slide Foto)",
  tiktok_video: "Video TikTok",
  story: "Story",
};

const WIB_WEEKDAYS = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"] as const;

function postInteractionScore(post: SnSocialPost, extras?: { saved?: number | null; shares?: number | null }): number {
  const likes = post.metrics?.likes ?? 0;
  const comments = post.metrics?.comments ?? 0;
  const shares = extras?.shares ?? post.metrics?.shares ?? 0;
  const saved = extras?.saved ?? 0;
  // Bobot interaksi nyata: komentar, simpan, bagikan mencerminkan niat lebih kuat dibanding sekadar suka.
  return likes + comments * 3 + shares * 3 + saved * 3;
}

export function classifyPostTopics(caption: string): string[] {
  const clean = caption.trim();
  if (!clean) return ["Suasana & Momen Tamu"];
  const matched = POST_TOPICS.filter((t) => t.pattern.test(clean)).map((t) => t.label);
  return matched.length > 0 ? matched.slice(0, 2) : ["Suasana & Momen Tamu"];
}

function wibTimeBucket(isoTimestamp: string): { slot: string; dayName: string } | null {
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return null;
  // Konversi deterministik ke UTC+7 (WIB, tanpa DST)
  const wib = new Date(d.getTime() + 7 * 3600 * 1000);
  const hour = wib.getUTCHours();
  const dayName = WIB_WEEKDAYS[wib.getUTCDay()];
  const slot =
    hour >= 6 && hour < 11
      ? "Pagi (06.00–11.00 WIB)"
      : hour >= 11 && hour < 15
        ? "Siang (11.00–15.00 WIB)"
        : hour >= 15 && hour < 18
          ? "Sore (15.00–18.00 WIB)"
          : hour >= 18 && hour < 22
            ? "Malam (18.00–22.00 WIB)"
            : "Larut (22.00–06.00 WIB)";
  return { slot, dayName };
}

/**
 * Menyusun analisa "Yang Disukai di Akun Ini" murni dari data postingan dan komentar yang diamati.
 */
export function analyzeAccountPreferences(params: {
  posts: readonly SnSocialPost[];
  scopeLabel: string;
  observedComments?: readonly RawSocialCommentInput[];
  postExtrasByUrl?: ReadonlyMap<string, { saved?: number | null; shares?: number | null }>;
}): AccountPreferencesSummary {
  const { posts, scopeLabel, observedComments = [], postExtrasByUrl } = params;
  if (posts.length === 0) {
    return {
      basedOnPostsCount: 0,
      scopeLabel,
      bestFormat: null,
      formatRanking: [],
      topTopics: [],
      bestTimeSlot: null,
      topCommentTriggers: [],
    };
  }

  interface BucketStats {
    count: number;
    interSum: number;
    commentSum: number;
    viewsSum: number;
    viewsCount: number;
    likesSum: number;
  }
  const addTo = (map: Map<string, BucketStats>, key: string, p: SnSocialPost) => {
    const ext = postExtrasByUrl?.get(p.postUrl);
    const b = map.get(key) ?? { count: 0, interSum: 0, commentSum: 0, viewsSum: 0, viewsCount: 0, likesSum: 0 };
    b.count += 1;
    b.interSum += postInteractionScore(p, ext);
    b.commentSum += p.metrics?.comments ?? 0;
    b.likesSum += p.metrics?.likes ?? 0;
    if (typeof p.metrics?.views === "number" && p.metrics.views > 0) {
      b.viewsSum += p.metrics.views;
      b.viewsCount += 1;
    }
    map.set(key, b);
  };

  const toRankRows = (map: Map<string, BucketStats>, minPosts = 1): PreferenceRankRow[] =>
    [...map.entries()]
      .filter(([, b]) => b.count >= minPosts)
      .map(([label, b]) => {
        const avgInteractions = Math.round((b.interSum / b.count) * 10) / 10;
        const avgComments = Math.round((b.commentSum / b.count) * 10) / 10;
        const avgViews = b.viewsCount > 0 ? Math.round(b.viewsSum / b.viewsCount) : null;
        const avgLikes = Math.round((b.likesSum / b.count) * 10) / 10;
        const parts = [`${b.count} postingan`, `rata-rata ${avgLikes.toLocaleString("id-ID")} suka`];
        if (avgComments > 0) parts.push(`${avgComments.toLocaleString("id-ID")} komentar`);
        if (avgViews !== null) parts.push(`${avgViews.toLocaleString("id-ID")} tayangan`);
        return {
          label,
          postsCount: b.count,
          avgInteractions,
          avgComments,
          avgViews,
          detail: parts.join(" · "),
        };
      })
      .sort((a, b) => b.avgInteractions - a.avgInteractions || b.postsCount - a.postsCount);

  // 1. Tipe konten
  const formatMap = new Map<string, BucketStats>();
  for (const p of posts) {
    addTo(formatMap, POST_TYPE_DISPLAY[p.postType] ?? p.postType, p);
  }
  const formatRanking = toRankRows(formatMap);
  const bestFormat = formatRanking[0] ?? null;

  // 2. Topik paling ramai
  const topicMap = new Map<string, BucketStats>();
  for (const p of posts) {
    for (const topic of classifyPostTopics(p.caption)) {
      addTo(topicMap, topic, p);
    }
  }
  const topicsAtLeastTwo = toRankRows(topicMap, 2);
  const topTopics = (topicsAtLeastTwo.length > 0 ? topicsAtLeastTwo : toRankRows(topicMap, 1)).slice(0, 3);

  // 3. Jam & hari tayang paling aktif (hanya dari postingan yang punya timestamp publishedAt nyata)
  const slotMap = new Map<string, BucketStats>();
  const dayMap = new Map<string, BucketStats>();
  let postsWithTimeCount = 0;
  for (const p of posts) {
    if (!p.publishedAt) continue;
    const tb = wibTimeBucket(p.publishedAt);
    if (!tb) continue;
    postsWithTimeCount += 1;
    addTo(slotMap, tb.slot, p);
    addTo(dayMap, tb.dayName, p);
  }
  let bestTimeSlot: AccountPreferencesSummary["bestTimeSlot"] = null;
  if (postsWithTimeCount >= 3) {
    const slotRanked = toRankRows(slotMap);
    const dayRanked = toRankRows(dayMap);
    if (slotRanked[0]) {
      bestTimeSlot = {
        slotLabel: slotRanked[0].label,
        bestDayLabel: dayRanked[0]?.label ?? null,
        postsWithTimeCount,
        avgInteractions: slotRanked[0].avgInteractions,
        detail: `${slotRanked[0].detail}${dayRanked[0] ? ` · Hari terbaik: ${dayRanked[0].label}` : ""} (dari ${postsWithTimeCount} postingan berjam tayang)`,
      };
    }
  }

  // 4. Pemicu komentar terbanyak (prioritas teks komentar asli; jika belum ada teks komentar, pakai topik dengan komentar tertinggi)
  const topCommentTriggers: AccountPreferencesSummary["topCommentTriggers"] = [];
  if (observedComments.length > 0) {
    const analysis = analyzePostComments(observedComments);
    const audienceTotal = analysis.drivers.reduce((s, d) => s + d.count, 0);
    for (const d of analysis.drivers.slice(0, 3)) {
      topCommentTriggers.push({
        label: d.label,
        count: d.count,
        pct: d.pct,
        detail: `${d.count.toLocaleString("id-ID")} komentar (${d.pct}% dari ${audienceTotal.toLocaleString("id-ID")} komentar audiens terbaca)`,
      });
    }
  } else {
    const byComments = [...toRankRows(topicMap)]
      .filter((t) => t.avgComments > 0)
      .sort((a, b) => b.avgComments - a.avgComments || b.postsCount - a.postsCount)
      .slice(0, 3);
    for (const row of byComments) {
      topCommentTriggers.push({
        label: `Topik ${row.label}`,
        count: Math.round(row.avgComments * row.postsCount),
        pct: null,
        detail: `Rata-rata ${row.avgComments.toLocaleString("id-ID")} komentar/postingan (${row.postsCount} postingan)`,
      });
    }
  }

  return {
    basedOnPostsCount: posts.length,
    scopeLabel,
    bestFormat,
    formatRanking,
    topTopics,
    bestTimeSlot,
    topCommentTriggers,
  };
}

// ---------------------------------------------------------------------------
// Agregasi Demografi Penonton (Instagram 3 Audiens & TikTok Studio)
// ---------------------------------------------------------------------------

export interface DemographicSlice {
  label: string;
  count: number;
  pct: number;
}

export interface AudienceDemographicView {
  hasData: boolean;
  totalSample: number;
  cities: DemographicSlice[];
  ages: DemographicSlice[];
  genders: {
    femalePct: number | null;
    malePct: number | null;
    otherPct: number | null;
    femaleCount: number;
    maleCount: number;
    otherCount: number;
  };
  problem: string | null;
}

const AGE_BUCKET_ORDER = ["13-17", "18-24", "25-34", "35-44", "45-54", "55-64", "65+"];

function buildDemographicViewFromRaw(rawList: readonly InstagramAudienceDemographicRaw[]): AudienceDemographicView {
  const cityCounts = new Map<string, number>();
  const ageCounts = new Map<string, number>();
  let female = 0;
  let male = 0;
  let other = 0;
  const problems: string[] = [];

  for (const raw of rawList) {
    if (raw.problem) problems.push(raw.problem);
    for (const c of raw.cities) {
      cityCounts.set(c.label, (cityCounts.get(c.label) ?? 0) + c.count);
    }
    for (const ag of raw.ageGender) {
      ageCounts.set(ag.age, (ageCounts.get(ag.age) ?? 0) + ag.count);
      if (ag.gender === "F") female += ag.count;
      else if (ag.gender === "M") male += ag.count;
      else other += ag.count;
    }
  }

  const totalCity = [...cityCounts.values()].reduce((s, n) => s + n, 0);
  const totalAg = female + male + other;
  const totalSample = Math.max(totalAg, totalCity);

  const cities: DemographicSlice[] = [...cityCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"))
    .slice(0, 6)
    .map(([label, count]) => ({
      label,
      count,
      pct: totalCity > 0 ? Math.round((count / totalCity) * 1000) / 10 : 0,
    }));

  const ages: DemographicSlice[] = [...ageCounts.entries()]
    .sort((a, b) => {
      const ia = AGE_BUCKET_ORDER.indexOf(a[0]);
      const ib = AGE_BUCKET_ORDER.indexOf(b[0]);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return a[0].localeCompare(b[0]);
    })
    .map(([label, count]) => ({
      label,
      count,
      pct: totalAg > 0 ? Math.round((count / totalAg) * 1000) / 10 : 0,
    }));

  return {
    hasData: cities.length > 0 || ages.length > 0,
    totalSample,
    cities,
    ages,
    genders: {
      femalePct: totalAg > 0 ? Math.round((female / totalAg) * 1000) / 10 : null,
      malePct: totalAg > 0 ? Math.round((male / totalAg) * 1000) / 10 : null,
      otherPct: totalAg > 0 && other > 0 ? Math.round((other / totalAg) * 1000) / 10 : null,
      femaleCount: female,
      maleCount: male,
      otherCount: other,
    },
    problem: cities.length === 0 && ages.length === 0 && problems.length > 0 ? problems[0] : null,
  };
}

export function aggregateInstagramDemographics(
  accountDemos: readonly InstagramAccountDemographics[],
): Record<InstagramDemographicAudience, AudienceDemographicView> {
  return {
    followers: buildDemographicViewFromRaw(accountDemos.map((d) => d.followers)),
    reached: buildDemographicViewFromRaw(accountDemos.map((d) => d.reached)),
    engaged: buildDemographicViewFromRaw(accountDemos.map((d) => d.engaged)),
  };
}

// ---------------------------------------------------------------------------
// Parser Ekspor TikTok Studio (.csv / .xlsx)
// ---------------------------------------------------------------------------

export interface TikTokStudioExportData {
  kind: "tiktok_studio_export";
  version: 1;
  handle: string;
  outletKey: OutletKey;
  uploadedAt: string;
  fileName: string;
  periodLabel: string | null;
  overview: {
    videoViews: number | null;
    profileViews: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    linkClicks: number | null;
    newFollowers: number | null;
    unfollows: number | null;
    netFollowers: number | null;
    avgWatchTimeSeconds: number | null;
  };
  demographics: AudienceDemographicView;
}

export interface ParsedTikTokStudioResult {
  overview: TikTokStudioExportData["overview"];
  demographics: AudienceDemographicView;
  periodLabel: string | null;
  rowsRead: number;
  problems: string[];
}

function normHeader(v: unknown): string {
  return String(v ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[^a-z0-9%]+/g, " ")
    .trim();
}

function parseFlexibleNumber(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  const s = String(raw ?? "").trim();
  if (!s || s === "-" || s === "—" || /^n\/?a$/i.test(s)) return null;
  const cleaned = s.replace(/%$/, "").replace(/\s/g, "");
  // Format ribuan/desimal campuran: "1,234" vs "42,5" vs "42.5"
  if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(cleaned)) {
    return Number(cleaned.replace(/,/g, ""));
  }
  if (/^-?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(cleaned)) {
    return Number(cleaned.replace(/\./g, "").replace(",", "."));
  }
  const normalized = cleaned.includes(",") && !cleaned.includes(".") ? cleaned.replace(",", ".") : cleaned;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Mengubah teks lama tonton TikTok Studio ("12.4s", "12,4 detik", "0:15", "1m 5s", atau angka detik) menjadi detik. */
export function parseWatchDurationSeconds(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return Math.round(raw * 10) / 10;
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s || s === "-" || s === "—") return null;
  const mmss = s.match(/^(\d+):(\d{1,2})(?:\.(\d+))?$/);
  if (mmss) {
    const mins = Number(mmss[1]);
    const secs = Number(mmss[2]) + (mmss[3] ? Number(`0.${mmss[3]}`) : 0);
    return Math.round((mins * 60 + secs) * 10) / 10;
  }
  const minSec = s.match(/(?:(\d+(?:[.,]\d+)?)\s*(?:m|min|menit))?\s*(\d+(?:[.,]\d+)?)\s*(?:s|sec|detik)\b/);
  if (minSec) {
    const mins = minSec[1] ? Number(minSec[1].replace(",", ".")) : 0;
    const secs = Number(minSec[2].replace(",", "."));
    return Math.round((mins * 60 + secs) * 10) / 10;
  }
  const n = parseFlexibleNumber(s);
  return n !== null && n >= 0 ? Math.round(n * 10) / 10 : null;
}

function parsePctOrCount(raw: unknown): { value: number; isPercent: boolean } | null {
  const s = String(raw ?? "").trim();
  const hasPct = s.endsWith("%");
  const n = parseFlexibleNumber(raw);
  if (n === null || n < 0) return null;
  if (hasPct) return { value: n, isPercent: true };
  if (n > 0 && n <= 1 && (s.includes(".") || s.includes(","))) return { value: Math.round(n * 1000) / 10, isPercent: true };
  return { value: n, isPercent: false };
}

function formatStudioDateCell(raw: unknown): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const wib = new Date(raw.getTime() + 7 * 3600 * 1000);
    return wib.toISOString().slice(0, 10);
  }
  return String(raw ?? "").trim();
}

function normalizeGenderLabel(raw: string): "female" | "male" | "other" | null {
  const s = raw.trim().toLowerCase();
  if (/^(?:female|wanita|perempuan|f)$/.test(s)) return "female";
  if (/^(?:male|pria|laki[- ]?laki|m)$/.test(s)) return "male";
  if (/^(?:other|lainnya|unknown|tidak diketahui|u)$/.test(s)) return "other";
  return null;
}

const AGE_VALUE_RE = /^(?:13-17|18-24|25-34|35-44|45-54|55\+|55-64|65\+)$/;

/**
 * Mengurai satu atau beberapa tabel (sheet) dari file ekspor TikTok Studio (.csv / .xlsx).
 * Mendukung ekspor Overview harian, ekspor Content/Video, dan ekspor Followers/Audience (Gender, Age, Top Territories/Cities).
 */
export function parseTikTokStudioSheets(sheets: ReadonlyArray<{ name?: string; rows: readonly unknown[][] }>): ParsedTikTokStudioResult {
  let videoViews: number | null = null;
  let profileViews: number | null = null;
  let likes: number | null = null;
  let comments: number | null = null;
  let shares: number | null = null;
  let linkClicks: number | null = null;
  let newFollowers: number | null = null;
  let unfollows: number | null = null;
  let netFollowers: number | null = null;
  const watchSecondsList: number[] = [];

  const cityMap = new Map<string, number>();
  const ageMap = new Map<string, number>();
  let femaleVal = 0;
  let maleVal = 0;
  let otherVal = 0;
  const dates: string[] = [];
  let rowsRead = 0;

  const addSum = (prev: number | null, n: number | null): number | null =>
    n === null ? prev : (prev ?? 0) + Math.round(n);

  for (const sheet of sheets) {
    const rows = sheet.rows.filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? "").trim() !== ""));
    if (rows.length < 2) continue;

    // Cari baris header yang dikenali (bisa ada judul/metadata di baris 1)
    let headerIdx = -1;
    let headers: string[] = [];
    for (let i = 0; i < Math.min(rows.length, 6); i++) {
      const candidate = rows[i].map(normHeader);
      const hasKnown = candidate.some(
        (h) =>
          /(?:video views|tayangan|profile views|kunjungan profil|average watch|waktu tonton|gender|jenis kelamin|top territories|territor|top cities|kota|wilayah|country|region|provinsi|age|usia|new followers|pengikut baru|link clicks|klik tautan)/.test(
            h,
          ),
      );
      if (hasKnown) {
        headerIdx = i;
        headers = candidate;
        break;
      }
    }
    if (headerIdx < 0) continue;

    const col = (re: RegExp) => headers.findIndex((h) => re.test(h));
    const idxDate = col(/^(?:date|tanggal)$/);
    const idxViews = col(/^(?:video views|total views|views|tayangan video|tayangan)$/);
    const idxProfile = col(/^(?:profile views|kunjungan profil|profil dilihat)$/);
    const idxLikes = col(/^(?:likes|suka)$/);
    const idxComments = col(/^(?:comments|komentar)$/);
    const idxShares = col(/^(?:shares|dibagikan|bagikan)$/);
    const idxLinks = col(/^(?:link clicks|website clicks|klik tautan|klik bio|klik web)$/);
    const idxNewFol = col(/^(?:new followers|followers gained|pengikut baru|ikuti baru)$/);
    const idxUnfol = col(/^(?:unfollows|lost followers|batal ikuti|batal mengikuti)$/);
    const idxNetFol = col(/^(?:net followers|follower growth|pertumbuhan pengikut|selisih pengikut)$/);
    const idxWatch = col(/(?:average watch time|avg watch time|rata rata waktu tonton|waktu tonton rata)/);

    const idxGender = col(/^(?:gender|jenis kelamin)$/);
    const idxAge = col(/^(?:age|age group|usia|rentang usia)$/);
    const idxCity = col(
      /^(?:top territories|territories|territory|top cities|cities|city|country|country region|region|location|kota|kota kabupaten|kabupaten|provinsi|wilayah|negara|lokasi)$/,
    );
    const idxDist = col(/^(?:distribution|percentage|percent|persentase|persen|share|count|jumlah|followers|audience|value|nilai)$/);

    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const firstCellText = formatStudioDateCell(row[0]);
      const dateCellText = idxDate >= 0 ? formatStudioDateCell(row[idxDate]) : "";
      // Lewati baris ringkasan Total/Jumlah agar angka harian tidak terhitung ganda 2x.
      if (/^(?:total|jumlah|summary|subtotal|rata-rata|average)$/i.test(dateCellText || firstCellText)) {
        continue;
      }
      rowsRead += 1;

      if (idxDate >= 0 && dateCellText) {
        dates.push(dateCellText);
      }

      // Overview / Video metrics
      if (idxViews >= 0) videoViews = addSum(videoViews, parseFlexibleNumber(row[idxViews]));
      if (idxProfile >= 0) profileViews = addSum(profileViews, parseFlexibleNumber(row[idxProfile]));
      if (idxLikes >= 0) likes = addSum(likes, parseFlexibleNumber(row[idxLikes]));
      if (idxComments >= 0) comments = addSum(comments, parseFlexibleNumber(row[idxComments]));
      if (idxShares >= 0) shares = addSum(shares, parseFlexibleNumber(row[idxShares]));
      if (idxLinks >= 0) linkClicks = addSum(linkClicks, parseFlexibleNumber(row[idxLinks]));
      if (idxNewFol >= 0) newFollowers = addSum(newFollowers, parseFlexibleNumber(row[idxNewFol]));
      if (idxUnfol >= 0) unfollows = addSum(unfollows, parseFlexibleNumber(row[idxUnfol]));
      if (idxNetFol >= 0 && idxNewFol < 0) netFollowers = addSum(netFollowers, parseFlexibleNumber(row[idxNetFol]));
      if (idxWatch >= 0) {
        const sec = parseWatchDurationSeconds(row[idxWatch]);
        if (sec !== null && sec > 0) watchSecondsList.push(sec);
      }

      // Demographics columns
      const distCell = idxDist >= 0 ? row[idxDist] : row[1];
      if (idxGender >= 0) {
        const gKey = normalizeGenderLabel(String(row[idxGender] ?? ""));
        const parsed = parsePctOrCount(distCell);
        if (gKey && parsed) {
          if (gKey === "female") femaleVal += parsed.value;
          else if (gKey === "male") maleVal += parsed.value;
          else otherVal += parsed.value;
        }
      }
      if (idxAge >= 0) {
        const aLabel = String(row[idxAge] ?? "").trim();
        const parsed = parsePctOrCount(distCell);
        if (AGE_VALUE_RE.test(aLabel) && parsed && parsed.value > 0) {
          ageMap.set(aLabel, (ageMap.get(aLabel) ?? 0) + parsed.value);
        }
      }
      if (idxCity >= 0) {
        const cLabel = String(row[idxCity] ?? "").trim();
        const parsed = parsePctOrCount(distCell);
        if (cLabel && !/^total$/i.test(cLabel) && parsed && parsed.value > 0) {
          cityMap.set(cLabel, (cityMap.get(cLabel) ?? 0) + parsed.value);
        }
      }
    }
  }

  const avgWatchTimeSeconds =
    watchSecondsList.length > 0
      ? Math.round((watchSecondsList.reduce((s, n) => s + n, 0) / watchSecondsList.length) * 10) / 10
      : null;

  const cityTotal = [...cityMap.values()].reduce((s, n) => s + n, 0);
  const cities: DemographicSlice[] = [...cityMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"))
    .slice(0, 6)
    .map(([label, raw]) => ({
      label,
      count: Math.round(raw),
      pct: cityTotal > 0 ? Math.round((raw / cityTotal) * 1000) / 10 : 0,
    }));

  const ageTotal = [...ageMap.values()].reduce((s, n) => s + n, 0);
  const ages: DemographicSlice[] = [...ageMap.entries()]
    .sort((a, b) => {
      const ia = AGE_BUCKET_ORDER.indexOf(a[0]);
      const ib = AGE_BUCKET_ORDER.indexOf(b[0]);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    })
    .map(([label, raw]) => ({
      label,
      count: Math.round(raw),
      pct: ageTotal > 0 ? Math.round((raw / ageTotal) * 1000) / 10 : 0,
    }));

  const genderTotal = femaleVal + maleVal + otherVal;
  const demographics: AudienceDemographicView = {
    hasData: cities.length > 0 || ages.length > 0 || genderTotal > 0,
    totalSample: Math.round(Math.max(cityTotal, ageTotal, genderTotal)),
    cities,
    ages,
    genders: {
      femalePct: genderTotal > 0 ? Math.round((femaleVal / genderTotal) * 1000) / 10 : null,
      malePct: genderTotal > 0 ? Math.round((maleVal / genderTotal) * 1000) / 10 : null,
      otherPct: genderTotal > 0 && otherVal > 0 ? Math.round((otherVal / genderTotal) * 1000) / 10 : null,
      femaleCount: Math.round(femaleVal),
      maleCount: Math.round(maleVal),
      otherCount: Math.round(otherVal),
    },
    problem: null,
  };

  const hasAnyOverview =
    videoViews !== null ||
    profileViews !== null ||
    likes !== null ||
    comments !== null ||
    shares !== null ||
    linkClicks !== null ||
    newFollowers !== null ||
    unfollows !== null ||
    netFollowers !== null ||
    avgWatchTimeSeconds !== null;

  const problems: string[] = [];
  if (!hasAnyOverview && !demographics.hasData) {
    problems.push(
      "Kolom ekspor TikTok Studio tidak dikenali. Gunakan file .csv atau .xlsx dari TikTok Studio (Overview, Content, atau Followers/Audience).",
    );
  }

  const periodLabel =
    dates.length >= 2 ? `${dates[0]} s.d. ${dates[dates.length - 1]}` : dates.length === 1 ? dates[0] : null;

  return {
    overview: {
      videoViews,
      profileViews,
      likes,
      comments,
      shares,
      linkClicks,
      newFollowers,
      unfollows,
      netFollowers:
        newFollowers !== null && unfollows !== null ? newFollowers - unfollows : netFollowers,
      avgWatchTimeSeconds,
    },
    demographics,
    periodLabel,
    rowsRead,
    problems,
  };
}

export function parseTikTokStudioCsv(text: string): ParsedTikTokStudioResult {
  const rows = parseCsvText(text);
  return parseTikTokStudioSheets([{ name: "CSV", rows }]);
}

function hasAnyOverviewMetric(o: TikTokStudioExportData["overview"]): boolean {
  return (
    o.videoViews !== null ||
    o.profileViews !== null ||
    o.likes !== null ||
    o.comments !== null ||
    o.shares !== null ||
    o.linkClicks !== null ||
    o.newFollowers !== null ||
    o.unfollows !== null ||
    o.netFollowers !== null ||
    o.avgWatchTimeSeconds !== null
  );
}

/**
 * Menggabungkan unggahan TikTok Studio bertahap untuk akun yang sama (misalnya Overview.csv lalu Gender.csv lalu
 * TopTerritories.csv) sehingga bagian yang tidak ada di file baru tidak menghapus data yang sudah diunggah sebelumnya.
 */
export function mergeTikTokStudioExport(
  existing: TikTokStudioExportData | null,
  incoming: TikTokStudioExportData,
): TikTokStudioExportData {
  if (!existing || existing.kind !== "tiktok_studio_export") return incoming;

  const pickNum = (nextVal: number | null, prevVal: number | null) => (nextVal !== null ? nextVal : prevVal);
  const newFollows = pickNum(incoming.overview.newFollowers, existing.overview.newFollowers);
  const unfollows = pickNum(incoming.overview.unfollows, existing.overview.unfollows);
  const mergedOverview: TikTokStudioExportData["overview"] = hasAnyOverviewMetric(incoming.overview)
    ? {
        videoViews: pickNum(incoming.overview.videoViews, existing.overview.videoViews),
        profileViews: pickNum(incoming.overview.profileViews, existing.overview.profileViews),
        likes: pickNum(incoming.overview.likes, existing.overview.likes),
        comments: pickNum(incoming.overview.comments, existing.overview.comments),
        shares: pickNum(incoming.overview.shares, existing.overview.shares),
        linkClicks: pickNum(incoming.overview.linkClicks, existing.overview.linkClicks),
        newFollowers: newFollows,
        unfollows,
        netFollowers:
          newFollows !== null && unfollows !== null
            ? newFollows - unfollows
            : pickNum(incoming.overview.netFollowers, existing.overview.netFollowers),
        avgWatchTimeSeconds: pickNum(incoming.overview.avgWatchTimeSeconds, existing.overview.avgWatchTimeSeconds),
      }
    : existing.overview;

  const incDemo = incoming.demographics;
  const extDemo = existing.demographics;
  const incHasGender = incDemo.genders.femalePct !== null || incDemo.genders.malePct !== null;
  const cities = incDemo.cities.length > 0 ? incDemo.cities : extDemo.cities;
  const ages = incDemo.ages.length > 0 ? incDemo.ages : extDemo.ages;
  const genders = incHasGender ? incDemo.genders : extDemo.genders;
  const mergedDemo: AudienceDemographicView = {
    hasData: cities.length > 0 || ages.length > 0 || genders.femalePct !== null || genders.malePct !== null,
    totalSample: Math.max(incDemo.totalSample, extDemo.totalSample),
    cities,
    ages,
    genders,
    problem: null,
  };

  return {
    ...incoming,
    periodLabel: incoming.periodLabel ?? existing.periodLabel,
    overview: mergedOverview,
    demographics: mergedDemo,
  };
}

// ---------------------------------------------------------------------------
// Shared API Contract Types (Media Sosial Insights & Post Detail)
// ---------------------------------------------------------------------------

export interface PostInsightEnrichment {
  postUrl: string;
  mediaId: string | null;
  views: number | null;
  reach: number | null;
  saved: number | null;
  shares: number | null;
  profileVisits: number | null;
  follows: number | null;
  bioLinkClicks: number | null;
  avgWatchTimeSeconds: number | null;
  unrepliedQuestionCount: number | null;
  questionCount: number | null;
}

export interface SocialInsightsApiResponse {
  success: boolean;
  outlet: OutletChoice;
  startDate: string;
  endDate: string;
  instagram: {
    connectedAccounts: string[];
    missingOutletAccounts: string[];
    funnel: {
      views: number | null;
      reach: number | null;
      profileViews: number | null;
      websiteClicks: number | null;
      contactButtonTaps: number | null;
      contactButtonBreakdown: Record<string, number>;
      accountsEngaged: number | null;
      totalInteractions: number | null;
      newFollows: number | null;
      unfollows: number | null;
      netFollows: number | null;
      avgWatchTimeSeconds: number | null;
      reelsWatchSamples: number;
      /** True bila sampel lama tonton berasal dari Reels di dalam periode aktif; false bila memakai Reels terbaru sebagai acuan. */
      reelsWatchFromPeriod?: boolean;
      windowChunked: boolean;
    };
    demographics: Record<InstagramDemographicAudience, AudienceDemographicView>;
    problem: string | null;
  };
  tiktok: {
    studioExports: TikTokStudioExportData[];
  };
  websiteJourney: {
    available: boolean;
    data: Ga4SocialJourney | null;
    error: string | null;
  };
  /** Enrich metrik simpan/bagikan/lama tonton/komentar belum dibalas untuk postingan periode aktif, dikunci oleh postUrl. */
  postEnrichments: Record<string, PostInsightEnrichment>;
  /** Ringkasan preferensi untuk semua platform (kompatibel ke belakang). */
  preferences: AccountPreferencesSummary;
  /** Ringkasan preferensi terpisah per filter platform (Semua, Instagram, TikTok). */
  preferencesByPlatform?: Record<SocialPlatformFilter, AccountPreferencesSummary>;
}

export interface PostDetailApiResponse {
  success: boolean;
  postUrl: string;
  platform: "instagram" | "tiktok";
  mediaId: string | null;
  metrics: {
    views: number | null;
    reach: number | null;
    likes: number | null;
    comments: number | null;
    saved: number | null;
    shares: number | null;
    profileVisits: number | null;
    bioLinkClicks: number | null;
    follows: number | null;
    avgWatchTimeSeconds: number | null;
    profileActivityBreakdown: Record<string, number>;
  };
  insightsProblem: string | null;
  commentsProblem: string | null;
  commentAnalysis: PostCommentAnalysis;
}
