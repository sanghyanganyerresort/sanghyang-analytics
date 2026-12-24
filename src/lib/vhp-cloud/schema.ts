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

export const liveRoomSetupCountsSchema = z.object({
  krakatau: z.number().int().nonnegative(),
  krakatau_suite: z.number().int().nonnegative(),
  sanghyang_deluxe: z.number().int().nonnegative(),
  sanghyang_suite: z.number().int().nonnegative(),
  baduy_condo: z.number().int().nonnegative(),
  baduy_suite: z.number().int().nonnegative(),
});

/** Ringkasan harian okupansi & kapasitas non-OOO live hari bisnis aktif VHP (bebas PII). */
export const liveRoomDaySchema = z.object({
  date: isoDateSchema,
  hotel_ci_date: isoDateSchema.optional(),
  paid_by_type: liveRoomSetupCountsSchema,
  arrivals_by_type: liveRoomSetupCountsSchema,
  comp_by_type: liveRoomSetupCountsSchema,
  house_use_by_type: liveRoomSetupCountsSchema,
  saleable_by_type: liveRoomSetupCountsSchema,
  ooo_by_type: liveRoomSetupCountsSchema,
  available_by_type: liveRoomSetupCountsSchema,
  saleable_total: z.number().int().nonnegative(),
  ooo_total: z.number().int().nonnegative(),
  available_total: z.number().int().nonnegative(),
  unmapped_paid_rooms: z.number().int().nonnegative(),
  unmapped_house_use_rooms: z.number().int().nonnegative(),
  paid_total: z.number().int().nonnegative(),
  day_use_total: z.number().int().nonnegative(),
  arrivals_total: z.number().int().nonnegative(),
  stay_over_total: z.number().int().nonnegative(),
  comp_total: z.number().int().nonnegative(),
  house_use_total: z.number().int().nonnegative(),
  paid_pax: z.number().int().nonnegative(),
  total_pax: z.number().int().nonnegative(),
  room_revenue_local: finiteNumber,
});

/** Agregat demografi tamu check-in harian bebas PII & rupiah (UU PDP; menolak kolom PII lewat .strict()). */
export const guestDemographicsAgeBucketsSchema = z
  .object({
    "13-17": z.number().int().nonnegative(),
    "18-24": z.number().int().nonnegative(),
    "25-34": z.number().int().nonnegative(),
    "35-44": z.number().int().nonnegative(),
    "45-54": z.number().int().nonnegative(),
    "55-64": z.number().int().nonnegative(),
    "65+": z.number().int().nonnegative(),
  })
  .strict();

export const guestDemographicsDaySchema = z
  .object({
    date: isoDateSchema,
    guests: z.number().int().nonnegative(),
    room_stays: z.number().int().nonnegative(),
    gender: z
      .object({
        female: z.number().int().nonnegative(),
        male: z.number().int().nonnegative(),
        unknown: z.number().int().nonnegative(),
        corrected_from_title: z.number().int().nonnegative().optional().default(0),
      })
      .strict(),
    ages: guestDemographicsAgeBucketsSchema,
    age_known: z.number().int().nonnegative(),
    age_unknown: z.number().int().nonnegative(),
    cities: z.record(z.string().min(1).max(60), z.number().int().nonnegative()),
    city_known: z.number().int().nonnegative(),
    city_unknown: z.number().int().nonnegative(),
    provinces: z.record(z.string().min(1).max(60), z.number().int().nonnegative()),
    province_known: z.number().int().nonnegative(),
    province_unknown: z.number().int().nonnegative(),
    nationalities: z.record(z.string().min(1).max(60), z.number().int().nonnegative()),
    nationality_known: z.number().int().nonnegative(),
    nationality_unknown: z.number().int().nonnegative(),
  })
  .strict();

