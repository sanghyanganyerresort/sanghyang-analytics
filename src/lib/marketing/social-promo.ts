/**
 * Audit Promo: perbandingan penjualan menu promo 7 hari sebelum tayang terhadap rentang promo tertulis
 * (atau 7 hari sejak tayang bila tidak ada tanggal akhir tertulis).
 */
import type { OutletChoice } from "./market-intelligence-types";
import { parsePromoDateRange } from "./outlet-promo-parse";
import { promoOutletKeys, tillOutlet } from "./promo-detect";

export type PromoVerdict = "NAIK" | "NAIK_TIPIS" | "TIDAK_NAIK" | "SEDIKIT" | "MENUNGGU_DATA";
export const PROMO_DAYS = 7;
/** Batas maksimum rentang evaluasi promo di grafik batang harian agar pembacaan tetap proporsional. */
export const MAX_PROMO_WINDOW_DAYS = 62;
/** Fewer portions than this over both windows together say nothing. */
export const MIN_PORTIONS = 10;
const CLEAR_RISE_PCT = 25;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export interface DailySalesItem {
  saleDate: string; // YYYY-MM-DD
  qty: number;
  amount: number;
}

export interface ComputePromoLiftOptions {
  /** Tanggal akhir periode promo tertulis/terdeteksi (YYYY-MM-DD inklusif). Bila kosong, memakai 7 hari sejak tayang. */
  promoEndDate?: string | null;
}

export interface PromoLift {
  beforeDays: number;
  afterDays: number;
  /** Jumlah hari kalender pada jendela promo yang ditargetkan (7 bila tanpa tanggal akhir tertulis). */
  afterTargetDays?: number;
  /** Tanggal akhir periode promo yang dipakai bila tertulis/terdeteksi (YYYY-MM-DD), null bila bawaan 7 hari. */
  promoEndDate?: string | null;
  beforeQty: number;
  afterQty: number;
  beforeAmount: number;
  afterAmount: number;
  /** Perubahan porsi (dinormalkan ke rata-rata harian saat durasi sebelum dan sesudah berbeda); null tanpa dasar. */
  qtyPct: number | null;
  verdict: PromoVerdict;
  reason: string;
  days: { date: string; after: boolean; isPost: boolean; hasData: boolean; qty: number; amount: number }[];
}

export interface PromoEventRecord {
  id: string;
  post_date: string;
  platform: string;
  outlet_name: string;
  promo_title: string;
  menu_keyword: string;
  post_url?: string | null;
  source_post_id?: string | null;
  notes?: string | null;
  /** Tanggal akhir periode promo (YYYY-MM-DD WIB) bila tertulis/terdeteksi dari takarir, tagar, catatan, atau teks gambar. */
  promo_end_date?: string | null;
}

export interface PromoAuditItem {
  event: PromoEventRecord;
  lift: PromoLift;
  menus: string[];
}

export function shiftDate(dateStr: string, dayOffset: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + dayOffset)).toISOString().slice(0, 10);
}

function inclusiveDays(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / DAY_MS) + 1;
}

/** Jumlah hari evaluasi sejak tayang: menghormati `promoEndDate` bila valid (>= postDate), atau 7 hari bawaan. */
export function promoWindowDays(postDate: string, promoEndDate?: string | null): number {
  if (promoEndDate && ISO_DAY_RE.test(promoEndDate) && ISO_DAY_RE.test(postDate) && promoEndDate >= postDate) {
    return Math.min(MAX_PROMO_WINDOW_DAYS, Math.max(1, inclusiveDays(postDate, promoEndDate)));
  }
  return PROMO_DAYS;
}

function splitCaptionSlideBlocks(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const lines = trimmed.split(/\r?\n/);
  const blocks: string[] = [];
  let buf: string[] = [];
  let sawHashtagLine = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const isHashtagLine = /^#\S+(?:\s+#\S+)*$/.test(line);
    if (sawHashtagLine && line && !isHashtagLine) {
      const joined = buf.join("\n").trim();
      if (joined) blocks.push(joined);
      buf = [rawLine];
      sawHashtagLine = false;
      continue;
    }
    buf.push(rawLine);
    if (isHashtagLine) sawHashtagLine = true;
  }
  const tail = buf.join("\n").trim();
  if (tail) blocks.push(tail);
  return blocks;
}

