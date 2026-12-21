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
  /** True bila komentar top-level ini ditulis sendiri oleh akun resmi admin. */
  isAdmin?: boolean;
  /** true = balasan dari akun resmi ditemukan, false = belum ada balasan admin (sumber Meta), null = komentar admin sendiri atau sumber ekstensi tanpa thread balasan. */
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

const EXPLICIT_QUESTION_RE =
  /\?|(?:\b(?:berapa|brp|brapa|berapaan|dimana|dmn|di\s*mana|spil|spill|kapan|jam\s*(?:berapa|brp)|sampai\s*jam\s*(?:berapa|brp)|sampe\s*jam\s*(?:berapa|brp)|bisa\s*kah|bisakah|bisa\s+(?:ga|gak|nggak|engga|enggak|kah|min|kak|bang)|apakah|boleh(?:\s*kah|\s+(?:ga|gak|nggak|engga|enggak|min|kak|bang))|gimana|gmna|gmn|bagaimana|caranya|cara\s+(?:pesan|booking|reservasi|daftar|beli|ke\s*sana)|ada\s+(?:kamar|menu|paket|promo|kolam|parkir|tempat)\s+(?:ga|gak|nggak|engga|kah|min|kak|bang)|ada\s+(?:ga|gak|nggak|engga|kah)\b|masih\s+(?:ada|berlaku|buka)|jauh\s+(?:ga|gak|nggak|engga|kah)|dm\s*dong|buat\s+\d+\s+orang|kalo\s+ajak|kalau\s+ajak|cuma\s+nonton|ikan\s+apa|ikan\s+pa|menu\s+apa|fasilitas(?:nya)?\s+apa|dibalikin\s+apa)\b)/i;

const DIRECT_INQUIRY_NOUN_RE =
  /\b(?:hrg|harga(?:nya)?|tarif(?:nya)?|biaya(?:nya)?|htm(?:nya)?|tiket(?:nya)?|lokasi(?:nya)?|alamat(?:nya)?|jam\s*buka|buka\s*jam|open\s+jam|sampai\s*jam|sampe\s*jam|kontak(?:nya)?|nomor\s*wa|wa\s*nya|info(?:nya)?|kisaran|rate(?:nya)?|min(?:imal)?\s*order)\b/i;

const INQUIRY_CUE_RE =
  /\b(?:min|admin|kak|kakak|bang|mas|mbak|mba|bro|sis|gan|dong|tolong|minta|mohon|tanya|nanya|cek|kasih\s*tau|boleh\s*tahu)\b/i;

const DECLARATIVE_OPINION_RE =
  /\b(?:terjangkau|murah|mahal|strategis|bagus|keren|mantap|mantul|enak|lezat|nyaman|recommended|rekomen|suka|love|membantu|bermanfaat|indah|cantik|cakep|asik|asyik|seru|worth\s*it|kecewa|mengecewakan|kotor|jelek|parah|zonk|lambat|bau|rusak)\b/i;

const PRICE_RE =
  /\b(?:harga(?:nya)?|hrg|berapa|brp|brapa|tarif(?:nya)?|biaya(?:nya)?|htm(?:nya)?|tiket(?:nya)?|paket(?:nya)?|promo(?:nya)?|diskon(?:nya)?|bayar|budget|kisaran|rate(?:nya)?|idr|rp\s*\d|\d+\s*(?:k|rb|ribu|jt|juta)|per\s*orang|buat\s+\d+\s+orang|min(?:imal)?\s*order|deposit(?:nya)?|deposti(?:nya)?|dp)\b/i;

const EXPLICIT_LOCATION_RE =
  /\b(?:dimana|dmn|di\s*mana|lokasi(?:nya)?|alamat(?:nya)?|rute(?:nya)?|arah(?:nya)?|patokan(?:nya)?|spot(?:nya)?|pantai\s*mana|anyer\s*mana|jauh|jarak(?:nya)?|\d*\s*km\b|brp\s*km|berapa\s*km|maps|gmaps|spil\s*lokasi(?:nya)?|spill\s*lokasi(?:nya)?|sebelah\s*mana|daerah\s*mana)\b/i;

