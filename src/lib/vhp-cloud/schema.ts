import crypto from "node:crypto";
import { z } from "zod";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isoDateSchema = z
  .string()
  .regex(ISO_DATE_RE, "Format tanggal wajib YYYY-MM-DD.")
  .refine((v) => {
    const parsed = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === v;
  }, "Tanggal kalender tidak valid.");

const finiteNumber = z.number().finite();

export const foTurnoverArticleSchema = z.object({
  art_no: z.union([z.number().int(), z.string().min(1)]),
  description: z.string().min(1),
  day_net: finiteNumber.optional().default(0),
  day_gross: finiteNumber.optional().default(0),
  mtd_net: finiteNumber.optional().default(0),
  mtd_gross: finiteNumber,
});

export const foTurnoverDepartmentSchema = z.object({
  dept_no: z.union([z.number().int(), z.string().min(1)]),
  name: z.string().min(1),
  day_net: finiteNumber.optional().default(0),
  day_gross: finiteNumber.optional().default(0),
  mtd_net: finiteNumber.optional().default(0),
  mtd_gross: finiteNumber,
  articles: z.array(foTurnoverArticleSchema).optional().default([]),
});

export const foTurnoverGrandTotalSchema = z.object({
  day_net: finiteNumber.optional().default(0),
  day_gross: finiteNumber.optional().default(0),
  mtd_net: finiteNumber.optional().default(0),
  mtd_gross: finiteNumber,
});

export const foTurnoverStreamSchema = z.object({
  report_date: isoDateSchema,
  grand_total_turnover: foTurnoverGrandTotalSchema.nullable().optional(),
  departments_turnover: z.array(foTurnoverDepartmentSchema).min(1),
  finance_recapitulation: z.record(z.string(), z.unknown()).optional(),
  segments_ytd: z.array(z.record(z.string(), z.unknown())).optional(),
});

export const posJournalItemSchema = z.object({
  tx_date: isoDateSchema,
  dept_no: z.number().int().optional(),
  department: z.string().min(1),
  room_no: z.string().optional().default(""),
  table_no: z.string().optional().default(""),
  bill_no: z.string().optional().default(""),
  art_no: z.union([z.string(), z.number().int()]).transform((v) => String(v).trim()),
  qty: finiteNumber,
  description: z.string(),
  amount: finiteNumber,
  tx_time: z.string().optional(),
  operator_id: z.string().optional(),
  category: z.string().nullable().optional(),
});

export const posJournalStreamSchema = z.object({
  date_from: isoDateSchema,
  date_to: isoDateSchema,
  items: z.array(posJournalItemSchema),
  cancellations: z.array(posJournalItemSchema).optional().default([]),
  summary: z.record(z.string(), z.unknown()).optional(),
});

export const foJournalItemSchema = z.object({
  tx_date: isoDateSchema,
  dept_no: z.number().int().optional(),
  department: z.string().min(1),
  room_no: z.string().optional().default(""),
  bill_no: z.string().optional().default(""),
  art_no: z.union([z.string(), z.number().int()]).transform((v) => String(v).trim()),
  qty: finiteNumber,
  description: z.string(),
  amount: finiteNumber,
  tx_time: z.string().optional(),
  operator_id: z.string().optional(),
  segment: z.string().nullable().optional(),
});

export const foJournalStreamSchema = z.object({
  date_from: isoDateSchema,
  date_to: isoDateSchema,
  items: z.array(foJournalItemSchema),
  cancellations: z.array(foJournalItemSchema).optional().default([]),
  summary: z.record(z.string(), z.unknown()).optional(),
});

export const receivingItemSchema = z.object({
  receive_date: isoDateSchema,
  store_no: z
    .union([z.string(), z.number().int()])
    .transform((v) => String(v).trim())
    .optional(),
  art_no: z.union([z.string(), z.number().int()]).transform((v) => String(v).trim()),
  description: z.string().min(1),
  unit: z.string().optional().default("PCS"),
  unit_price: finiteNumber.optional(),
  qty: finiteNumber.optional().default(1),
  value: finiteNumber,
  doc_no: z.string().optional(),
  delivery_note: z.string().optional(),
  supplier_name: z.string().min(1),
  main_group: z.string().optional(),
  gl_account: z.string().optional(),
  gl_jnr: z.number().int().optional(),
  rcv_kind: z.enum(["INVENTORY", "FIXED_ASSET", "GL_FALLBACK"]).optional().default("INVENTORY"),
  qty_is_physical: z.boolean().optional(),
});