function matchRelevantSlideBlock(fullText: string, promoTitle: string, menuKeyword?: string): string {
  const blocks = splitCaptionSlideBlocks(fullText);
  if (blocks.length <= 1) return fullText;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const titleNeedle = norm(promoTitle).slice(0, 48);
  if (titleNeedle.length >= 10) {
    const hit = blocks.find((b) => norm(b).includes(titleNeedle));
    if (hit) return hit;
  }
  const kwNeedle = menuKeyword && menuKeyword !== "*" ? norm(menuKeyword) : "";
  if (kwNeedle.length >= 3) {
    const hit = blocks.find((b) => norm(b).includes(kwNeedle));
    if (hit) return hit;
  }
  return fullText;
}

/**
 * Menentukan tanggal akhir promo (YYYY-MM-DD WIB) dari field eksplisit, `notes`, `promo_title`,
 * atau teks sumber postingan tersimpan (takarir, tagar, maupun teks alternatif/OCR gambar).
 * Mengembalikan null bila tidak ada periode akhir yang tertulis.
 */
export function resolvePromoEndDate(
  event: Pick<PromoEventRecord, "post_date" | "promo_title" | "notes" | "promo_end_date"> & { menu_keyword?: string },
  extraSourceText?: string | null,
  explicitEndsAt?: string | null,
): string | null {
  const validAfterPost = (day: string | null | undefined): string | null =>
    day && ISO_DAY_RE.test(day) && (!ISO_DAY_RE.test(event.post_date) || day >= event.post_date) ? day : null;

  const direct = validAfterPost(event.promo_end_date) ?? validAfterPost(explicitEndsAt);
  if (direct) return direct;

  const inlineText = [event.promo_title, event.notes].filter((s): s is string => Boolean(s && s.trim())).join("\n");
  const fromInline = parsePromoDateRange(inlineText, event.post_date);
  const inlineEnd = validAfterPost(fromInline?.to);
  if (inlineEnd) return inlineEnd;

  if (extraSourceText?.trim()) {
    const relevantBlock = matchRelevantSlideBlock(extraSourceText, event.promo_title, event.menu_keyword);
    const fromBlock = parsePromoDateRange(relevantBlock, event.post_date);
    const blockEnd = validAfterPost(fromBlock?.to);
    if (blockEnd) return blockEnd;

    if (relevantBlock !== extraSourceText) {
      const fromWhole = parsePromoDateRange(extraSourceText, event.post_date);
      const wholeEnd = validAfterPost(fromWhole?.to);
      if (wholeEnd) return wholeEnd;
    }
  }

  return null;
}

/** A weighed dish is sold as "(Ons) X" plus "(0.1 Ons) X" for the tenths: ten tenths are one ons. */
export const portions = (description: string, qty: number): number => (/^\(0[.,]1\s*ons\)/i.test(description) ? qty / 10 : qty);

const num = (v: number) => v.toLocaleString("id-ID", { maximumFractionDigits: 1 });
const numRate = (v: number) => v.toLocaleString("id-ID", { maximumFractionDigits: v > 0 && v < 1 ? 2 : 1 });