const EXPLICIT_SCHEDULE_RE =
  /\b(?:jam\s*buka|buka\s*jam|tutup\s*jam|sampai\s*jam|sampe\s*jam|jam\s*berapa|jam\s*brp)\b/i;

const BOOKING_RE =
  /\b(?:reservasi(?:nya)?|booking(?:nya)?|book\s+now|cara\s*pesan|cara\s*booking|cara\s*reservasi|jam\s*buka|buka\s*jam|tutup\s*jam|sampai\s*jam|sampe\s*jam|kapan|jadwal(?:nya)?|kontak(?:nya)?|nomor\s*wa|wa\s*nya|whatsapp|dm\s*dong|masih\s*berlaku|sampai\s*kapan|sampe\s*kapan)\b/i;

const FACILITY_RE =
  /\b(?:fasilitas(?:nya)?|aturan(?:nya)?|boleh|bisa\s*kah|bisakah|anak|bayi|keluarga|rombongan|parkir(?:nya)?|kolam(?:nya)?|air\s*panas|hot\s*spring|mancing|ikan(?:nya)?|umpan(?:nya)?|alat(?:nya)?|menu(?:nya)?|makanan(?:nya)?|minuman(?:nya)?|halal|kamar(?:nya)?|villa|vila|karaoke|dj|live\s*music|spa|pijat|nonton|bawa\s*makanan|extra\s*bed|sarapan|breakfast)\b/i;

const COMPLAINT_RE =
  /\b(?:kecewa|mahal|kotor|lama|lambat|bau|rusak|panas|kurang|jelek|parah|mengecewakan|pelayanan\s*buruk|tidak\s*ramah|ga\s*dibales|nggak\s*dibalas|slow\s*res|slow\s*respon|zonk)\b/i;

const PRAISE_RE =
  /\b(?:keren|bagus|indah|mantap|mantul|cakep|cantik|asik|asyik|seru|enak|lezat|nyaman|recommended|rekomen|menarik|penasaran|wishlist|pengen|mau\s+dong|gas+|gass+|yuk+|ayok|ayuk|suka|love|wow|amazing|best|top|kece|adem|syahdu|aesthetic|estetik|view\s*nya|terjangkau|murah|strategis|membantu)\b|[😍❤️🔥👏🙌💯👍✨🌊🌅]/u;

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

/** Mendeteksi apakah teks komentar berisi pertanyaan atau permintaan info dari audiens (menghindari false-positive pujian). */
export function isQuestionComment(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 2) return false;
  if (EXPLICIT_QUESTION_RE.test(clean)) return true;
  if (DIRECT_INQUIRY_NOUN_RE.test(clean)) {
    if (DECLARATIVE_OPINION_RE.test(clean)) return false;
    if (INQUIRY_CUE_RE.test(clean)) return true;
    // Komentar singkat tanpa opini (mis. "Info harga", "Jam buka", "HTM") umumnya permintaan info langsung.
    const wordCount = clean.split(/\s+/).filter(Boolean).length;
    return wordCount <= 5;
  }
  return false;
}

