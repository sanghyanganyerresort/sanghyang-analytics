/**
 * Ringkasan Bahasa Indonesia via Gemini (BACKEND.md §9).
 *
 * Prompt sudah direvisi sekali setelah baseline: aturan 1 dulu terlalu abstrak
 * (kalimat pembuka artikel tersalin 19 kata), dan target 120-180 kata yang
 * dipatok keras MEMAKSA Gemini mengarang saat artikel sumbernya pendek.
 */
import { createHash } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';

/**
 * Satu model tanpa cadangan (keputusan pemilik 26 Nov 2026): model hanya dari PRIMARY_MODEL dan tingkat penalaran
 * dari PRIMARY_THINKING_LEVEL, keduanya wajib dan tanpa nilai bawaan; env kosong atau salah langsung gagal. Kena batas
 * laju berarti menunggu lalu mencoba model yang sama.
 *
 * Pilihan model mengikuti kuota harian, bukan sebaliknya: Free Tier gemini-4-hydrogen hanya 20 permintaan per hari,
 * sedangkan refresh harian butuh sekitar 50-150 panggilan (heartbeat 25 Nov 2026: berita, situs, kategori promo, tipe
 * kamar, menu, analisis 6 outlet). Pemilik lalu memilih gemini-3.5-flash-lite (500 per hari) dengan penalaran high:
 * kuota dihitung per permintaan, dan high hanya memperlama panggilan (25 promo: 14,7 detik, low 6,1 detik).
 *
 * Setiap panggilan membawa ringkasan Knowledge Graph 30 hari terakhir di instruksi sistem (knowledge-graph/ai-grounding.ts,
 * keputusan pemilik 27 Nov 2026), terlepas dari toggle menu Knowledge Graph di Pengaturan. Pengecualiannya hanya pemanggil
 * yang prompt-nya sudah memuat konteks graf lengkap (knowledgeGraph: 'included').
 *
 * Lewat Interactions API seperti proyek web, bukan models.generateContent: 26 Nov 2026 generateContent ke
 * gemini-4-hydrogen dengan thinkingLevel XHIGH baru menjawab 503 "high demand" setelah 123 detik, sedangkan
 * Interactions API selesai dalam 9,6 detik. Interactions API tidak menerima temperature untuk model berpikir, jadi
 * pemanggil tidak lagi mengirimnya.
 */
const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
type ThinkingLevel = (typeof THINKING_LEVELS)[number];
/** Token berpikir ikut dihitung dalam batas keluaran; di bawah angka ini jawaban JSON panjang terpotong. */
const MIN_OUTPUT_TOKENS = 16_384;

export type AiConfig = { apiKey: string; model: string; thinkingLevel: ThinkingLevel };

const isThinkingLevel = (value: string): value is ThinkingLevel => (THINKING_LEVELS as readonly string[]).includes(value);

export function aiConfig(env: Readonly<Record<string, string | undefined>> = process.env): AiConfig {
  const apiKey = env.GEMINI_API_KEY?.trim() ?? '';
  if (!apiKey) throw new Error('GEMINI_API_KEY belum diisi');
  const model = env.PRIMARY_MODEL?.trim() ?? '';
  if (!model) throw new Error('PRIMARY_MODEL belum diisi; tidak ada model cadangan');
  const level = env.PRIMARY_THINKING_LEVEL?.trim().toLowerCase() ?? '';
  if (!isThinkingLevel(level)) {
    throw new Error(`PRIMARY_THINKING_LEVEL wajib salah satu dari ${THINKING_LEVELS.join(', ')}`);
  }
  return { apiKey, model, thinkingLevel: level };
}