export const guestDemographicsStreamSchema = z
  .object({
    pii_masked: z.literal(true, {
      error: "Demografi tamu wajib bebas PII (pii_masked=true) sesuai UU PDP.",
    }),
    business_date: isoDateSchema,
    date_from: isoDateSchema,
    date_to: isoDateSchema,
    daily: z.array(guestDemographicsDaySchema).max(400),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.date_to < val.date_from) {
      ctx.addIssue({
        code: "custom",
        path: ["date_to"],
        message: "date_to demografi tidak boleh lebih awal dari date_from.",
      });
    }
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
  live_room_day: liveRoomDaySchema.optional(),
  guest_demographics: guestDemographicsStreamSchema.optional(),
});

/** Katalog domain operasional menyeluruh VHP Cloud (bebas PII & bebas nominal rupiah, UU PDP). */
export const vhpDomainCatalogSchema = z
  .object({
    pii_masked: z.literal(true, {
      error: "Katalog domain VHP wajib bebas PII (pii_masked=true) sesuai UU PDP.",
    }),
    hotel_departments: z
      .array(z.object({ dept_no: z.number().int(), name: z.string().min(1).max(80) }).strict())
      .max(60)
      .default([]),
    market_segments: z
      .array(z.object({ code: z.number().int(), group: z.number().int(), name: z.string().min(1).max(80) }).strict())
      .max(80)
      .default([]),
    segment_groups: z
      .array(z.object({ code: z.number().int(), name: z.string().min(1).max(80) }).strict())
      .max(40)
      .default([]),
    booking_sources: z
      .array(z.object({ code: z.number().int(), name: z.string().min(1).max(80) }).strict())
      .max(60)
      .default([]),
    rate_codes: z
      .array(
        z
          .object({
            code: z.string().min(1).max(40),
            description: z.string().min(1).max(100),
            segment_hint: z.string().max(80).nullable().optional().default(null),
          })
          .strict(),
      )
      .max(80)
      .default([]),
    arrangements_total: z.number().int().nonnegative().default(0),
    arrangements_by_category: z.record(z.string().min(1).max(60), z.number().int().nonnegative()).default({}),
    arrangements_samples: z
      .array(
        z
          .object({
            code: z.string().max(40),
            description: z.string().min(1).max(100),
            category: z.string().min(1).max(60),
          })
          .strict(),
      )
      .max(50)
      .default([]),
    fo_billing_articles_total: z.number().int().nonnegative().default(0),
    fo_billing_articles: z
      .array(z.object({ art_no: z.number().int(), name: z.string().min(1).max(80), art_type: z.number().int() }).strict())
      .max(80)
      .default([]),
    payment_methods: z.array(z.string().min(1).max(60)).max(30).default([]),
    fo_divisions: z.array(z.string().min(1).max(60)).max(40).default([]),
    gl_main_groups_total: z.number().int().nonnegative().default(0),
    gl_main_groups_samples: z.array(z.string().min(1).max(80)).max(40).default([]),
    night_audit_reports_total: z.number().int().nonnegative().default(0),
    night_audit_reports: z
      .array(z.object({ rf: z.number().int(), title: z.string().min(1).max(100) }).strict())
      .max(50)
      .default([]),
    currencies: z
      .array(z.object({ code: z.string().min(1).max(16), name: z.string().min(1).max(60) }).strict())
      .max(20)
      .default([]),
  })
  .strict();

export type VhpDomainCatalog = z.infer<typeof vhpDomainCatalogSchema>;

/** Stream ekspansi keuangan GL/AR & katalog domain VHP: mewajibkan pii_masked = true sesuai UU PDP. */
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
  domain_catalog: vhpDomainCatalogSchema.optional(),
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

/** Stream katalog Master Barang VHP (`l-artikel` + `l-untergrup` + `l-lager` + `l-hauptgrp`, 100% bebas PII). */
export const inventoryMasterStoreSchema = z.object({
  store_no: z.string().min(1),
  name: z.string().min(1),
});

export const inventoryMasterGroupSchema = z.object({
  group_no: z.number().int(),
  name: z.string().min(1),
});