export function computePromoLift(
  postDate: string,
  sales: DailySalesItem[],
  latestDataDate: string,
  options?: ComputePromoLiftOptions,
): PromoLift {
  const byDate = new Map<string, { qty: number; amount: number }>();
  for (const r of sales) {
    const x = byDate.get(r.saleDate) ?? { qty: 0, amount: 0 };
    byDate.set(r.saleDate, { qty: x.qty + r.qty, amount: x.amount + r.amount });
  }
  const hasValidEnd = Boolean(
    options?.promoEndDate && ISO_DAY_RE.test(options.promoEndDate) && ISO_DAY_RE.test(postDate) && options.promoEndDate >= postDate,
  );
  const afterTargetDays = promoWindowDays(postDate, hasValidEnd ? options?.promoEndDate : null);
  const effectiveEndDate = hasValidEnd ? shiftDate(postDate, afterTargetDays - 1) : null;

  const days: PromoLift["days"] = [];
  for (let o = -PROMO_DAYS; o < afterTargetDays; o++) {
    const date = shiftDate(postDate, o);
    days.push({ date, after: o >= 0, isPost: o === 0, hasData: date <= latestDataDate, ...(byDate.get(date) ?? { qty: 0, amount: 0 }) });
  }
  const sum = (after: boolean, k: "qty" | "amount") => days.filter((d) => d.after === after && d.hasData).reduce((t, d) => t + d[k], 0);
  const beforeDays = days.filter((d) => !d.after && d.hasData).length;
  const afterDays = days.filter((d) => d.after && d.hasData).length;
  const beforeQty = sum(false, "qty");
  const afterQty = sum(true, "qty");
  const full = afterDays === afterTargetDays;
  const beforeAvg = beforeDays > 0 ? beforeQty / beforeDays : 0;
  const afterAvg = afterDays > 0 ? afterQty / afterDays : 0;
  const qtyPct = full && beforeQty > 0 && beforeDays > 0 ? Math.round(((afterAvg - beforeAvg) / beforeAvg) * 100) : null;
  const differentDurations = afterTargetDays !== beforeDays && beforeDays > 0;

  let verdict: PromoVerdict;
  let reason: string;
  if (!full) {
    verdict = "MENUNGGU_DATA";
    reason = effectiveEndDate
      ? `Baru ${afterDays} dari ${afterTargetDays} hari periode promo yang datanya sudah masuk. Dinilai setelah lengkap.`
      : `Baru ${afterDays} dari ${PROMO_DAYS} hari sejak tayang yang datanya sudah masuk. Dinilai setelah lengkap.`;
  } else if (beforeQty + afterQty < MIN_PORTIONS) {
    verdict = "SEDIKIT";
    reason = `Penjualannya terlalu sedikit untuk dinilai (${num(beforeQty)} porsi sebelum, ${num(afterQty)} sesudah).`;
  } else if (qtyPct === null || qtyPct >= CLEAR_RISE_PCT) {
    verdict = "NAIK";
    reason = differentDurations
      ? `Rata-rata naik dari ${numRate(beforeAvg)} menjadi ${numRate(afterAvg)} porsi/hari${qtyPct === null ? "" : ` (+${qtyPct}%)`} (total ${num(beforeQty)} porsi dalam ${beforeDays} hari sebelum dibanding ${num(afterQty)} porsi dalam ${afterDays} hari promo). Belum tentu karena postingan: cek juga tamu rombongan dan hari libur.`
      : `Porsi naik dari ${num(beforeQty)} menjadi ${num(afterQty)}${qtyPct === null ? "" : ` (+${qtyPct}%)`}. Belum tentu karena postingan: cek juga tamu rombongan dan hari libur.`;
  } else if (qtyPct > 0) {
    verdict = "NAIK_TIPIS";
    reason = differentDurations
      ? `Rata-rata naik tipis dari ${numRate(beforeAvg)} menjadi ${numRate(afterAvg)} porsi/hari (+${qtyPct}%), masih bisa naik turun biasa (total ${num(beforeQty)} porsi sebelum dibanding ${num(afterQty)} porsi selama ${afterDays} hari promo).`
      : `Porsi naik tipis dari ${num(beforeQty)} menjadi ${num(afterQty)} (+${qtyPct}%), masih bisa naik turun biasa.`;
  } else {
    verdict = "TIDAK_NAIK";
    reason = differentDurations
      ? `Rata-rata tidak naik: ${numRate(beforeAvg)} menjadi ${numRate(afterAvg)} porsi/hari (${qtyPct}%, total ${num(beforeQty)} porsi sebelum dibanding ${num(afterQty)} porsi selama ${afterDays} hari promo).`
      : `Porsi tidak naik: ${num(beforeQty)} menjadi ${num(afterQty)} (${qtyPct}%).`;
  }
  return {
    beforeDays,
    afterDays,
    afterTargetDays,
    promoEndDate: effectiveEndDate,
    beforeQty,
    afterQty,
    beforeAmount: sum(false, "amount"),
    afterAmount: sum(true, "amount"),
    qtyPct,
    verdict,
    reason,
    days,
  };
}