/** Nama model yang benar-benar dipakai, untuk dicatat di metadata hasil. */
export const model = () => aiConfig().model;
const MAX_TEXT = 8000;
/**
 * Di bawah ini sumbernya benar-benar tipis. Dulu 300 dan itu terlalu tinggi:
 * diukur pada 57 artikel yang berhasil dibaca, medianya 388 kata dan kuartil
 * bawahnya 329 — jadi 300 memberi label pada 19% artikel yang sehat-sehat saja.
 * Yang memicu penyelidikan: berita SatelitNews 272 kata, dua narasumber, angka
 * lengkap, ringkasannya justru yang terbaik — tapi dilabeli "Sumber terbatas".
 * Pada 180 hanya 4% yang kena, dan itu memang artikel rintisan.
 *
 * Perlu diingat: targetKata() SUDAH menyusutkan target ringkasan sebanding
 * panjang sumbernya (272 kata → target 109-136, rasio 2,0x — sama sehatnya
 * dengan sumber 300 kata). Jadi label ini bukan pengaman kualitas ringkasan,
 * cuma pemberi tahu bahwa bahannya sedikit.
 */
const MIN_KATA_SUMBER = 180;

export type ArtikelUntukRingkas = { title: string; sourceName: string; fullText: string };

export type SummaryResult = {
  summary: string | null;
  error?: string;                // mentah, untuk log — JANGAN ditampilkan ke staf
  pesanUser?: string;            // sudah aman ditampilkan apa adanya
  targetKata: [number, number];  // target yang dikirim ke prompt, dihitung dari panjang artikel
  warnings: string[];            // 'artikel-pendek'
  dibuangSanitizer: string[];    // baris yang dipotong sanitizer — kalau terisi, aturan 6 gagal
};

const jumlahKata = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * Lapisan pengaman KEDUA setelah aturan 6 di prompt.
 * PDF referensi klien bocor kalimat "This translation preserves the original
 * meaning..." ke publikasi. Aturan di prompt saja terbukti tidak cukup.
 */
const POLA_BUANG = [
  'translation preserves',
  'ringkasan ini',
  'berikut adalah',
  'semoga membantu',
  'sebagai editor',
  'artikel di atas',
];

/**
 * Buang penanda markdown, sisakan teksnya.
 *
 * Flash-Lite memiringkan istilah asing sendiri (*booth*, *infinity pool*) padahal
 * tidak diminta. Template hanya meng-escape HTML, jadi tanda bintangnya bocor
 * mentah ke PDF.
 *
 * Syarat pasangan sengaja ketat supaya bintang yang memang bagian teks selamat:
 * penandanya harus mengapit teks tanpa spasi di sisi dalam ("2 * 3" dan "5*"
 * tidak tersentuh), dan isinya tidak boleh memuat baris baru.
 */
export function buangMarkdown(teks: string): string {
  return teks
    .replace(/\*\*(?!\s)([^*\n]*[^\s*])\*\*/g, '$1')   // **tebal**
    .replace(/(?<![*\w])\*(?!\s)([^*\n]*[^\s*])\*(?!\w)/g, '$1')
    .replace(/(?<![_\w])__(?!\s)([^_\n]*[^\s_])__(?!\w)/g, '$1')
    .replace(/(?<![_\w])_(?!\s)([^_\n]*[^\s_])_(?!\w)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '');               // judul markdown
}

export function sanitize(teks: string): { bersih: string; dibuang: string[] } {
  const dibuang: string[] = [];
  const baris = teks.split('\n').filter((b) => {
    const l = b.toLowerCase();
    if (POLA_BUANG.some((p) => l.includes(p))) { dibuang.push(b.trim()); return false; }
    return true;
  });
  return {
    bersih: buangMarkdown(baris.join('\n')).replace(/\n{3,}/g, '\n\n').trim(),
    dibuang,
  };
}

/**
 * Target 40-50% dari panjang artikel, dibatasi 60-180 kata.
 * Rentang dijaga minimal 20 kata supaya promptnya tidak jadi perintah mustahil.
 */
export function targetKata(kataSumber: number): [number, number] {
  const jepit = (n: number) => Math.min(180, Math.max(60, Math.round(n)));
  let lo = jepit(kataSumber * 0.4);
  let hi = jepit(kataSumber * 0.5);
  if (hi - lo < 20) hi = Math.min(180, lo + 20);
  if (hi - lo < 20) lo = Math.max(60, hi - 20);
  return [lo, hi];
}