export const inventoryMasterSubgroupSchema = z.object({
  subgroup_no: z.number().int(),
  name: z.string(),
});

export const inventoryMasterItemSchema = z.object({
  item_code: z.string().min(1),
  name: z.string().min(1),
  main_group_no: z.number().int().optional().default(0),
  subgroup_no: z.number().int().optional().default(0),
  unit: z.string().nullable().optional().default(null),
  delivery_unit: z.string().nullable().optional().default(null),
  content: finiteNumber.optional().default(1),
  delivery_factor: finiteNumber.nullable().optional(),
  vk_preis: finiteNumber.optional().default(0),
  ek_aktuell: finiteNumber.optional().default(0),
  ek_letzter: finiteNumber.optional().default(0),
  min_stock: finiteNumber.nullable().optional(),
});

export const inventoryMasterStreamSchema = z.object({
  business_date: isoDateSchema.optional(),
  cost_basis_param_1024: z.number().int().optional().default(0),
  stores: z.array(inventoryMasterStoreSchema).optional().default([]),
  main_groups: z.array(inventoryMasterGroupSchema).optional().default([]),
  subgroups: z.array(inventoryMasterSubgroupSchema).optional().default([]),
  items: z.array(inventoryMasterItemSchema),
});

/** Stream katalog Artikel POS & Resep VHP (`h-artikel` + `wgrpdep` + `h-rezept` + tuple `h-rezlin` + `prepare-recipe-list`). */
export const posRecipeDepartmentSchema = z.object({
  dept_no: z.number().int(),
  name: z.string().min(1),
});

export const posRecipeSubgroupSchema = z.object({
  dept_no: z.number().int(),
  subgroup_no: z.number().int(),
  name: z.string(),
});

export const posRecipeArticleSchema = z.object({
  dept_no: z.number().int(),
  art_no: z.number().int(),
  name: z.string().min(1),
  subgroup_no: z.number().int().optional().default(0),
  main_group_no: z.number().int().optional().default(0),
  unit_price: finiteNumber.optional().default(0),
  art_type: z.number().int().optional().default(0),
  recipe_no: z.number().int().optional().default(0),
  stock_art_no: z.number().int().optional().default(0),
  store_no: z.string().nullable().optional().default(null),
  is_open_item: z.boolean().optional().default(false),
  is_active: z.boolean().optional().default(true),
});

export const posRecipeHeaderSchema = z.object({
  recipe_no: z.number().int(),
  name: z.string().min(1),
  category_no: z.number().int().optional().default(0),
  portion: z.number().int().min(1).optional().default(1),
  raw_portion: z.number().int().optional().default(1),
  batch_cost_vhp: finiteNumber.optional().default(0),
  unit_cost_vhp: finiteNumber.optional().default(0),
  created_date: isoDateSchema.nullable().optional().default(null),
  modified_date: isoDateSchema.nullable().optional().default(null),
});

/** Tuple ringkas `[recipe_no, component_code, qty, is_subrecipe (0|1|bool), lost_pct]`. */
export const posRecipeLineTupleSchema = z.tuple([
  z.number().int(),
  z.union([z.string().min(1), z.number().int()]).transform((v) => String(v).trim()),
  finiteNumber,
  z.union([z.boolean(), z.number().int()]).transform((v) => Boolean(v)),
  finiteNumber,
]);

export const posRecipesStreamSchema = z.object({
  business_date: isoDateSchema.optional(),
  cost_basis_param_1024: z.number().int().optional().default(0),
  departments: z.array(posRecipeDepartmentSchema).optional().default([]),
  pos_subgroups: z.array(posRecipeSubgroupSchema).optional().default([]),
  pos_articles: z.array(posRecipeArticleSchema),
  recipes: z.array(posRecipeHeaderSchema),
  recipe_lines: z.array(posRecipeLineTupleSchema),
});