/** Mengelompokkan satu komentar ke alasan utama orang berkomentar. */
export function classifyCommentReason(text: string): CommentReasonKey {
  const clean = text.trim();
  if (!clean) return "komentar_umum";
  if (COMPLAINT_RE.test(clean)) return "keluhan_masukan";

  const hasMentionOnly = /^(?:@[a-z0-9._]+\s*)+$/i.test(clean);
  const mentionsCount = (clean.match(/@[a-z0-9._]+/gi) ?? []).length;

  const isQ = isQuestionComment(clean);
  // Pujian deklaratif non-pertanyaan ("Harga terjangkau dan lokasinya strategis banget!") tidak boleh masuk tanya_harga/tanya_lokasi.
  if (!isQ && PRAISE_RE.test(clean) && !/\b(?:reservasi|booking|cara\s*pesan)\b/i.test(clean)) {
    if (hasMentionOnly || (mentionsCount >= 1 && /\b(?:yuk|gas|kesini|ke\s*sini|ajak|bareng|kuy|cuss|cus|sini|liat|lihat)\b/i.test(clean))) {
      return "tag_ajakan";
    }
    return "pujian_minat";
  }

  // Cek lokasi/jarak ("Brp km dari...") dan jam buka ("jam buka sampai jam berapa") sebelum kata generik "berapa/brp" di PRICE_RE.
  if (EXPLICIT_LOCATION_RE.test(clean) && !/\b(?:harga|hrg|tarif|biaya|htm|tiket|deposit|deposti|paket|promo|diskon)\b/i.test(clean)) {
    return "tanya_lokasi";
  }
  if (EXPLICIT_SCHEDULE_RE.test(clean) && !/\b(?:harga|hrg|tarif|biaya|htm|tiket|deposit|deposti|paket|promo|diskon)\b/i.test(clean)) {
    return "tanya_reservasi";
  }
  if (PRICE_RE.test(clean)) return "tanya_harga";
  if (EXPLICIT_LOCATION_RE.test(clean)) return "tanya_lokasi";
  if (BOOKING_RE.test(clean) && (isQ || /\b(?:reservasi|booking|cara\s*pesan|kontak|nomor\s*wa|whatsapp|jam\s*buka|kapan)\b/i.test(clean))) {
    return "tanya_reservasi";
  }
  if (isQ && FACILITY_RE.test(clean)) return "tanya_fasilitas";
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
    // Komentar top-level admin ditandai isAdmin=true dan repliedByAdmin=null agar tidak salah dilabeli "Sudah dibalas admin".
    const repliedByAdmin: boolean | null =
      authorIsAdmin
        ? null
        : item.source === "meta"
          ? replies.some((r) => r.isAdmin)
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
      isAdmin: authorIsAdmin,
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

  const audienceComments = normalized.filter((c) => !c.isAdmin);
  const totalAud = audienceComments.length;
  const questionCount = audienceComments.filter((c) => c.isQuestion).length;
  const verifiedQuestionCount = audienceComments.filter((c) => c.isQuestion && c.repliedByAdmin !== null).length;
  const unverifiedQuestionCount = audienceComments.filter((c) => c.isQuestion && c.repliedByAdmin === null).length;
  const repliedByAdminCount = audienceComments.filter((c) => c.repliedByAdmin === true).length;
  const repliedQuestionCount = audienceComments.filter((c) => c.isQuestion && c.repliedByAdmin === true).length;
  const unrepliedQuestionCount = audienceComments.filter((c) => c.needsAdminReply).length;
  const replyStatusVerified =
    questionCount > 0
      ? unverifiedQuestionCount === 0 && verifiedQuestionCount === questionCount
      : normalized.some((c) => c.source === "meta") && !normalized.some((c) => c.source === "extension");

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
    if (unrepliedQuestionCount > 0) {
      whyManyComments.push(
        `${unrepliedQuestionCount} pertanyaan belum dibalas oleh akun admin, balas segera agar calon tamu tidak pindah ke tempat lain.`,
      );
      if (unverifiedQuestionCount > 0) {
        whyManyComments.push(
          `Selain itu, ${unverifiedQuestionCount} pertanyaan berasal dari sinkronisasi ekstensi (balasan admin tidak ikut terbaca), silakan cek langsung di aplikasi.`,
        );
      }
    } else if (questionCount > 0 && unverifiedQuestionCount === 0 && verifiedQuestionCount === questionCount) {
      whyManyComments.push(`Semua ${questionCount} pertanyaan audiens sudah ditanggapi akun admin.`);
    } else if (questionCount > 0 && verifiedQuestionCount > 0 && unverifiedQuestionCount > 0) {
      whyManyComments.push(
        `${repliedQuestionCount} pertanyaan dari Meta sudah ditanggapi admin, tetapi ${unverifiedQuestionCount} pertanyaan lain berasal dari sinkronisasi ekstensi (balasan admin tidak ikut terbaca); cek langsung di aplikasi.`,
      );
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
    problem: problems.length > 0 ? [...new Set(problems)].join("; ") : null,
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
  const hasPct = s.endsWith("%");
  const cleaned = s.replace(/%$/, "").replace(/\s/g, "");
  // Persentase (mis. "0.008%", "1.234%", "42,5%") selalu memakai pemisah desimal tunggal, bukan ribuan 3 digit.
  if (hasPct) {
    const normalizedPct =
      cleaned.includes(",") && !cleaned.includes(".")
        ? cleaned.replace(",", ".")
        : cleaned.includes(",") && cleaned.includes(".")
          ? cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")
            ? cleaned.replace(/\./g, "").replace(",", ".")
            : cleaned.replace(/,/g, "")
          : cleaned;
    const nPct = Number(normalizedPct);
    return Number.isFinite(nPct) ? nPct : null;
  }
  // Format ribuan wajib berawal digit 1-9 agar desimal 3 angka seperti "0.854" atau "0,008" tidak dianggap ribuan (korupsi 1000x).
  if (/^-?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(cleaned)) {
    return Number(cleaned.replace(/,/g, ""));
  }
  if (/^-?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/.test(cleaned)) {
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

function parseRawNumericAndPct(raw: unknown): { value: number; hasPct: boolean } | null {
  const s = String(raw ?? "").trim();
  const hasPct = s.endsWith("%");
  const n = parseFlexibleNumber(raw);
  if (n === null || n < 0) return null;
  return { value: n, hasPct };
}

function flushDemographicBlock(
  entries: Array<{ key: string; value: number; hasPct: boolean }>,
  target: Map<string, number>,
): void {
  if (entries.length === 0) return;
  const nonPct = entries.filter((e) => !e.hasPct);
  const nonPctSum = nonPct.reduce((s, e) => s + e.value, 0);
  // Keputusan skala rasio 0..1 vs persentase 0..100/hitungan dibuat di level tabel agar persentase kecil (<1%)
  // di tabel yang sama dengan nilai >1 (mis. 92,5 dan 0,8) tidak pernah terkorupsi 100x.
  const isUnitRatioBlock =
    nonPct.length > 0 &&
    nonPct.every((e) => e.value >= 0 && e.value <= 1) &&
    nonPct.some((e) => e.value > 0) &&
    nonPctSum <= 1.05;
  for (const entry of entries) {
    const scaled = !entry.hasPct && isUnitRatioBlock ? Math.round(entry.value * 1000) / 10 : entry.value;
    target.set(entry.key, (target.get(entry.key) ?? 0) + scaled);
  }
  entries.length = 0;
}

function formatStudioDateCell(raw: unknown): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const wib = new Date(raw.getTime() + 7 * 3600 * 1000);
    return wib.toISOString().slice(0, 10);
  }
  return String(raw ?? "").trim();
}

/** Mengonversi teks tanggal TikTok Studio ke kunci ISO `YYYY-MM-DD` bila valid untuk pengurutan kronologis & cek periode. */
export function parseStudioDateToIso(raw: string): string | null {
  const clean = raw.trim();
  if (!clean) return null;
  const isoMatch = clean.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
    return null;
  }
  const dmyMatch = clean.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmyMatch) {
    const a = Number(dmyMatch[1]);
    const b = Number(dmyMatch[2]);
    const y = Number(dmyMatch[3]);
    // Jika segmen kedua > 12 berarti MM/DD/YYYY; selain itu utamakan DD/MM/YYYY.
    const day = b > 12 ? b : a;
    const month = b > 12 ? a : b;
    const dt = new Date(Date.UTC(y, month - 1, day));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day) {
      return `${String(y).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
    return null;
  }
  if (/[a-z]{3}/i.test(clean) && /\d{4}/.test(clean)) {
    const parsedMs = Date.parse(clean);
    if (Number.isFinite(parsedMs)) {
      return new Date(parsedMs).toISOString().slice(0, 10);
    }
  }
  return null;
}

/**
 * Mengekstrak rentang ISO `[start, end]` dari `periodLabel` ekspor TikTok Studio dan mengecek apakah tumpang tindih
 * dengan periode filter aktif `startDate..endDate`. Mengembalikan `null` bila `periodLabel` tidak memuat tanggal ISO.
 */
export function parseStudioPeriodBounds(periodLabel: string | null | undefined): { start: string; end: string } | null {
  if (!periodLabel) return null;
  const parts = periodLabel.split(/\s+s\.d\.\s+/i).map((p) => parseStudioDateToIso(p));
  if (parts.length === 2 && parts[0] && parts[1]) {
    return parts[0] <= parts[1] ? { start: parts[0], end: parts[1] } : { start: parts[1], end: parts[0] };
  }
  if (parts.length === 1 && parts[0]) {
    return { start: parts[0], end: parts[0] };
  }
  return null;
}

export function studioPeriodOverlapsRange(
  periodLabel: string | null | undefined,
  startDate: string,
  endDate: string,
): boolean | null {
  const bounds = parseStudioPeriodBounds(periodLabel);
  if (!bounds) return null;
  return bounds.start <= endDate && bounds.end >= startDate;
}

function normalizeGenderLabel(raw: string): "female" | "male" | "other" | null {
  const s = raw.trim().toLowerCase();
  if (/^(?:female|wanita|perempuan|f)$/.test(s)) return "female";
  if (/^(?:male|pria|laki[- ]?laki|m)$/.test(s)) return "male";
  if (/^(?:other|lainnya|unknown|tidak diketahui|u)$/.test(s)) return "other";
  return null;
}

const AGE_VALUE_RE = /^(?:13-17|18-24|25-34|35-44|45-54|55\+|55-64|65\+)$/;

interface TikTokTableColumns {
  idxDate: number;
  idxViews: number;
  idxProfile: number;
  idxLikes: number;
  idxComments: number;
  idxShares: number;
  idxLinks: number;
  idxNewFol: number;
  idxUnfol: number;
  idxNetFol: number;
  idxWatch: number;
  idxGender: number;
  idxAge: number;
  idxCity: number;
  idxDist: number;
}

function detectTikTokHeaderColumns(row: readonly unknown[]): TikTokTableColumns | null {
  const headers = row.map(normHeader);
  const col = (re: RegExp) => headers.findIndex((h) => re.test(h));
  const cols: TikTokTableColumns = {
    idxDate: col(/^(?:date|tanggal)$/),
    idxViews: col(/^(?:video views|total views|views|tayangan video|tayangan)$/),
    idxProfile: col(/^(?:profile views|kunjungan profil|profil dilihat)$/),
    idxLikes: col(/^(?:likes|suka)$/),
    idxComments: col(/^(?:comments|komentar)$/),
    idxShares: col(/^(?:shares|dibagikan|bagikan)$/),
    idxLinks: col(/^(?:link clicks|website clicks|klik tautan|klik bio|klik web)$/),
    idxNewFol: col(/^(?:new followers|followers gained|pengikut baru|ikuti baru)$/),
    idxUnfol: col(/^(?:unfollows|lost followers|batal ikuti|batal mengikuti)$/),
    idxNetFol: col(/^(?:net followers|follower growth|pertumbuhan pengikut|selisih pengikut)$/),
    idxWatch: col(/(?:average watch time|avg watch time|rata rata waktu tonton|waktu tonton rata)/),
    idxGender: col(/^(?:gender|jenis kelamin)$/),
    idxAge: col(/^(?:age|age group|usia|rentang usia)$/),
    idxCity: col(
      /^(?:top territories|territories|territory|top cities|cities|city|country|country region|region|location|kota|kota kabupaten|kabupaten|provinsi|wilayah|negara|lokasi)$/,
    ),
    idxDist: col(/^(?:distribution|percentage|percent|persentase|persen|share|count|jumlah|followers|audience|value|nilai)$/),
  };

  const hasOverviewMetric =
    cols.idxViews >= 0 ||
    cols.idxProfile >= 0 ||
    cols.idxLikes >= 0 ||
    cols.idxComments >= 0 ||
    cols.idxShares >= 0 ||
    cols.idxLinks >= 0 ||
    cols.idxNewFol >= 0 ||
    cols.idxUnfol >= 0 ||
    cols.idxNetFol >= 0 ||
    cols.idxWatch >= 0;
  const hasDemoHeader = cols.idxGender >= 0 || cols.idxAge >= 0 || cols.idxCity >= 0;
  if (!hasOverviewMetric && !hasDemoHeader) return null;

  // Pastikan baris judul tunggal (mis. "Top territories" di kolom A saja tanpa kolom nilai) tidak mengosongkan header valid
  // kecuali disertai header kolom kedua atau minimal 2 kolom terdeteksi.
  const nonEmptyCells = headers.filter(Boolean).length;
  if (nonEmptyCells < 2 && hasDemoHeader && cols.idxDist < 0) return null;
  return cols;
}

/**
 * Mengurai satu atau beberapa tabel (sheet) dari file ekspor TikTok Studio (.csv / .xlsx).
 * Mendukung ekspor Overview harian, ekspor Content/Video, dan ekspor Followers/Audience (Gender, Age, Top Territories/Cities),
 * termasuk beberapa tabel bertumpuk di dalam satu sheet yang sama.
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
  const genderMap = new Map<string, number>();
  const dateEntries: Array<{ raw: string; iso: string | null }> = [];
  let rowsRead = 0;

  const addSum = (prev: number | null, n: number | null): number | null =>
    n === null ? prev : (prev ?? 0) + Math.round(n);

  for (const sheet of sheets) {
    const rows = sheet.rows.filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? "").trim() !== ""));
    if (rows.length < 2) continue;

    let activeCols: TikTokTableColumns | null = null;
    const pendingGender: Array<{ key: string; value: number; hasPct: boolean }> = [];
    const pendingAge: Array<{ key: string; value: number; hasPct: boolean }> = [];
    const pendingCity: Array<{ key: string; value: number; hasPct: boolean }> = [];

    const flushPending = () => {
      flushDemographicBlock(pendingGender, genderMap);
      flushDemographicBlock(pendingAge, ageMap);
      flushDemographicBlock(pendingCity, cityMap);
    };

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const detectedHeader = detectTikTokHeaderColumns(row);
      if (detectedHeader) {
        flushPending();
        activeCols = detectedHeader;
        continue;
      }
      if (!activeCols) continue;

      const {
        idxDate,
        idxViews,
        idxProfile,
        idxLikes,
        idxComments,
        idxShares,
        idxLinks,
        idxNewFol,
        idxUnfol,
        idxNetFol,
        idxWatch,
        idxGender,
        idxAge,
        idxCity,
        idxDist,
      } = activeCols;

      const firstCellText = formatStudioDateCell(row[0]);
      const dateCellText = idxDate >= 0 ? formatStudioDateCell(row[idxDate]) : "";
      // Lewati baris ringkasan Total/Jumlah agar angka harian tidak terhitung ganda 2x.
      if (/^(?:total|jumlah|summary|subtotal|rata-rata|average)$/i.test(dateCellText || firstCellText)) {
        continue;
      }

      let rowContributed = false;

      if (idxDate >= 0 && dateCellText) {
        dateEntries.push({ raw: dateCellText, iso: parseStudioDateToIso(dateCellText) });
      }

      // Overview / Video metrics
      if (idxViews >= 0) {
        const v = parseFlexibleNumber(row[idxViews]);
        if (v !== null) {
          videoViews = addSum(videoViews, v);
          rowContributed = true;
        }
      }
      if (idxProfile >= 0) {
        const v = parseFlexibleNumber(row[idxProfile]);
        if (v !== null) {
          profileViews = addSum(profileViews, v);
          rowContributed = true;
        }
      }
      if (idxLikes >= 0) {
        const v = parseFlexibleNumber(row[idxLikes]);
        if (v !== null) {
          likes = addSum(likes, v);
          rowContributed = true;
        }
      }
      if (idxComments >= 0) {
        const v = parseFlexibleNumber(row[idxComments]);
        if (v !== null) {
          comments = addSum(comments, v);
          rowContributed = true;
        }
      }
      if (idxShares >= 0) {
        const v = parseFlexibleNumber(row[idxShares]);
        if (v !== null) {
          shares = addSum(shares, v);
          rowContributed = true;
        }
      }
      if (idxLinks >= 0) {
        const v = parseFlexibleNumber(row[idxLinks]);
        if (v !== null) {
          linkClicks = addSum(linkClicks, v);
          rowContributed = true;
        }
      }
      if (idxNewFol >= 0) {
        const v = parseFlexibleNumber(row[idxNewFol]);
        if (v !== null) {
          newFollowers = addSum(newFollowers, v);
          rowContributed = true;
        }
      }
      if (idxUnfol >= 0) {
        const v = parseFlexibleNumber(row[idxUnfol]);
        if (v !== null) {
          unfollows = addSum(unfollows, v);
          rowContributed = true;
        }
      }
      if (idxNetFol >= 0) {
        const v = parseFlexibleNumber(row[idxNetFol]);
        if (v !== null) {
          netFollowers = addSum(netFollowers, v);
          rowContributed = true;
        }
      }
      if (idxWatch >= 0) {
        const sec = parseWatchDurationSeconds(row[idxWatch]);
        if (sec !== null && sec > 0) {
          watchSecondsList.push(sec);
          rowContributed = true;
        }
      }

      // Demographics columns (skala dinormalkan per blok tabel pada flushPending)
      const distCell = idxDist >= 0 ? row[idxDist] : row[1];
      if (idxGender >= 0) {
        const gKey = normalizeGenderLabel(String(row[idxGender] ?? ""));
        const parsed = parseRawNumericAndPct(distCell);
        if (gKey && parsed) {
          pendingGender.push({ key: gKey, value: parsed.value, hasPct: parsed.hasPct });
          rowContributed = true;
        }
      }
      if (idxAge >= 0) {
        const aLabel = String(row[idxAge] ?? "").trim();
        const parsed = parseRawNumericAndPct(distCell);
        if (AGE_VALUE_RE.test(aLabel) && parsed && parsed.value > 0) {
          pendingAge.push({ key: aLabel, value: parsed.value, hasPct: parsed.hasPct });
          rowContributed = true;
        }
      }
      if (idxCity >= 0) {
        const cLabel = String(row[idxCity] ?? "").trim();
        const parsed = parseRawNumericAndPct(distCell);
        if (cLabel && !/^total$/i.test(cLabel) && parsed && parsed.value > 0) {
          pendingCity.push({ key: cLabel, value: parsed.value, hasPct: parsed.hasPct });
          rowContributed = true;
        }
      }

      if (rowContributed || dateCellText) {
        rowsRead += 1;
      }
    }

    flushPending();
  }

  const femaleVal = genderMap.get("female") ?? 0;
  const maleVal = genderMap.get("male") ?? 0;
  const otherVal = genderMap.get("other") ?? 0;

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

  // Urutkan tanggal secara kronologis (terlama s.d. terbaru) walau baris CSV/Excel menurun.
  const isoDates = [...new Set(dateEntries.map((d) => d.iso).filter((d): d is string => Boolean(d)))].sort();
  const rawDates = [...new Set(dateEntries.map((d) => d.raw))];
  let periodLabel: string | null = null;
  if (isoDates.length >= 2) {
    periodLabel = `${isoDates[0]} s.d. ${isoDates[isoDates.length - 1]}`;
  } else if (isoDates.length === 1) {
    periodLabel = isoDates[0];
  } else if (rawDates.length >= 2) {
    periodLabel = `${rawDates[0]} s.d. ${rawDates[rawDates.length - 1]}`;
  } else if (rawDates.length === 1) {
    periodLabel = rawDates[0];
  }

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
  const incOv = incoming.overview;
  const extOv = existing.overview;
  const incomingHasFollowerDelta =
    incOv.newFollowers !== null || incOv.unfollows !== null || incOv.netFollowers !== null;
  const newFollows = incomingHasFollowerDelta ? incOv.newFollowers : extOv.newFollowers;
  const unfollows = incomingHasFollowerDelta ? incOv.unfollows : extOv.unfollows;
  const mergedNetFollowers = incomingHasFollowerDelta
    ? incOv.newFollowers !== null && incOv.unfollows !== null
      ? incOv.newFollowers - incOv.unfollows
      : incOv.netFollowers
    : extOv.netFollowers ?? (extOv.newFollowers !== null && extOv.unfollows !== null ? extOv.newFollowers - extOv.unfollows : null);

  const mergedOverview: TikTokStudioExportData["overview"] = hasAnyOverviewMetric(incOv)
    ? {
        videoViews: pickNum(incOv.videoViews, extOv.videoViews),
        profileViews: pickNum(incOv.profileViews, extOv.profileViews),
        likes: pickNum(incOv.likes, extOv.likes),
        comments: pickNum(incOv.comments, extOv.comments),
        shares: pickNum(incOv.shares, extOv.shares),
        linkClicks: pickNum(incOv.linkClicks, extOv.linkClicks),
        newFollowers: newFollows,
        unfollows,
        netFollowers: mergedNetFollowers,
        avgWatchTimeSeconds: pickNum(incOv.avgWatchTimeSeconds, extOv.avgWatchTimeSeconds),
      }
    : extOv;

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