export const receivingStreamSchema = z.object({
  date_from: isoDateSchema.nullable().optional(),
  date_to: isoDateSchema.nullable().optional(),
  items: z.array(receivingItemSchema),
  summary: z
    .object({
      journal_count: z.number().int().nonnegative().optional(),
      line_count: z.number().int().nonnegative().optional(),
      matched_inventory: z.number().int().nonnegative().optional(),
      matched_fixed_asset: z.number().int().nonnegative().optional(),
      fallback_gl_articles: z.number().int().nonnegative().optional(),
      total_debit: finiteNumber.optional(),
      total_credit: finiteNumber.optional(),
      reconciled: z.boolean().optional(),
      receiving_source: z.enum(["rcv_to_gl", "hybrid", "live_stock_in"]).optional(),
      gl_posted: z.boolean().optional(),
      gl_inventory_rows: z.number().int().nonnegative().optional(),
      live_inventory_rows: z.number().int().nonnegative().optional(),
      gl_max_date: isoDateSchema.nullable().optional(),
      full_period_covered: z.boolean().optional(),
      qty_is_physical: z.boolean().optional(),
    })
    .optional(),
});

/** Stream ekspansi okupansi: mewajibkan pii_masked = true sesuai UU PDP. */
export const occupancyStreamSchema = z.object({
  pii_masked: z.literal(true, {
    error: "Stream occupancy wajib menyamarkan PII tamu (pii_masked=true) sesuai UU PDP.",
  }),
  business_date: isoDateSchema,
  summary: z.object({
    total_rooms_registered: z.number().int().nonnegative(),
    sleeping_rooms: z.number().int().nonnegative(),
    room_categories: z.number().int().nonnegative(),
    hk_status_counts: z.record(z.string(), z.number().int().nonnegative()).optional(),
    active_reservations: z.number().int().nonnegative(),
    in_house: z.number().int().nonnegative(),
    reserved_future: z.number().int().nonnegative(),
  }),
  categories: z
    .array(
      z.object({
        zikatnr: z.number().int(),
        code: z.string(),
        description: z.string(),
        max_rooms: z.number().int().nonnegative(),
      }),
    )
    .optional(),
});

/** Stream ekspansi keuangan GL/AR: mewajibkan pii_masked = true sesuai UU PDP. */
export const financeStreamSchema = z.object({
  pii_masked: z.literal(true, {
    error: "Stream finance wajib menyamarkan PII (pii_masked=true) sesuai UU PDP.",
  }),
  business_date: isoDateSchema,
  ar_report_date: isoDateSchema.optional(),
  summary: z.object({
    gl_main_groups_count: z.number().int().nonnegative(),
    gl_fstype_count: z.number().int().nonnegative(),
    gl_acct_samples_count: z.number().int().nonnegative().optional(),
    gl_journal_headers_total: z.number().int().nonnegative(),
    gl_journals_by_jtype: z.record(z.string(), z.number().int().nonnegative()).optional(),
    ar_group_balance_lines: z.number().int().nonnegative().optional(),
    ar_transferred_journal_lines: z.number().int().nonnegative().optional(),
  }),
});

const isoMonthSchema = z.string().regex(/^\d{4}-\d{2}$/, "Format bulan wajib YYYY-MM.");

export const pnlOutletHintSchema = z.enum([
  "room",
  "dbistro",
  "dragon_beach_club",
  "sunset_grill",
  "dbar_karaoke",
  "banquet",
  "room_service",
  "spa",
  "watersport",
  "sport_recreation",
  "laundry",
]);

export const pnlEntrySchema = z.object({
  period_month: isoMonthSchema,
  entry_date: isoDateSchema,
  source_kind: z.enum(["closed_gl", "gl_journal", "stock_out", "store_transfer"]),
  jtype: z.number().int().default(-1),
  dept_no: z.number().int().default(0),
  dept_name: z.string().default(""),
  fs_type: z.union([z.literal(7), z.literal(8), z.literal(9), z.literal(10)]),
  fibukonto: z.string().default(""),
  account_name: z.string().default(""),
  outlet_hint: pnlOutletHintSchema.nullable().optional().default(null),
  amount: finiteNumber,
});