export const reportArchiveDailySchema = z.object({
  report_date: isoDateSchema,
  nitehist_reports: z.record(z.string(), z.array(z.string())).default({}),
  out_of_order: z.array(z.record(z.string(), z.unknown())).default([]),
  resplan_rows: z.array(z.record(z.string(), z.unknown())).default([]),
});

export const reportArchiveGlBsAccountSchema = z.object({
  fiscal_year: z.number().int().min(2020).max(2100),
  fibukonto: z.string().min(1),
  account_name: z.string().default(""),
  fs_type: z.number().int().min(0).max(15),
  dept_no: z.number().int().default(0),
  dept_name: z.string().default(""),
  opening_balance: finiteNumber.optional().default(0),
  actual_months: z.array(finiteNumber).default([]),
});

export const reportArchiveGlBsMovementSchema = z.object({
  period_month: isoMonthSchema,
  entry_date: isoDateSchema,
  jtype: z.number().int(),
  fibukonto: z.string().min(1),
  debit: finiteNumber,
  credit: finiteNumber,
});

export const reportArchiveGlVoucherSchema = z.object({
  jnr: z.number().int(),
  entry_date: isoDateSchema,
  jtype: z.number().int().default(5),
  refno: z.string().default(""),
  description: z.string().default(""),
  debit: finiteNumber,
  credit: finiteNumber,
});

export const reportArchiveMasterSnapshotSchema = z.object({
  business_date: isoDateSchema.nullable().optional().default(null),
  accounting_close_date: isoDateSchema.nullable().optional().default(null),
  hotel_info: z.record(z.string(), z.unknown()).default({}),
  htparams: z.record(z.string(), z.unknown()).default({}),
  gl_departments: z.array(z.record(z.string(), z.unknown())).default([]),
  gl_fstypes: z.array(z.record(z.string(), z.unknown())).default([]),
  stores: z.array(z.record(z.string(), z.unknown())).default([]),
  suppliers: z.array(z.record(z.string(), z.unknown())).default([]),
  fixed_assets: z.array(z.record(z.string(), z.unknown())).default([]),
  open_bills: z.array(z.record(z.string(), z.unknown())).default([]),
  resplan_12m: z.array(z.record(z.string(), z.unknown())).default([]),
  h_rezept_count: z.number().int().nonnegative().default(0),
  inventory_articles_count: z.number().int().nonnegative().default(0),
});

export const reportArchiveStreamSchema = z.object({
  private_archive_only: z.literal(true),
  business_date: isoDateSchema,
  accounting_close_date: isoDateSchema.nullable().optional().default(null),
  fiscal_year: z.number().int().min(2020).max(2100).optional(),
  date_from: isoDateSchema,
  date_to: isoDateSchema,
  daily_archives: z.array(reportArchiveDailySchema).default([]),
  gl_bs_accounts: z.array(reportArchiveGlBsAccountSchema).default([]),
  gl_bs_movements: z.array(reportArchiveGlBsMovementSchema).default([]),
  covered_movement_months: z.array(isoMonthSchema).optional().default([]),
  gl_vouchers: z.array(reportArchiveGlVoucherSchema).default([]),
  master_snapshot: reportArchiveMasterSnapshotSchema.nullable().optional().default(null),
  summary: z
    .object({
      daily_days: z.number().int().nonnegative().optional(),
      coa_count: z.number().int().nonnegative().optional(),
      bs_movement_rows: z.number().int().nonnegative().optional(),
      voucher_rows: z.number().int().nonnegative().optional(),
      has_master: z.boolean().optional(),
    })
    .optional(),
});

/** Stream mutasi transfer antar-gudang aktif dari VHP (`dump-l-opbl.p`, `op-art = 4`, `loeschflag = 0`). */
export const inventoryTransferItemSchema = z.object({
  transfer_date: isoDateSchema,
  doc_no: z.string().optional().default(""),
  from_store_no: z.union([z.string(), z.number().int()]).transform((v) => String(v).trim()),
  to_store_no: z.union([z.string(), z.number().int()]).transform((v) => String(v).trim()),
  item_code: z.union([z.string(), z.number().int()]).transform((v) => String(v).trim()),
  qty: finiteNumber,
  amount: finiteNumber.optional().default(0),
  unit_price: finiteNumber.optional().default(0),
});