function buatPrompt(a: ArtikelUntukRingkas, [lo, hi]: [number, number]): string {
  return `Kamu adalah editor newsletter internal Sanghyang Resort (Anyer, Banten).

Ringkas artikel berita berikut untuk newsletter internal.

ATURAN KERAS:
1. Tulis ulang sepenuhnya dengan kalimatmu sendiri. DILARANG menyalin
   kalimat utuh dari artikel asli.
   DILARANG memulai ringkasan dengan kalimat pembuka artikel asli —
   mulailah dari fakta yang menurutmu paling penting, bukan dari
   urutan artikel.
   Kalau satu rangkaian lebih dari 10 kata sama persis dengan artikel
   asli, susun ulang kalimat itu.
2. Panjang: ${lo}-${hi} kata, dibagi jadi 2-4 paragraf pendek.
3. Bahasa Indonesia formal-jurnalistik. Netral, tanpa opini.
4. Pertahankan fakta penting: nama orang, jabatan, angka, tanggal,
   nama tempat, nama institusi.
   Nama orang, jabatan resmi, nama institusi, nama produk, dan istilah
   teknis boleh ditulis persis seperti aslinya — itu bukan penyalinan.
5. Kutipan langsung boleh MAKSIMAL satu kalimat pendek.
6. JANGAN tulis pengantar, penutup, atau komentar tentang hasil
   ringkasanmu. Keluarkan HANYA teks ringkasan.
7. Pastikan ejaan nama institusi benar
   (contoh: "Satuan Polisi Pamong Praja (Satpol PP)").
8. JANGAN menambahkan informasi, penilaian, atau kalimat pemanis yang
   tidak ada di artikel asli. Kalau artikelnya pendek, ringkasannya
   juga pendek. Lebih baik singkat daripada mengarang.
   JANGAN menyimpulkan atau melengkapi informasi yang tidak tertulis di
   artikel. Kalau sumber hanya menulis "Minggu", tulis "Minggu" — jangan
   tambahkan tanggalnya. Kalau sumber tidak menyebut angka, jangan
   menghitungnya sendiri.
   JANGAN memperluas cakupan pernyataan sumber. Kalau sumber menulis
   "setiap tipe kamar", jangan tulis "seluruh kamar"; kalau sumber
   menulis "sebagian", jangan tulis "semua". Pertahankan persis sekuat
   apa yang sumber nyatakan, tidak lebih.

JUDUL: ${a.title}
SUMBER: ${a.sourceName}
ARTIKEL:
${a.fullText.slice(0, MAX_TEXT)}`;
}

type BagianMasukan = { text?: string; inlineData?: { data?: string; mimeType?: string } };

/** Bentuk permintaan para pemanggil: teks, atau satu pesan berisi teks dan gambar base64. Model tidak bisa dipilih di sini. */
export type GenerateParams = {
  contents: string | { role?: string; parts?: BagianMasukan[] }[];
  config?: { responseMimeType?: string; maxOutputTokens?: number; systemInstruction?: string; abortSignal?: AbortSignal };
  /** "included": prompt pemanggil sudah memuat konteks Knowledge Graph lengkap, jadi ringkasan graf tidak dikirim dua kali. */
  knowledgeGraph?: 'included';
};

type MasukanInteraction = { type: 'text'; text: string } | { type: 'image'; data: string; mime_type: string };
type InteractionRequest = {
  model: string;
  input: string | MasukanInteraction[];
  store: false;
  generation_config: { max_output_tokens: number; thinking_level: ThinkingLevel };
  response_format?: { type: 'text'; mime_type: string };
  system_instruction?: string;
};
type InteractionOptions = { retries: { strategy: 'none' }; fetch_options?: { signal: AbortSignal } };

function keMasukan(part: BagianMasukan): MasukanInteraction {
  if (typeof part.text === 'string') return { type: 'text', text: part.text };
  if (part.inlineData?.data && part.inlineData.mimeType) {
    return { type: 'image', data: part.inlineData.data, mime_type: part.inlineData.mimeType };
  }
  throw new Error('Bagian masukan AI tidak dikenal: hanya teks dan gambar inlineData yang didukung');
}