export const pnlMonthStatusSchema = z.object({
  period_month: isoMonthSchema,
  status: z.enum(["closed_gl", "gl_with_inv", "live_provisional"]),
  has_close_month: z.boolean().default(false),
  has_out_to_gl: z.boolean().default(false),
  has_jv_inv: z.boolean().default(false),
  has_rcv_to_gl: z.boolean().default(false),
  has_payroll: z.boolean().default(false),
  accounting_close_date: isoDateSchema.nullable().optional().default(null),
  inventory_gl_date: isoDateSchema.nullable().optional().default(null),
  rcv_gl_date: isoDateSchema.nullable().optional().default(null),
  data_through: isoDateSchema.nullable().optional().default(null),
});

/** Stream P&L baca-saja (Closed GL tahunan + GL harian + stock-out live + transfer gudang); bebas PII. */
export const pnlStreamSchema = z.object({
  pii_masked: z.literal(true, {
    error: "Stream pnl wajib bebas PII (pii_masked=true) sesuai UU PDP.",
  }),
  business_date: isoDateSchema,
  date_from: isoDateSchema.optional(),
  date_to: isoDateSchema.optional(),
  closing_dates: z
    .object({
      accounting_close: isoDateSchema.nullable().optional(),
      inventory_gl_transfer: isoDateSchema.nullable().optional(),
      rcv_gl_transfer: isoDateSchema.nullable().optional(),
      food_inv_close: isoDateSchema.nullable().optional(),
      bev_inv_close: isoDateSchema.nullable().optional(),
    })
    .optional(),
  month_statuses: z.array(pnlMonthStatusSchema).default([]),
  entries: z.array(pnlEntrySchema).default([]),
  summary: z
    .object({
      closed_months: z.array(isoMonthSchema).optional(),
      unclosed_months: z.array(isoMonthSchema).optional(),
      closed_gl_rows: z.number().int().nonnegative().optional(),
      daily_gl_rows: z.number().int().nonnegative().optional(),
      stock_out_rows: z.number().int().nonnegative().optional(),
      store_transfer_rows: z.number().int().nonnegative().optional(),
      total_entries: z.number().int().nonnegative().optional(),
      gl_headers_scanned: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

export const vhpCloudIngestPayloadSchema = z
  .object({
    source: z.literal("vhp_cloud_readonly"),
    readonly_enforced: z.literal(true),
    property_id: z.string().uuid().optional(),
    expected_version: z.number().int().min(1).optional(),
    period_start: isoDateSchema,
    period_end: isoDateSchema,
    business_date: isoDateSchema.optional(),
    fetched_at: z.string().datetime({ offset: true }).optional(),
    dry_run: z.boolean().optional().default(false),
    streams: z.object({
      fo_turnover: foTurnoverStreamSchema.optional(),
      pos_journal: posJournalStreamSchema.optional(),
      fo_journal: foJournalStreamSchema.optional(),
      receiving: receivingStreamSchema.optional(),
      occupancy: occupancyStreamSchema.optional(),
      finance: financeStreamSchema.optional(),
      pnl: pnlStreamSchema.optional(),
    }),
  })
  .superRefine((val, ctx) => {
    if (val.period_end < val.period_start) {
      ctx.addIssue({
        code: "custom",
        path: ["period_end"],
        message: "period_end tidak boleh lebih awal dari period_start.",
      });
    }
    const hasAnyStream = Boolean(
      val.streams.fo_turnover ||
        val.streams.pos_journal ||
        val.streams.fo_journal ||
        val.streams.receiving ||
        val.streams.occupancy ||
        val.streams.finance ||
        val.streams.pnl,
    );
    if (!hasAnyStream) {
      ctx.addIssue({
        code: "custom",
        path: ["streams"],
        message: "Minimal satu stream VHP Cloud wajib disertakan.",
      });
    }
  });

export type FoTurnoverStream = z.infer<typeof foTurnoverStreamSchema>;
export type PosJournalStream = z.infer<typeof posJournalStreamSchema>;
export type FoJournalStream = z.infer<typeof foJournalStreamSchema>;
export type ReceivingStream = z.infer<typeof receivingStreamSchema>;
export type OccupancyStream = z.infer<typeof occupancyStreamSchema>;
export type FinanceStream = z.infer<typeof financeStreamSchema>;
export type PnlStream = z.infer<typeof pnlStreamSchema>;
export type PnlEntryInput = z.infer<typeof pnlEntrySchema>;
export type PnlMonthStatusInput = z.infer<typeof pnlMonthStatusSchema>;
export type VhpCloudIngestPayload = z.infer<typeof vhpCloudIngestPayloadSchema>;
export type VhpCloudIngestPayloadInput = z.input<typeof vhpCloudIngestPayloadSchema>;

/** Hash SHA-256 deterministik atas isi stream (mengabaikan metadata waktu fetched_at). */
export function computePayloadContentHash(payload: VhpCloudIngestPayload): string {
  const canonical = {
    source: payload.source,
    period_start: payload.period_start,
    period_end: payload.period_end,
    business_date: payload.business_date ?? null,
    streams: payload.streams,
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** Format angka ke tepat 2 desimal (konsisten dengan Decimal ROUND_HALF_UP di worker Python). */
function formatFingerprintAmount(value: number | null | undefined): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return "0.00";
  const normalized = Object.is(num, -0) || Math.abs(num) < 0.0000005 ? 0 : num;
  return normalized.toFixed(2);
}

/**
 * Sidik jari SHA-256 deterministik atas total & per-departemen MTD fo-turnover (tanpa memaparkan nominal rupiah).
 * Dipakai worker Python untuk mendeteksi perubahan angka VHP di bulan sebelumnya pada tanggal berapa pun.
 */
export function computeFoTurnoverFingerprint(fo: {
  report_date: string;
  grand_total_turnover?: { mtd_gross?: number; mtd_net?: number } | null;
  departments_turnover: ReadonlyArray<{ dept_no: number | string; mtd_gross?: number; mtd_net?: number }>;
}): string {
  const reportDate = String(fo.report_date ?? "").trim();
  const gtGross = formatFingerprintAmount(fo.grand_total_turnover?.mtd_gross);
  const gtNet = formatFingerprintAmount(fo.grand_total_turnover?.mtd_net);
  const depts = [...(fo.departments_turnover ?? [])]
    .sort((a, b) => Number(a.dept_no) - Number(b.dept_no))
    .map((d) => `${Number(d.dept_no)}:${formatFingerprintAmount(d.mtd_gross)}:${formatFingerprintAmount(d.mtd_net)}`)
    .join(",");
  return crypto.createHash("sha256").update(`${reportDate}|${gtGross}|${gtNet}|${depts}`).digest("hex");
}

/** Hash khusus stream receiving bila memiliki baris atau mencakup penuh periode (mendeteksi peralihan live -> RCV To GL). */
export function computeReceivingContentHash(payload: VhpCloudIngestPayload): string | null {
  const rcv = payload.streams.receiving;
  if (!rcv || (rcv.items.length === 0 && rcv.summary?.full_period_covered !== true)) return null;
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ period_start: payload.period_start, period_end: payload.period_end, receiving: rcv }))
    .digest("hex");
}

/** Hash khusus stream P&L agar perubahan jurnal bulanan (OUT To GL, JV-INV, Close Month) langsung terdeteksi. */
export function computePnlContentHash(payload: VhpCloudIngestPayload): string | null {
  const pnl = payload.streams.pnl;
  if (!pnl) return null;
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        business_date: pnl.business_date,
        closing_dates: pnl.closing_dates ?? null,
        month_statuses: pnl.month_statuses,
        entries: pnl.entries,
      }),
    )
    .digest("hex");
}