export const inventoryTransfersStreamSchema = z.object({
  business_date: isoDateSchema.nullable().optional(),
  date_from: isoDateSchema.nullable().optional(),
  date_to: isoDateSchema.nullable().optional(),
  full_period_covered: z.boolean().optional().default(true),
  items: z.array(inventoryTransferItemSchema),
});

/** Stream audit malam stok per gudang dari VHP (`dump-l-bestandbl.p` + ringkasan aktif `dump-l-opbl.p`). */
export const inventoryAuditBalanceRowSchema = z.object({
  store_no: z.union([z.string(), z.number().int()]).transform((v) => String(v).trim()),
  item_code: z.union([z.string(), z.number().int()]).transform((v) => String(v).trim()),
  opening_qty: finiteNumber,
  in_qty: finiteNumber,
  out_qty: finiteNumber,
  actual_qty: finiteNumber,
  receiving_in_qty: finiteNumber.optional(),
  transfer_in_qty: finiteNumber.optional(),
  transfer_out_qty: finiteNumber.optional(),
});

export const inventoryAuditStreamSchema = z.object({
  business_date: isoDateSchema,
  period_month: isoDateSchema.refine((v) => v.endsWith("-01"), "period_month wajib tanggal 1 (YYYY-MM-01)."),
  full_vhp_snapshot: z.boolean().optional().default(true),
  balances: z.array(inventoryAuditBalanceRowSchema),
});