/** Terjemahkan permintaan ke Interactions API. store false: interaksi tidak disimpan Google, sama seperti proyek web. */
export function buildInteraction(params: GenerateParams, config: AiConfig): { request: InteractionRequest; options: InteractionOptions } {
  const request: InteractionRequest = {
    model: config.model,
    input: typeof params.contents === 'string' ? params.contents : params.contents.flatMap((c) => c.parts ?? []).map(keMasukan),
    store: false,
    generation_config: {
      max_output_tokens: Math.max(params.config?.maxOutputTokens ?? 0, MIN_OUTPUT_TOKENS),
      thinking_level: config.thinkingLevel,
    },
  };
  // Interactions API menolak response_mime_type tanpa response_format ("responseFormat must be set"), jadi
  // keluaran JSON diminta lewat response_format seperti proyek web.
  if (params.config?.responseMimeType) request.response_format = { type: 'text', mime_type: params.config.responseMimeType };
  if (params.config?.systemInstruction) request.system_instruction = params.config.systemInstruction;
  // Coba ulang SDK dimatikan: kebijakan menunggu ada di generateWithRetry supaya tidak berlipat.
  const options: InteractionOptions = { retries: { strategy: 'none' } };
  if (params.config?.abortSignal) options.fetch_options = { signal: params.config.abortSignal };
  return { request, options };
}

/** Hasil yang dibaca pemanggil; finishReason dipetakan dari status interaksi supaya pemeriksa jawaban terpotong tetap jalan. */
export type GenerateResult = { text: string; candidates: { finishReason: string | undefined }[]; status: string | null; totalTokens: number | null };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function readInteraction(raw: unknown): GenerateResult {
  const r = isRecord(raw) ? raw : {};
  const status = typeof r.status === 'string' ? r.status : null;
  // output_text ditambahkan SDK; tanpa itu teks diambil dari langkah model_output, bukan dari langkah thought.
  const potongan = (Array.isArray(r.steps) ? r.steps : [])
    .filter(isRecord)
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => (Array.isArray(s.content) ? s.content : []))
    .filter(isRecord)
    .flatMap((c) => (c.type === 'text' && typeof c.text === 'string' ? [c.text] : []));
  const text = typeof r.output_text === 'string' ? r.output_text : potongan.join('');
  const finishReason = status === 'completed' ? 'STOP' : status === 'incomplete' ? 'MAX_TOKENS' : status?.toUpperCase();
  const usage = isRecord(r.usage) ? r.usage : {};
  return { text, candidates: [{ finishReason }], status, totalTokens: typeof usage.total_tokens === 'number' ? usage.total_tokens : null };
}

let klien: { key: string; api: GoogleGenAI['interactions'] } | null = null;
function interactions(apiKey: string): GoogleGenAI['interactions'] {
  if (klien?.key !== apiKey) klien = { key: apiKey, api: new GoogleGenAI({ apiKey }).interactions };
  return klien.api;
}

/**
 * Berapa lama harus menunggu sebelum coba lagi: angka retryDelay dari Google ("retryDelay": "8s" atau
 * "retry in 39.5s"). Batas per menit pulih paling lama dalam 60 detik, jadi tunggu sampai 65 detik dihormati
 * penuh. Tanpa angka dari Google: 2 detik (5 detik untuk 503) berlipat per percobaan.
 */
