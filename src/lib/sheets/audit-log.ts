/**
 * Helper murni untuk tampilan dan penyaringan Log Audit Permanen (/data-sheets).
 * Tanpa dependensi server-only agar dapat dipakai di komponen klien maupun unit test.
 */

export type SheetAuditStore =
  | "hk"
  | "main"
  | "bev"
  | "eng"
  | "kitchen"
  | "sg_food"
  | "sg_bev"
  | "bar"
  | "dbc"
  | "bistro"
  | "security"
  | "spa"
  | "banquet"
  | "laundry"
  | "hrd"
  | "souvenir"
  | "sport"
  | "admin"
  | "sales"
  | "front_office"
  | "dml";

export type SheetAuditAction =
  | "month_open"
  | "item_create"
  | "item_update"
  | "item_delete"
  | "movement_create"
  | "movement_update"
  | "movement_delete"
  | "sheet_carryover"
  | "web_rollover"
  | "dml_sheet_create"
  | "dml_sheet_delete"
  | "dml_line_create"
  | "dml_line_update"
  | "dml_line_delete"
  | "transfer_create"
  | "transfer_update"
  | "transfer_cancel"
  | "vhp_receiving_sync"
  | "vhp_pos_out_sync"
  | "vhp_transfer_sync"
  | "in_reconcile"
  | "out_reconcile"
  | "transfer_reconcile"
  | "wip_register"
  | "wip_production"
  | "manual_menu_out";

export interface SheetAuditLogRow {
  id: string;
  module: "stock" | "dml";
  store: SheetAuditStore;
  period_key: string;
  action: SheetAuditAction;
  entity_type: "month" | "item" | "movement" | "dml_sheet" | "dml_line" | "transfer" | "wip_batch" | "manual_menu_out";
  entity_id: string | null;
  item_code: string | null;
  item_name: string | null;
  actor_user_id: string | null;
  actor_username: string;
  actor_role: string;
  summary: string;
  change_note: string | null;
  before_data: Record<string, unknown> | null;
  after_data: Record<string, unknown> | null;
  created_at: string;
}

export interface SheetAuditLogsResult {
  schemaReady: boolean;
  schemaMessage?: string;
  logs: SheetAuditLogRow[];
  /** Total seluruh log permanen di database untuk gudang/DML ini (jika melebihi batas halaman tampilan). */
  totalCount?: number;
}

export type AuditActionTone = "emerald" | "blue" | "amber" | "rose" | "slate";

export interface AuditActionMeta {
  label: string;
  category: "item" | "movement" | "dml" | "system";
  tone: AuditActionTone;
}

const ACTION_META: Record<SheetAuditAction, AuditActionMeta> = {
  month_open: { label: "Buka Bulan", category: "system", tone: "slate" },
  item_create: { label: "Tambah Barang", category: "item", tone: "emerald" },
  item_update: { label: "Edit / Opname", category: "item", tone: "amber" },
  item_delete: { label: "Hapus Barang", category: "item", tone: "rose" },
  movement_create: { label: "Input Harian", category: "movement", tone: "blue" },
  movement_update: { label: "Ubah Transaksi", category: "movement", tone: "amber" },
  movement_delete: { label: "Hapus Transaksi", category: "movement", tone: "rose" },
  sheet_carryover: { label: "Carry-over Sheet", category: "system", tone: "slate" },
  web_rollover: { label: "Rollover Bulan", category: "system", tone: "slate" },
  dml_sheet_create: { label: "Buka Lembar DML", category: "dml", tone: "emerald" },
  dml_sheet_delete: { label: "Hapus Lembar DML", category: "dml", tone: "rose" },
  dml_line_create: { label: "Tambah Barang DML", category: "dml", tone: "emerald" },
  dml_line_update: { label: "Ubah Barang DML", category: "dml", tone: "amber" },
  dml_line_delete: { label: "Hapus Barang DML", category: "dml", tone: "rose" },
  transfer_create: { label: "Outgoing", category: "movement", tone: "blue" },
  transfer_update: { label: "Ubah Outgoing", category: "movement", tone: "amber" },
  transfer_cancel: { label: "Batal Outgoing", category: "movement", tone: "rose" },
  vhp_receiving_sync: { label: "Receiving VHP", category: "system", tone: "emerald" },
  vhp_pos_out_sync: { label: "OUT Kasir VHP", category: "system", tone: "emerald" },
  vhp_transfer_sync: { label: "Outgoing VHP", category: "system", tone: "emerald" },
  in_reconcile: { label: "Cocokkan Data VHP", category: "movement", tone: "emerald" },
  out_reconcile: { label: "Cocokkan OUT VHP", category: "movement", tone: "emerald" },
  transfer_reconcile: { label: "Cocokkan Outgoing VHP", category: "movement", tone: "emerald" },
  wip_register: { label: "Daftar Setengah Jadi", category: "item", tone: "emerald" },
  wip_production: { label: "Produksi Setengah Jadi", category: "movement", tone: "blue" },
  manual_menu_out: { label: "COGS Breakfast/Banquet", category: "movement", tone: "emerald" },
};