export const openingHintRowSchema = z.object({
  store_no: z.string().trim().min(1).max(8),
  item_code: z.string().trim().min(1).max(64),
  opening_qty: finiteNumber,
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
    opening_hints: z.array(openingHintRowSchema).max(10_000).optional(),
    streams: z.object({
      fo_turnover: foTurnoverStreamSchema.optional(),
      pos_journal: posJournalStreamSchema.optional(),
      fo_journal: foJournalStreamSchema.optional(),
      receiving: receivingStreamSchema.optional(),
      occupancy: occupancyStreamSchema.optional(),
      finance: financeStreamSchema.optional(),
      pnl: pnlStreamSchema.optional(),
      inventory_master: inventoryMasterStreamSchema.optional(),
      pos_recipes: posRecipesStreamSchema.optional(),
      report_archive: reportArchiveStreamSchema.optional(),
      inventory_transfers: inventoryTransfersStreamSchema.optional(),
      inventory_audit: inventoryAuditStreamSchema.optional(),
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
        val.streams.pnl ||
        val.streams.inventory_master ||
        val.streams.pos_recipes ||
        val.streams.report_archive ||
        val.streams.inventory_transfers ||
        val.streams.inventory_audit,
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
export type LiveRoomDayStream = z.infer<typeof liveRoomDaySchema>;
export type GuestDemographicsDay = z.infer<typeof guestDemographicsDaySchema>;
export type GuestDemographicsStream = z.infer<typeof guestDemographicsStreamSchema>;
export type OccupancyStream = z.infer<typeof occupancyStreamSchema>;
export type FinanceStream = z.infer<typeof financeStreamSchema>;
export type PnlStream = z.infer<typeof pnlStreamSchema>;
export type PnlEntryInput = z.infer<typeof pnlEntrySchema>;
export type PnlMonthStatusInput = z.infer<typeof pnlMonthStatusSchema>;
export type InventoryMasterStream = z.infer<typeof inventoryMasterStreamSchema>;
export type PosRecipesStream = z.infer<typeof posRecipesStreamSchema>;
export type ReportArchiveStream = z.infer<typeof reportArchiveStreamSchema>;
export type InventoryTransferItem = z.infer<typeof inventoryTransferItemSchema>;
export type InventoryTransfersStream = z.infer<typeof inventoryTransfersStreamSchema>;
export type InventoryAuditBalanceRow = z.infer<typeof inventoryAuditBalanceRowSchema>;
export type InventoryAuditStream = z.infer<typeof inventoryAuditStreamSchema>;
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

/** Hash khusus stream arsip laporan privat Marked VHP Report. */
export function computeReportArchiveContentHash(payload: VhpCloudIngestPayload): string | null {
  const ra = payload.streams.report_archive;
  if (!ra) return null;
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        business_date: ra.business_date,
        accounting_close_date: ra.accounting_close_date ?? null,
        date_from: ra.date_from,
        date_to: ra.date_to,
        daily_archives: ra.daily_archives,
        gl_bs_accounts: ra.gl_bs_accounts,
        gl_bs_movements: ra.gl_bs_movements,
        covered_movement_months: ra.covered_movement_months ?? [],
        gl_vouchers: ra.gl_vouchers,
        master_snapshot: ra.master_snapshot ?? null,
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

/**
 * Memformat angka ke jumlah desimal tetap dengan pembulatan desimal exact `ROUND_HALF_UP`
 * agar identik bit-per-bit dengan `_format_fixed_n` (`Decimal(..., ROUND_HALF_UP)`) di worker Python.
 */
function formatFixed(value: number | null | undefined, digits: number): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num) || num === 0) return (0).toFixed(digits);
  const neg = num < 0;
  const raw = String(Math.abs(num)).toLowerCase();

  let mantissa = raw;
  let exp = 0;
  const eIdx = raw.indexOf("e");
  if (eIdx !== -1) {
    mantissa = raw.slice(0, eIdx);
    exp = Number.parseInt(raw.slice(eIdx + 1), 10);
  }
  const dotIdx = mantissa.indexOf(".");
  const rawDigits = dotIdx === -1 ? mantissa : mantissa.slice(0, dotIdx) + mantissa.slice(dotIdx + 1);
  const fracLenOrig = dotIdx === -1 ? 0 : mantissa.length - dotIdx - 1;
  // Nilai = rawDigits * 10^(exp - fracLenOrig). Kita butuh skala 10^digits -> geser sebesar (exp - fracLenOrig + digits).
  const shift = exp - fracLenOrig + digits;

  const zero = BigInt(0);
  const one = BigInt(1);
  let scaled: bigint;
  if (shift >= 0) {
    scaled = BigInt(rawDigits + "0".repeat(shift));
  } else {
    const drop = -shift;
    if (drop > rawDigits.length) {
      scaled = zero;
    } else {
      const keepStr = rawDigits.slice(0, rawDigits.length - drop) || "0";
      const roundDigit = rawDigits[rawDigits.length - drop];
      scaled = BigInt(keepStr) + (roundDigit >= "5" ? one : zero);
    }
  }

  if (scaled === zero) return (0).toFixed(digits);
  const s = scaled.toString();
  if (digits <= 0) return (neg ? "-" : "") + s;
  const padded = s.length <= digits ? "0".repeat(digits - s.length + 1) + s : s;
  const splitAt = padded.length - digits;
  return `${neg ? "-" : ""}${padded.slice(0, splitAt)}.${padded.slice(splitAt)}`;
}

function compareCodepoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Hash SHA-256 deterministik atas stream `inventory_master` (mengabaikan `business_date`),
 * identik 1:1 dengan `_compute_inventory_master_hash` di worker Python untuk skip-on-unchanged.
 */
export function computeInventoryMasterHash(stream: InventoryMasterStream): string {
  const stores = [...stream.stores]
    .sort((a, b) => compareCodepoint(a.store_no, b.store_no))
    .map((s) => `${s.store_no}:${s.name}`)
    .join(",");
  const groups = [...stream.main_groups]
    .sort((a, b) => a.group_no - b.group_no)
    .map((g) => `${g.group_no}:${g.name}`)
    .join(",");
  const subs = [...stream.subgroups]
    .sort((a, b) => a.subgroup_no - b.subgroup_no)
    .map((s) => `${s.subgroup_no}:${s.name}`)
    .join(",");
  const items = [...stream.items]
    .sort((a, b) => compareCodepoint(a.item_code, b.item_code))
    .map((it) =>
      [
        it.item_code,
        it.name,
        it.main_group_no,
        it.subgroup_no,
        it.unit ?? "",
        it.delivery_unit ?? "",
        formatFixed(it.content, 4),
        it.delivery_factor !== undefined && it.delivery_factor !== null ? formatFixed(it.delivery_factor, 4) : "",
        it.min_stock !== undefined && it.min_stock !== null ? formatFixed(it.min_stock, 4) : "",
        formatFixed(it.vk_preis, 6),
        formatFixed(it.ek_aktuell, 6),
        formatFixed(it.ek_letzter, 6),
      ].join("|"),
    )
    .join("\n");
  const canonical = `im_v2|${stream.cost_basis_param_1024}|${stores}|${groups}|${subs}\n${items}`;
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * Hash SHA-256 deterministik atas stream `pos_recipes` (mengabaikan `business_date`),
 * identik 1:1 dengan `_compute_pos_recipes_hash` di worker Python untuk skip-on-unchanged.
 */
export function computePosRecipesHash(stream: PosRecipesStream): string {
  const depts = [...stream.departments]
    .sort((a, b) => a.dept_no - b.dept_no)
    .map((d) => `${d.dept_no}:${d.name}`)
    .join(",");
  const subs = [...stream.pos_subgroups]
    .sort((a, b) => a.dept_no - b.dept_no || a.subgroup_no - b.subgroup_no)
    .map((s) => `${s.dept_no}:${s.subgroup_no}:${s.name}`)
    .join(",");
  const arts = [...stream.pos_articles]
    .sort((a, b) => a.dept_no - b.dept_no || a.art_no - b.art_no)
    .map((a) =>
      [
        a.dept_no,
        a.art_no,
        a.name,
        a.subgroup_no,
        a.main_group_no,
        formatFixed(a.unit_price, 2),
        a.art_type,
        a.recipe_no,
        a.stock_art_no,
        a.store_no ?? "",
        a.is_open_item ? 1 : 0,
        a.is_active ? 1 : 0,
      ].join("|"),
    )
    .join("\n");
  const recs = [...stream.recipes]
    .sort((a, b) => a.recipe_no - b.recipe_no)
    .map((r) =>
      [
        r.recipe_no,
        r.name,
        r.category_no,
        r.portion,
        r.raw_portion,
        formatFixed(r.batch_cost_vhp, 6),
        formatFixed(r.unit_cost_vhp, 6),
        r.created_date ?? "",
        r.modified_date ?? "",
      ].join("|"),
    )
    .join("\n");
  const lines = stream.recipe_lines
    .map((ln) => ({
      rno: ln[0],
      comp: ln[1],
      isSub: ln[3] ? 1 : 0,
      qty: formatFixed(ln[2], 6),
      lost: formatFixed(ln[4], 4),
    }))
    .sort(
      (a, b) =>
        a.rno - b.rno ||
        compareCodepoint(a.comp, b.comp) ||
        a.isSub - b.isSub ||
        compareCodepoint(a.qty, b.qty) ||
        compareCodepoint(a.lost, b.lost),
    )
    .map((ln) => `${ln.rno}|${ln.comp}|${ln.qty}|${ln.isSub}|${ln.lost}`)
    .join("\n");
  const canonical = `pr_v2|${stream.cost_basis_param_1024}|${depts}|${subs}\n${arts}\n--\n${recs}\n--\n${lines}`;
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/** Hash SHA-256 deterministik atas stream `inventory_transfers`. */
export function computeInventoryTransfersContentHash(stream: InventoryTransfersStream): string {
  const rows = [...stream.items]
    .map((it) =>
      [
        it.transfer_date,
        it.doc_no.trim(),
        it.from_store_no.trim(),
        it.to_store_no.trim(),
        it.item_code.trim(),
        formatFixed(it.qty, 4),
        formatFixed(it.amount, 2),
      ].join("|"),
    )
    .sort(compareCodepoint)
    .join("\n");
  const canonical = `tr_v1|${stream.date_from ?? ""}|${stream.date_to ?? ""}|${stream.full_period_covered ? 1 : 0}\n${rows}`;
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/** Hash SHA-256 deterministik atas stream `inventory_audit`. */
export function computeInventoryAuditContentHash(stream: InventoryAuditStream): string {
  const rows = [...stream.balances]
    .sort((a, b) => compareCodepoint(a.store_no, b.store_no) || compareCodepoint(a.item_code, b.item_code))
    .map((b) =>
      [
        b.store_no.trim(),
        b.item_code.trim(),
        formatFixed(b.opening_qty, 4),
        formatFixed(b.in_qty, 4),
        formatFixed(b.out_qty, 4),
        formatFixed(b.actual_qty, 4),
        b.receiving_in_qty !== undefined ? formatFixed(b.receiving_in_qty, 4) : "",
        b.transfer_in_qty !== undefined ? formatFixed(b.transfer_in_qty, 4) : "",
        b.transfer_out_qty !== undefined ? formatFixed(b.transfer_out_qty, 4) : "",
      ].join("|"),
    )
    .join("\n");
  const canonical = `ia_v1|${stream.business_date}|${stream.period_month}|${stream.full_vhp_snapshot ? 1 : 0}\n${rows}`;
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/** Hash SHA-256 deterministik atas agregat demografi tamu harian (bebas PII & rupiah). */
export function computeGuestDemographicsHash(stream: GuestDemographicsStream): string {
  const sortedRecord = (rec: Record<string, number>) =>
    Object.entries(rec)
      .filter(([, v]) => v > 0)
      .sort(([a], [b]) => compareCodepoint(a, b))
      .map(([k, v]) => `${k}:${v}`)
      .join(",");
  const rows = [...stream.daily]
    .sort((a, b) => compareCodepoint(a.date, b.date))
    .map((d) =>
      [
        d.date,
        d.guests,
        d.room_stays,
        `${d.gender.female}/${d.gender.male}/${d.gender.unknown}/${d.gender.corrected_from_title ?? 0}`,
        `${d.age_known}/${d.age_unknown}:${d.ages["13-17"]},${d.ages["18-24"]},${d.ages["25-34"]},${d.ages["35-44"]},${d.ages["45-54"]},${d.ages["55-64"]},${d.ages["65+"]}`,
        `${d.city_known}/${d.city_unknown}:${sortedRecord(d.cities)}`,
        `${d.province_known}/${d.province_unknown}:${sortedRecord(d.provinces)}`,
        `${d.nationality_known}/${d.nationality_unknown}:${sortedRecord(d.nationalities)}`,
      ].join("|"),
    )
    .join("\n");
  const canonical = `gd_v1|${stream.date_from}|${stream.date_to}\n${rows}`;
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/** Mendeteksi galat PostgreSQL 42P01 (tabel vhp_cloud_sync_state belum ada sebelum migrasi 0103). */
export function isMissingSyncStateTableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; meta?: { code?: unknown; message?: unknown }; message?: unknown };
  const pgCode = typeof err.meta?.code === "string" ? err.meta.code : "";
  if (pgCode === "42P01") return true;
  if (pgCode && pgCode !== "42P01") return false;
  const msg = `${typeof err.message === "string" ? err.message : ""} ${typeof err.meta?.message === "string" ? err.meta.message : ""}`;
  return err.code === "P2010" && /(42P01|relation\s+"?(?:public\.)?vhp_cloud_sync_state"?\s+does not exist|does not exist)/i.test(msg);
}