/** Audits of one Marketing outlet tab ("all" = every audit). */
export function auditsForOutlet(audits: readonly PromoAuditItem[], outlet: OutletChoice): PromoAuditItem[] {
  return outlet === "all" ? [...audits] : audits.filter((a) => promoOutletKeys(a.event.outlet_name).includes(outlet));
}

/** Audits whose post went live between startDate and endDate (YYYY-MM-DD, both included). */
export function auditsInPeriod(audits: readonly PromoAuditItem[], startDate: string, endDate: string): PromoAuditItem[] {
  return audits.filter((a) => a.event.post_date >= startDate && a.event.post_date <= endDate);
}

function instagramShortcode(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = url.match(/instagram\.com\/(?:[A-Za-z0-9._]+\/)?(?:p|reel|tv)\/([A-Za-z0-9_-]+)/i);
  return m ? m[1] : null;
}

function wibIsoDayFromTimestamp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + 7 * 3_600_000).toISOString().slice(0, 10);
}

function extractStoredSourceText(row: { title?: string | null; description?: string | null }): string {
  const parts: string[] = [];
  const rawDesc = typeof row.description === "string" ? row.description.trim() : "";
  if (rawDesc.startsWith("{")) {
    try {
      const parsed = JSON.parse(rawDesc) as Record<string, unknown>;
      for (const key of ["caption", "imageAlt", "altText", "ocrText", "imageText"] as const) {
        const v = parsed[key];
        if (typeof v === "string" && v.trim()) parts.push(v.trim());
      }
    } catch {
      // ZERO-FALLBACK: deskripsi berawalan '{' yang bukan JSON valid dibaca sebagai teks biasa.
      parts.push(rawDesc);
    }
  } else if (rawDesc) {
    parts.push(rawDesc);
  }
  if (parts.length === 0 && typeof row.title === "string" && row.title.trim()) {
    parts.push(row.title.trim());
  }
  return parts.join("\n");
}

