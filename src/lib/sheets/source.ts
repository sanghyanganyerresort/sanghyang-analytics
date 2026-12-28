import "server-only";

export type SheetSource = "dml" | StockStore;

/**
 * Stock sheets kept in the sheet_hk_* tables, one `store` each (migrations 0088, 0096).
 * The outlet stores (kitchen .. bistro) were added 3 Dec 2026 for the owner's "Daily Inventory".
 */
export type StockStore = "hk" | "main" | "eng" | "bev" | OutletStore | PdfOnlyStore;

/** Divisions that only exist in the owner's stock PDFs (8 Dec 2026): filled on the web, never pulled from a sheet. */
export type PdfOnlyStore =
  | "security"
  | "spa"
  | "banquet"
  | "laundry"
  | "hrd"
  | "souvenir"
  | "sport"
  | "admin"
  | "sales"
  | "front_office";

/** Outlet opname tabs: Kitchen, Sunset Grill food and beverage, d'Bistro (F&B sheet) and d'Bar, DBC (Beverages sheet). */
export type OutletStore = "kitchen" | "sg_food" | "sg_bev" | "bar" | "dbc" | "bistro";

export const OUTLET_STORES: readonly OutletStore[] = ["kitchen", "sg_food", "sg_bev", "bar", "dbc", "bistro"] as const;

export function isOutletStore(value: string): value is OutletStore {
  return (OUTLET_STORES as readonly string[]).includes(value);
}

/**
 * Main Store goes before Engineering: the Engineering sheet has no VHP price tab of its own and
 * borrows the Main Store one (study 26 Nov 2026). Several outlet stores live in one workbook; `tab`
 * is the exact historical workbook tab key matched without regard to case or spacing (kept for archive
 * workbook compatibility; stock sheet pull itself is disabled since 8 Dec 2026).
 */
export const SHEET_SOURCES: { source: SheetSource; label: string; env: string; tab?: string }[] = [
  { source: "hk", label: "Inventory HK", env: "GOOGLE_SHEET_HK_ID" },
  { source: "dml", label: "DML Pembelian Outlet", env: "GOOGLE_SHEET_DML_ID" },
  { source: "main", label: "Inventory Main Store", env: "GOOGLE_SHEET_MAIN_ID" },
  { source: "bev", label: "Inventory Minuman (gudang LH)", env: "GOOGLE_SHEET_BEV_ID" },
  { source: "eng", label: "Inventory Engineering", env: "GOOGLE_SHEET_ENG_ID" },
  { source: "kitchen", label: "Opname Kitchen", env: "GOOGLE_SHEET_FNB_ID", tab: "KITCHEN- 2026- gita" },
  { source: "sg_food", label: "Opname SG Food", env: "GOOGLE_SHEET_FNB_ID", tab: "SG FOOD-2026- sg" },
  { source: "sg_bev", label: "Opname SG Beverage", env: "GOOGLE_SHEET_FNB_ID", tab: "SG BEV-2026- AJO" },
  { source: "bar", label: "Opname Bar", env: "GOOGLE_SHEET_BEV_ID", tab: "dbar" },
  { source: "dbc", label: "Opname DBC", env: "GOOGLE_SHEET_BEV_ID", tab: "DBC" },
  { source: "bistro", label: "Opname Bistro", env: "GOOGLE_SHEET_FNB_ID", tab: "BISTRO-2026- bistro" },
];

/** Tab names compared the way people retype them: case and spacing ignored. */
export const tabKey = (name: string) => name.toLowerCase().replace(/\s+/g, "");

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Google file id from env; accepts a bare id or a pasted share link. */
export function sheetFileId(source: SheetSource): string | null {
  const raw = process.env[SHEET_SOURCES.find((s) => s.source === source)!.env]?.trim();
  if (!raw) return null;
  const fromLink = /\/d\/([A-Za-z0-9_-]{20,})/.exec(raw);
  const id = fromLink ? fromLink[1] : raw;
  if (!/^[A-Za-z0-9_-]{20,}$/.test(id)) {
    throw new Error(`ID Google Sheet di ${source.toUpperCase()} tidak valid: "${raw}".`);
  }
  return id;
}

/**
 * Downloads the sheet as .xlsx through its share link ("Anyone with the link"
 * can view). Works for native Google Sheets and for .xlsx files stored in Drive.
 */
export async function downloadSheetXlsx(fileId: string): Promise<Buffer> {
  const url = `https://docs.google.com/spreadsheets/d/${fileId}/export?format=xlsx`;
  const res = await fetch(url, { redirect: "follow", cache: "no-store", signal: AbortSignal.timeout(90_000) });
  if (!res.ok) {
    throw new Error(`Google menolak unduhan (HTTP ${res.status}). Cek link share masih aktif.`);
  }
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes(XLSX_TYPE)) {
    throw new Error(
      'Sheet tidak bisa dibuka tanpa login. Set berbagi ke "Siapa saja yang memiliki link" (Viewer).',
    );
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Error("Unduhan dari Google bukan file .xlsx yang utuh.");
  }
  return buf;
}