/** Hash khusus stream operasional (weekly_*) agar perubahan okupansi live tidak menulis ulang weekly_sales_lines. */
export function computeOperationalContentHash(payload: VhpCloudIngestPayload): string | null {
  const hasReceiving = Boolean(
    payload.streams.receiving &&
      (payload.streams.receiving.items.length > 0 || payload.streams.receiving.summary?.full_period_covered === true),
  );
  const op = {
    period_start: payload.period_start,
    period_end: payload.period_end,
    fo_turnover: payload.streams.fo_turnover ?? null,
    pos_journal: payload.streams.pos_journal ?? null,
    fo_journal: payload.streams.fo_journal ?? null,
    receiving: hasReceiving ? payload.streams.receiving : null,
  };
  if (!op.fo_turnover && !op.pos_journal && !op.fo_journal && !op.receiving) return null;
  return crypto.createHash("sha256").update(JSON.stringify(op)).digest("hex");
}

/** Mendeteksi galat PostgreSQL 42P01 (tabel vhp_cloud_sync_state belum ada sebelum migrasi 0103). */
export function isMissingSyncStateTableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; meta?: { code?: unknown; message?: unknown }; message?: unknown };
  const pgCode = typeof err.meta?.code === "string" ? err.meta.code : "";
  if (pgCode === "42P01") return true;
  const msg = `${typeof err.message === "string" ? err.message : ""} ${typeof err.meta?.message === "string" ? err.meta.message : ""}`;
  return err.code === "P2010" && /(42P01|vhp_cloud_sync_state|does not exist)/i.test(msg);
}