/** All audits that are not ignored, newest post first, measured against the till (batched query, zero N+1). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadPromoAudits(supabase: any, propertyId: string): Promise<{ audits: PromoAuditItem[]; problem: string | null; dataUntil: string | null }> {
  const [ev, last] = await Promise.all([
    supabase
      .from("social_promo_events")
      .select("id, post_date, platform, outlet_name, promo_title, menu_keyword, post_url, source_post_id, notes")
      .eq("property_id", propertyId)
      .eq("ignored", false)
      .order("post_date", { ascending: false }),
    supabase.from("weekly_sales_lines").select("sale_date").eq("property_id", propertyId).order("sale_date", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const dataUntil = (last.data?.sale_date as string | undefined) ?? null;
  if (ev.error || last.error) return { audits: [], problem: "Audit promo tidak bisa dibaca dari database.", dataUntil };

  const events = (ev.data ?? []) as PromoEventRecord[];
  if (events.length === 0) return { audits: [], problem: null, dataUntil };

  // Lengkapi periode dari arsip takarir/alt-text di CompetitorPromotion bila event lama belum menyimpan periode di notes.
  const sourceByCode = new Map<string, { text: string; endsAt: string | null }>();
  const sourceByUrl = new Map<string, { text: string; endsAt: string | null }>();
  const missingUrls = new Set<string>();
  const missingCodes = new Set<string>();
  for (const event of events) {
    if (resolvePromoEndDate(event)) continue;
    if (!event.post_url) continue;
    missingUrls.add(event.post_url);
    const code = instagramShortcode(event.post_url);
    if (code) missingCodes.add(code);
  }
  if (missingUrls.size > 0) {
    const orFilters: string[] = [];
    for (const code of missingCodes) {
      orFilters.push(`sourceUrl.ilike.%/p/${code}%`, `sourceUrl.ilike.%/reel/${code}%`);
    }
    for (const url of missingUrls) {
      if (!instagramShortcode(url) && /^https?:\/\//i.test(url)) {
        orFilters.push(`sourceUrl.eq.${url}`);
      }
    }
    if (orFilters.length > 0) {
      const { data: compRows, error: compErr } = await supabase
        .from("CompetitorPromotion")
        .select("sourceUrl, title, description, endsAt")
        .or(orFilters.join(","))
        .limit(100);
      // ZERO-FALLBACK: tabel CompetitorPromotion hanya terbuka bagi service_role (ADR-014); sesi tanpa kunci admin tetap memakai data event langsung.
      if (!compErr && Array.isArray(compRows)) {
        for (const row of compRows as Array<{ sourceUrl?: string | null; title?: string | null; description?: string | null; endsAt?: string | null }>) {
          const text = extractStoredSourceText(row);
          const endsAt = wibIsoDayFromTimestamp(row.endsAt);
          if (!text && !endsAt) continue;
          const entry = { text, endsAt };
          if (row.sourceUrl) sourceByUrl.set(row.sourceUrl, entry);
          const code = instagramShortcode(row.sourceUrl);
          if (code && !sourceByCode.has(code)) sourceByCode.set(code, entry);
        }
      }
    }
  }

  const ranges = events.map((event) => {
    const code = instagramShortcode(event.post_url);
    const source = (event.post_url ? sourceByUrl.get(event.post_url) : undefined) ?? (code ? sourceByCode.get(code) : undefined);
    const promoEndDate = resolvePromoEndDate(event, source?.text, source?.endsAt);
    const targetDays = promoWindowDays(event.post_date, promoEndDate);
    return {
      event: promoEndDate ? { ...event, promo_end_date: promoEndDate } : event,
      promoEndDate,
      till: tillOutlet(event.outlet_name),
      fromDate: shiftDate(event.post_date, -PROMO_DAYS),
      toDate: shiftDate(event.post_date, targetDays),
      kwLower: event.menu_keyword === "*" ? "*" : event.menu_keyword.replace(/[%_\\]/g, "").toLowerCase(),
    };
  });
  const tills = [...new Set(ranges.map((r) => r.till))];
  const minFrom = ranges.reduce((min, r) => (r.fromDate < min ? r.fromDate : min), ranges[0].fromDate);
  const maxTo = ranges.reduce((max, r) => (r.toDate > max ? r.toDate : max), ranges[0].toDate);

  type RawLine = { sale_date: string; outlet_name: string; qty: number; sales_amount: number; description: string };
  let problem: string | null = null;
  const allLines: RawLine[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("weekly_sales_lines")
      .select("sale_date, outlet_name, qty, sales_amount, description")
      .eq("property_id", propertyId)
      .in("outlet_name", tills)
      .neq("source", "fo")
      .gte("sale_date", minFrom)
      .lt("sale_date", maxTo)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) {
      problem = "Sebagian penjualan kasir tidak bisa dibaca.";
      break;
    }
    const batch = (data ?? []) as RawLine[];
    allLines.push(...batch);
    if (batch.length < PAGE) break;
  }

  const linesByOutlet = new Map<string, Array<RawLine & { descLower: string }>>();
  for (const l of allLines) {
    const arr = linesByOutlet.get(l.outlet_name) ?? [];
    arr.push({ ...l, descLower: l.description.toLowerCase() });
    linesByOutlet.set(l.outlet_name, arr);
  }

  const audits: PromoAuditItem[] = ranges.map(({ event, promoEndDate, till, fromDate, toDate, kwLower }) => {
    const outletLines = linesByOutlet.get(till) ?? [];
    const lines = outletLines.filter(
      (l) => l.sale_date >= fromDate && l.sale_date < toDate && (kwLower === "*" || l.descLower.includes(kwLower)),
    );
    const sales = lines.map((l) => ({
      saleDate: l.sale_date,
      qty: portions(l.description, Number(l.qty || 0)),
      amount: Number(l.sales_amount || 0),
    }));
    return {
      event,
      lift: computePromoLift(event.post_date, sales, dataUntil ?? "", { promoEndDate }),
      menus: [...new Set(lines.map((l) => l.description.replace(/^\(0[.,]1\s*ons\)/i, "(Ons)")))],
    };
  });
  return { audits, problem, dataUntil };
}