export function auditActionMeta(action: string): AuditActionMeta {
  return (
    ACTION_META[action as SheetAuditAction] ?? {
      label: action,
      category: "system",
      tone: "slate",
    }
  );
}

const FIELD_LABELS: Record<string, string> = {
  item_name: "Nama Barang",
  item_code: "Kode",
  unit: "Satuan",
  stock_awal: "Stok Awal",
  average_price: "Harga Rata-rata",
  stock_akhir: "Stok Akhir",
  movement_date: "Tanggal",
  qty_in: "Masuk",
  qty_out: "Keluar",
  location: "Lokasi",
  note: "Catatan Baris",
  outlet: "Outlet",
  price: "Harga",
  soh: "Stok (SOH)",
  qty_req: "Diminta",
  total: "Total",
  purchase_channel: "Beli di / Dept",
  qty: "Jumlah",
  from_store: "Dari Divisi",
  to_store: "Ke Divisi",
  doc_no: "No Bon / Dokumen",
  status: "Status",
};

const DIFF_KEYS = Object.keys(FIELD_LABELS);

function fmtAuditVal(key: string, val: unknown): string {
  if (val === null || val === undefined || val === "") return "-";
  if (typeof val === "number") {
    if (key === "average_price" || key === "price" || key === "total") {
      return `Rp ${Math.round(val).toLocaleString("id-ID")}`;
    }
    return val.toLocaleString("id-ID", { maximumFractionDigits: 2 });
  }
  return String(val);
}

export interface AuditDiffEntry {
  field: string;
  label: string;
  before: string;
  after: string;
}

/** Menyusun daftar pasangan Sebelum -> Sesudah untuk entri audit bertipe update. */
export function buildAuditDiffs(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): AuditDiffEntry[] {
  if (!before || !after) return [];
  const diffs: AuditDiffEntry[] = [];
  for (const key of DIFF_KEYS) {
    if (!(key in before) || !(key in after)) continue;
    const b = before[key] ?? null;
    const a = after[key] ?? null;
    if (b === a) continue;
    if (typeof b === "number" && typeof a === "number" && Math.abs(b - a) <= 1e-6) continue;
    diffs.push({
      field: key,
      label: FIELD_LABELS[key] ?? key,
      before: fmtAuditVal(key, b),
      after: fmtAuditVal(key, a),
    });
  }
  return diffs;
}

export function validateChangeNote(raw: string | null | undefined, label = "Catatan / alasan perubahan"): string | null {
  const clean = String(raw ?? "").trim();
  if (clean.length < 3) {
    return `${label} wajib diisi minimal 3 karakter agar tercatat di log audit permanen.`;
  }
  if (clean.length > 300) {
    return `${label} maksimal 300 karakter.`;
  }
  return null;
}