export function jedaDari(pesan: string, percobaan: number, acak: () => number = Math.random): number {
  const m = pesan.match(/retry(?:Delay"?\s*:\s*"|\s+in\s+)(\d+(?:\.\d+)?)s/i);
  // 503 "high demand" biasanya reda dalam belasan detik; 2 dan 4 detik terbukti tidak cukup (galat 13 Nov 2026).
  // Hindari cocok palsu pada fragmen URL seperti "#project-unavailable" di galat 403.
  const dasar = /\b503\b|(?<![#/\w-])UNAVAILABLE(?![\w-])|high demand|overloaded/i.test(pesan) ? 5000 : 2000;
  const saran = m ? Math.ceil(Number(m[1]) * 1000) + 500 : dasar * 2 ** percobaan;
  // Jitter supaya beberapa proses yang gagal bersamaan tidak mencoba ulang pada detik yang sama.
  return Math.min(saran + Math.round(acak() * 1000), 65_000);
}

const STATUS_GAGAL = new Set(['failed', 'cancelled', 'budget_exceeded']);
/**
 * Kuota harian: generateContent menulis "GenerateRequestsPerDay", Interactions API menulis "20 requests per day on
 * Free Tier" (26 Nov 2026). Keduanya baru pulih tengah malam Pacific, jadi menunggu di dalam permintaan sia-sia.
 */
const KUOTA_HARIAN = /per\s*day|perday|daily/i;
const BILLING_BLOCK_RE =
  /free tier is not available|set up billing|upgrade to the paid tier|free_tier_[a-z_]+[\s\S]*limit:\s*0\b/i;
const AUTH_BLOCK_RE =
  /PERMISSION_DENIED|UNAUTHENTICATED|API_KEY_INVALID|API key not valid|API key expired|\bHTTP\s+(?:401|403)\b|^\s*(?:401|403)\b|\b(?:401\s+Unauthorized|403\s+Forbidden)\b|\b403\b[\s\S]*permission_denied/i;
const MODEL_NOT_FOUND_RE =
  /\bmodels\/[^\s]+\s+(?:is\s+)?not\s+found\b|\bmodel\b[\s\S]*\bnot\s+found\b|\bnot_found\b[\s\S]*\bmodel\b/i;
const NON_RETRYABLE_4XX_RE =
  /\bHTTP\s+(?:400|401|403|404|422)\b|^\s*(?:400|401|403|404|422)\b|\b(?:401\s+Unauthorized|403\s+Forbidden)\b|PERMISSION_DENIED|UNAUTHENTICATED|INVALID_ARGUMENT|API_KEY_INVALID|API key not valid|API key expired|free tier is not available|set up billing|upgrade to the paid tier|free_tier_[a-z_]+[\s\S]*limit:\s*0\b/i;
const TRANSIENT_AI_RE =
  /\bHTTP\s+(?:429|503)\b|\b(?:429|503)\b|(?<![#/\w-])UNAVAILABLE(?![\w-])|RESOURCE_EXHAUSTED|high demand|overloaded/i;

/**
 * Galat bertipe ketika layanan AI terblokir permanen (403 billing/permission, 401 kunci tidak sah, atau kuota harian
 * habis) dan circuit breaker proses langsung menolak panggilan berikutnya tanpa memukul upstream berulang kali.
 */
export class AiServiceUnavailableError extends Error {
  readonly status: number | null;
  readonly permanent = true;

  constructor(message: string, options?: { status?: number | null; cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AiServiceUnavailableError';
    this.status = options?.status ?? null;
  }
}

function readNumericStatus(obj: Record<string, unknown>): number | null {
  if (typeof obj.status === 'number' && Number.isFinite(obj.status)) return obj.status;
  if (typeof obj.statusCode === 'number' && Number.isFinite(obj.statusCode)) return obj.statusCode;
  if (isRecord(obj.error) && typeof obj.error.code === 'number' && Number.isFinite(obj.error.code)) {
    return obj.error.code;
  }
  return null;
}

export function extractHttpStatus(e: unknown): number | null {
  if (!isRecord(e)) return null;
  const direct = readNumericStatus(e);
  if (direct !== null) return direct;
  if (isRecord(e.cause)) {
    const nested = readNumericStatus(e.cause);
    if (nested !== null) return nested;
  }
  return null;
}

function detailGalat(e: unknown): string {
  const r = isRecord(e) ? e : {};
  const httpStatus = extractHttpStatus(e);
  const status = httpStatus !== null ? ` HTTP ${httpStatus}` : '';
  const baseMsg = e instanceof Error ? e.message : String(e);
  const isi = r.error === undefined ? '' : ` ${JSON.stringify(r.error)}`;
  const body =
    typeof r.body === 'string' && r.body.trim() && !baseMsg.includes(r.body.slice(0, 60))
      ? ` ${r.body.slice(0, 500)}`
      : '';
  return `${baseMsg}${status}${isi}${body}`;
}

export function isNonRetryableAiError(e: unknown, pesan = detailGalat(e)): boolean {
  if (e instanceof AiServiceUnavailableError) return true;
  const status = extractHttpStatus(e);
  if (status !== null && status >= 400 && status < 500 && status !== 429) return true;
  return NON_RETRYABLE_4XX_RE.test(pesan);
}

/**
 * True untuk galat permanen tingkat akun/proyek (403 free tier/billing/permission, 401 kunci tidak sah, atau kuota
 * harian habis) yang pasti gagal pada panggilan berikutnya dengan kunci dan model yang sama. HTTP 400 (masukan satu
 * prompt rusak) sengaja tidak dianggap permanen tingkat proses.
 */
export function isPermanentAiError(e: unknown, pesan = detailGalat(e)): boolean {
  if (e instanceof AiServiceUnavailableError) return true;
  const status = extractHttpStatus(e);
  if (status === 401 || status === 403 || status === 404) return true;
  if (BILLING_BLOCK_RE.test(pesan) || AUTH_BLOCK_RE.test(pesan) || MODEL_NOT_FOUND_RE.test(pesan)) return true;
  if (KUOTA_HARIAN.test(pesan) && /429|RESOURCE_EXHAUSTED|quota|rate limit|jatah harian/i.test(pesan)) return true;
  return false;
}

/**
 * Membungkus galat permanen yang berasal langsung dari pemanggilan layanan AI (403/401/404 model/billing/kuota harian)
 * menjadi `AiServiceUnavailableError` berbahasa Indonesia. Hanya dipanggil pada blok catch khusus pemanggilan AI
 * agar HTTP 403/404 dari situs web atau CDN pihak ketiga tidak pernah disalahartikan sebagai blokir AI.
 */
export function toPermanentAiError(error: unknown): AiServiceUnavailableError | null {
  if (error instanceof AiServiceUnavailableError) return error;
  if (!isPermanentAiError(error)) return null;
  const cleanMsg =
    pesanGalatAi(error) ??
    'Layanan analisis otomatis menolak permintaan secara permanen. Periksa penagihan atau kunci API.';
  return new AiServiceUnavailableError(cleanMsg, {
    status: extractHttpStatus(error),
    cause: error,
  });
}

const PERMANENT_BLOCK_TTL_MS = 5 * 60 * 1000;
const aiCircuitBreakers = new Map<string, { until: number; status: number | null; reason: string }>();

function breakerKey(config: AiConfig): string {
  return createHash('sha256').update(`${config.apiKey}\0${config.model}`).digest('hex');
}

export function resetAiCircuitBreaker(): void {
  aiCircuitBreakers.clear();
}

/** Alasan blokir permanen aktif untuk konfigurasi AI saat ini (null bila sehat atau TTL 5 menit sudah lewat). */
export function getAiCircuitBreakerReason(
  env: Readonly<Record<string, string | undefined>> = process.env,
  now: () => number = Date.now,
): string | null {
  let config: AiConfig;
  try {
    config = aiConfig(env);
  } catch {
    return null;
  }
  const key = breakerKey(config);
  const entry = aiCircuitBreakers.get(key);
  if (!entry) return null;
  if (now() >= entry.until) {
    aiCircuitBreakers.delete(key);
    return null;
  }
  return entry.reason;
}

type GenerateDeps = {
  create?: (request: InteractionRequest, options: InteractionOptions) => Promise<unknown>;
  sleep?: (ms: number) => Promise<void>;
  env?: Readonly<Record<string, string | undefined>>;
  tries?: number;
  /** Ringkasan Knowledge Graph untuk instruksi sistem; bawaannya dibangun dari graf 30 hari terakhir. */
  grounding?: () => Promise<string>;
  /** Aktifkan circuit breaker proses (bawaan aktif untuk panggilan live tanpa stub `create`). */
  useCircuitBreaker?: boolean;
  /** Jam deterministik untuk uji TTL circuit breaker. */
  now?: () => number;
};

// Impor dinamis: modul graf membaca basis data dan mengimpor modul pasar yang juga memanggil AI lewat berkas ini.
const knowledgeGraphGrounding = async () => (await import('./knowledge-graph/ai-grounding')).knowledgeGraphGrounding();

const DEFAULT_ATTEMPT_TIMEOUT_MS = 90_000;

/**
 * Satu panggilan AI dengan model PRIMARY_MODEL dan penalaran sesuai env. Kena batas per menit (429) atau server sibuk
 * (503): tunggu sesuai retryDelay lalu coba lagi dengan model yang sama. Kuota harian habis, 403/401 permanen, atau
 * galat permintaan langsung dilempar tanpa retry; tidak ada model lain yang dicoba.
 */
export async function generateWithRetry(params: GenerateParams, deps: GenerateDeps = {}): Promise<GenerateResult> {
  const config = aiConfig(deps.env);
  const useBreaker = deps.useCircuitBreaker ?? !deps.create;
  const now = deps.now ?? Date.now;
  const bKey = useBreaker ? breakerKey(config) : '';

  if (useBreaker) {
    const blocked = aiCircuitBreakers.get(bKey);
    if (blocked) {
      if (now() < blocked.until) {
        throw new AiServiceUnavailableError(blocked.reason, { status: blocked.status });
      }
      aiCircuitBreakers.delete(bKey);
    }
  }

  // Semua panggilan AI membawa ringkasan Knowledge Graph (keputusan pemilik 27 Nov 2026). Graf yang gagal dibangun membuat
  // panggilan ini gagal juga, bukan berjalan tanpa graf.
  const grounding = params.knowledgeGraph === 'included' ? null : await (deps.grounding ?? knowledgeGraphGrounding)();
  const systemInstruction = [grounding, params.config?.systemInstruction].filter(Boolean).join('\n\n') || undefined;
  const { request, options } = buildInteraction({ ...params, config: { ...params.config, systemInstruction } }, config);
  const create =
    deps.create ??
    ((req: InteractionRequest, opt: InteractionOptions) =>
      interactions(config.apiKey).create(req as Parameters<GoogleGenAI['interactions']['create']>[0], opt));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = deps.tries ?? 4;
  let timeoutRetries = 0;
  for (let i = 0; ; i++) {
    const attemptOptions: InteractionOptions =
      options.fetch_options?.signal || deps.create
        ? options
        : { ...options, fetch_options: { signal: AbortSignal.timeout(DEFAULT_ATTEMPT_TIMEOUT_MS) } };
    try {
      const hasil = readInteraction(await create(request, attemptOptions));
      if (hasil.status && STATUS_GAGAL.has(hasil.status)) throw new Error(`Jawaban AI berstatus ${hasil.status}`);
      return hasil;
    } catch (e) {
      const pesan = detailGalat(e);
      const callerAborted = Boolean(options.fetch_options?.signal?.aborted);
      const isInternalTimeout =
        !callerAborted &&
        ((e instanceof Error && (e.name === 'TimeoutError' || e.name === 'RequestTimeoutError')) ||
          /aborted due to timeout|ETIMEDOUT/i.test(pesan));
      if (isInternalTimeout && timeoutRetries < 1 && i + 1 < tries) {
        timeoutRetries++;
        await sleep(jedaDari('503', i));
        continue;
      }
      const status = extractHttpStatus(e);
      const nonRetryable = isNonRetryableAiError(e, pesan);
      const bisaDitunggu = !nonRetryable && (status === 429 || status === 503 || TRANSIENT_AI_RE.test(pesan));
      if (i + 1 >= tries || KUOTA_HARIAN.test(pesan) || !bisaDitunggu) {
        if (useBreaker && isPermanentAiError(e, pesan)) {
          aiCircuitBreakers.set(bKey, {
            until: now() + PERMANENT_BLOCK_TTL_MS,
            status,
            reason:
              pesanGalatAi(pesan) ??
              'Layanan analisis otomatis menolak permintaan secara permanen. Periksa penagihan atau kunci API.',
          });
        }
        throw e;
      }
      await sleep(jedaDari(pesan, i));
    }
  }
}

/**
 * Terjemahan galat kuota untuk staf. Membedakan per-menit dari per-hari itu
 * wajib: jatah harian baru pulih tengah malam Pacific, jadi staf yang disuruh
 * "tunggu sebentar" akan menunggu sia-sia berjam-jam.
 *
 * Google mengirim retryDelay ~54 detik untuk kuota HARIAN sekalipun — angka itu
 * menyesatkan, jadi jangan diteruskan. quotaId yang dipercaya.
 * Mengembalikan undefined kalau galatnya bukan soal kuota; pesan mentah tidak
 * pernah boleh sampai ke staf.
 */
export function pesanKuota(galat: string): string | undefined {
  if (!/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(galat)) return undefined;
  return KUOTA_HARIAN.test(galat)
    ? 'Jatah harian AI sudah habis. Coba lagi besok siang.'
    : 'Layanan ringkasan sedang sibuk, tunggu sebentar lalu coba lagi.';
}

/**
 * Terjemahan galat layanan AI yang aman ditampilkan ke staf, heartbeat, dan log operasional:
 * menerjemahkan batas kuota, penolakan proyek/penagihan (403 free tier), serta kunci API tidak sah (401/403)
 * tanpa pernah membocorkan nama mesin AI maupun tautan penagihan internal penyedia.
 */
export function pesanGalatAi(galat: unknown): string | undefined {
  if (galat instanceof AiServiceUnavailableError) return galat.message;
  const status = typeof galat === 'string' ? null : extractHttpStatus(galat);
  const teks = typeof galat === 'string' ? galat : detailGalat(galat);
  if (BILLING_BLOCK_RE.test(teks)) {
    return 'Layanan analisis otomatis menolak proyek API saat ini (paket gratis tidak tersedia; aktifkan penagihan atau ganti kunci API).';
  }
  const kuota = pesanKuota(teks);
  if (kuota) return kuota;
  if (status === 401 || status === 403 || AUTH_BLOCK_RE.test(teks)) {
    return 'Akses layanan analisis otomatis ditolak (kunci API tidak berlaku atau tidak memiliki izin).';
  }
  if (status === 404 || MODEL_NOT_FOUND_RE.test(teks)) {
    return 'Model layanan analisis otomatis tidak ditemukan. Periksa konfigurasi model.';
  }
  return undefined;
}

/** Tidak pernah melempar — kalau gagal, user tulis ringkasannya sendiri. */
export async function summarizeOne(a: ArtikelUntukRingkas): Promise<SummaryResult> {
  const kata = jumlahKata(a.fullText.slice(0, MAX_TEXT));
  const target = targetKata(kata);
  const warnings = kata < MIN_KATA_SUMBER ? ['artikel-pendek'] : [];
  const gagal = (error: string, rawError?: unknown): SummaryResult => ({
    summary: null,
    error,
    pesanUser: pesanGalatAi(rawError ?? error),
    targetKata: target,
    warnings,
    dibuangSanitizer: [],
  });

  try {
    const res = await generateWithRetry({ contents: buatPrompt(a, target) });
    const teks = res.text.trim();
    if (!teks) return gagal('jawaban kosong');

    const { bersih, dibuang } = sanitize(teks);
    return { summary: bersih || null, targetKata: target, warnings, dibuangSanitizer: dibuang };
  } catch (e) {
    const pesan = (e as Error).message ?? String(e);
    return gagal(pesan, e);
  }
}

/** Sekuensial — hormati limit RPM free tier. Volume normal ~5 panggilan per newsletter. */
export async function summarizeMany(list: ArtikelUntukRingkas[]): Promise<SummaryResult[]> {
  const out: SummaryResult[] = [];
  for (const a of list) out.push(await summarizeOne(a));
  return out;
}
