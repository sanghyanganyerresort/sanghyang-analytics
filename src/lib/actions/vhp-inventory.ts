"use server";

import { revalidatePath } from "next/cache";
import {
  canAccessDataSheetStore,
  canEditDataSheets,
  getUserCapabilities,
  isDataSheetsOnlyUser,
  isReadOnlyUser,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { CACHE_TAGS, INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { db } from "@/lib/db";
import { todayISO } from "@/lib/format-date";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import {
  isValidIsoDate,
  isWebStockStore,
  storeDisplayName,
  validateStockPeriodNotLocked,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";
import { STOCK_DIFFERENCE_CATEGORIES } from "@/lib/sheets/inventory-audit-warnings";
import {
  getReceivingHistorySummary,
  getVhpInventoryAuditAlerts,
  getVhpMasterGroups,
  getVhpPosDailyAuditSummary,
  getVhpPosDailyConsumption,
  searchVhpMasterItems,
  type ReceivingHistorySummaryResult,
  type VhpInventoryAuditAlertCategory,
  type VhpInventoryAuditAlertsResult,
  type VhpMasterGroupsResult,
  type VhpMasterSearchResult,
  type VhpPosDailyAuditResult,
  type VhpPosDailyConsumptionResult,
} from "@/lib/sheets/vhp-master-queries";
import { createClient } from "@/lib/supabase/server";
import {
  checkPosAuditSchemaReady,
  loadVhpRecipeCatalogsTx,
  persistPosAuditAndConsumptionTx,
  syncObsoleteRecipeAlertsFromConsumptionTx,
} from "@/lib/vhp-cloud/pos-audit-persist";
import {
  computePosAuditAndConsumptionHash,
  isVhpPosAutoPostOutEnabled,
  recomputePosAuditAndConsumptionFromStoredAudit,
  type StoredPosAuditSeedRow,
} from "@/lib/vhp-cloud/recipe-cogs";
import { normalizeVhpArticleCode } from "@/lib/vhp-cloud/transform";

const READ_ONLY_FORBIDDEN_MESSAGE =
  "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan.";
const FORBIDDEN_STORE_MESSAGE = "Anda tidak memiliki izin untuk mengakses divisi stok ini.";
const FORBIDDEN_POS_AUDIT_MESSAGE = "Akun ini tidak memiliki izin untuk membuka audit penjualan & COGS POS.";

function translateVhpInventoryRpcError(message: string): string {
  if (/FORBIDDEN_READONLY/.test(message)) return READ_ONLY_FORBIDDEN_MESSAGE;
  if (/FORBIDDEN_STORE_ACCESS/.test(message)) return FORBIDDEN_STORE_MESSAGE;
  if (/MONTH_READONLY_SHEET/.test(message)) {
    return "Bulan ini berasal dari arsip Google Sheet (baca-saja) sehingga tidak dapat diubah di web.";
  }
  if (/PERIOD_LOCKED/.test(message)) {
    return "Periode stok bulan tersebut sudah terkunci dan tidak dapat diubah.";
  }
  if (/FUTURE_MONTH_NOT_ALLOWED/.test(message)) {
    return "Bulan masa depan belum boleh dibuka atau diubah.";
  }
  if (/RECONCILE_MONTH_MISMATCH/.test(message)) {
    return "Catatan keluar manual dan data OUT POS VHP harus berada pada bulan stok yang sama.";
  }
  if (/RECONCILE_ITEM_MISMATCH/.test(message)) {
    return "Catatan keluar manual dan data OUT POS VHP harus untuk barang yang sama.";
  }
  if (/RECONCILE_INVALID_MANUAL|RECONCILE_INVALID_VHP/.test(message)) {
    return "Hanya catatan keluar manual yang dapat dicocokkan dengan data OUT POS VHP.";
  }
  if (/ALREADY_RECONCILED/.test(message)) {
    return "Catatan manual ini sudah pernah dicocokkan dengan data VHP.";
  }
  if (/VHP_TRANSFER_ALREADY_CLAIMED/.test(message)) {
    return "Transfer otomatis VHP ini sudah pernah dipasangkan dengan catatan manual lain.";
  }
  if (/VHP_TRANSFER_READONLY/.test(message)) {
    return "Catatan transfer otomatis dari VHP tidak dapat diubah atau dihapus secara manual.";
  }
  if (/RECONCILE_STORE_MISMATCH/.test(message)) {
    return "Departemen pengirim dan tujuan transfer manual harus sama dengan transfer otomatis VHP.";
  }
  if (/TRANSFER_NOT_FOUND/.test(message)) {
    return "Data transfer yang dipilih tidak ditemukan.";
  }
  if (/MOVEMENT_NOT_FOUND/.test(message)) {
    return "Catatan transaksi yang dipilih tidak ditemukan.";
  }
  if (/INVALID_CONTENT/.test(message)) {
    return "Isi kemasan (content) barang harus lebih dari 0.";
  }
  return message;
}

function invalidateDailyInventoryCaches(propertyId: string) {
  invalidateTags(INVALIDATION_GROUPS.forSheetsMutation(propertyId));
  clearKnowledgeGraphGroundingMemo();
  revalidatePath("/");
  revalidatePath("/data-sheets");
  revalidatePath("/knowledge-graph");
}

/** Mencari Master Barang VHP (terbuka untuk akun berhak Daily Inventory, termasuk devita & gm; tertutup untuk Marketing & Direksi). */
export async function searchVhpMasterItemsAction(input: {
  query?: string;
  mainGroupNo?: number | null;
  subgroupNo?: number | null;
  limit?: number;
  offset?: number;
}): Promise<{ ok: true; data: VhpMasterSearchResult } | { ok: false; error: string }> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return { ok: false, error: "Silakan login terlebih dahulu." };
  }
  if (!getUserCapabilities(me.username).canAccessDailyInventory) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  try {
    const data = await searchVhpMasterItems(me.propertyId, input);
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal membaca daftar Master Barang VHP.",
    };
  }
}

/** Membaca daftar grup & subgrup Master Barang VHP untuk filter pencarian. */
export async function getVhpMasterGroupsAction(): Promise<
  { ok: true; data: VhpMasterGroupsResult } | { ok: false; error: string }
> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return { ok: false, error: "Silakan login terlebih dahulu." };
  }
  if (!getUserCapabilities(me.username).canAccessDailyInventory) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  try {
    const data = await getVhpMasterGroups(me.propertyId);
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal membaca daftar grup Master Barang VHP.",
    };
  }
}

/**
 * Menambahkan 1 barang dari Master Barang VHP (`vhp_master_items`) ke bulan aktif divisi Daily Inventory
 * dengan membawa kode resmi VHP, satuan, isi kemasan (`content`), dan harga resmi VHP (`vk_preis`/`ek_aktuell`).
 */
export async function addItemFromVhpMasterAction(input: {
  store: WebStockStore;
  periodMonth: string;
  itemCode: string;
  stockAwal: number;
  priceSource?: "none" | "vk_preis" | "ek_aktuell";
  changeNote?: string | null;
}): Promise<{ ok: true; message: string; itemCode: string } | { ok: false; error: string }> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return { ok: false, error: "Silakan login terlebih dahulu." };
  }
  if (isReadOnlyUser(me.username)) {
    return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  }
  if (!isWebStockStore(input.store)) {
    return { ok: false, error: "Divisi stok tidak dikenali." };
  }
  if (!canAccessDataSheetStore(me.username, input.store)) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  if (!/^\d{4}-\d{2}-01$/.test(input.periodMonth) || !isValidIsoDate(input.periodMonth)) {
    return { ok: false, error: "Bulan stok tidak valid." };
  }
  const periodErr = validateStockPeriodNotLocked(input.periodMonth, todayISO());
  if (periodErr) return { ok: false, error: periodErr };

  const code = normalizeVhpArticleCode(input.itemCode);
  if (!code) return { ok: false, error: "Pilih barang dari Master Barang terlebih dahulu." };

  const stockAwal = Number(input.stockAwal ?? 0);
  if (!Number.isFinite(stockAwal) || stockAwal < 0) {
    return { ok: false, error: "Stok awal tidak boleh negatif." };
  }

  const trimmedNote = String(input.changeNote ?? "").trim();
  if (trimmedNote.length > 300) {
    return { ok: false, error: "Catatan maksimal 300 karakter." };
  }

  const supabase = await createClient();
  const { data: masterRow, error: masterErr } = await supabase
    .from("vhp_master_items")
    .select("item_code, item_name, unit, content, vk_preis, ek_aktuell")
    .eq("property_id", me.propertyId)
    .eq("item_code", code)
    .maybeSingle();

  if (masterErr) {
    return { ok: false, error: `Gagal memeriksa Master Barang VHP: ${masterErr.message}` };
  }
  if (!masterRow) {
    return { ok: false, error: `Barang berkode "${code}" tidak ditemukan di Master Barang VHP.` };
  }

  const vkPreis = Number(masterRow.vk_preis ?? 0);
  const ekAktuell = Number(masterRow.ek_aktuell ?? 0);
  const chosenAvg =
    input.priceSource === "none"
      ? null
      : input.priceSource === "ek_aktuell"
        ? ekAktuell > 0
          ? ekAktuell
          : vkPreis > 0
            ? vkPreis
            : null
        : vkPreis > 0
          ? vkPreis
          : ekAktuell > 0
            ? ekAktuell
            : null;
  const chosenLast = input.priceSource === "none" ? null : ekAktuell > 0 ? ekAktuell : chosenAvg;
  const contentVal = Number(masterRow.content ?? 1);

  const { error: rpcErr } = await supabase.rpc("upsert_web_stock_item", {
    p_store: input.store,
    p_period_month: input.periodMonth,
    p_item_code: String(masterRow.item_code),
    p_item_name: String(masterRow.item_name),
    p_unit: masterRow.unit ? String(masterRow.unit) : null,
    p_stock_awal: stockAwal,
    p_average_price: chosenAvg,
    p_expected_version: null,
    p_mode: "create",
    p_change_note: trimmedNote || `Tambah dari Master Barang VHP (${String(masterRow.item_code)})`,
    p_content: Number.isFinite(contentVal) && contentVal > 0 ? contentVal : 1,
    p_last_price: chosenLast,
  });

  if (rpcErr) {
    if (/ITEM_CODE_EXISTS/.test(rpcErr.message)) {
      return {
        ok: false,
        error: `Barang "${String(masterRow.item_name)}" (${code}) sudah ada pada daftar ${storeDisplayName(input.store)} bulan ini.`,
      };
    }
    return { ok: false, error: `Gagal menambahkan barang dari Master VHP: ${translateVhpInventoryRpcError(rpcErr.message)}` };
  }

  invalidateDailyInventoryCaches(me.propertyId);
  return {
    ok: true,
    itemCode: String(masterRow.item_code),
    message: `Barang "${String(masterRow.item_name)}" (${String(masterRow.item_code)}) berhasil ditambahkan ke ${storeDisplayName(input.store)} dari Master Barang VHP.`,
  };
}

/** Mencocokkan catatan keluar manual terhadap OUT otomatis POS VHP (`out_vhp`) agar tidak terhitung ganda. */
export async function reconcileManualOutWithVhpAction(input: {
  store: WebStockStore;
  manualMovementId: string;
  vhpMovementId: string;
  changeNote?: string | null;
}): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return { ok: false, error: "Silakan login terlebih dahulu." };
  }
  if (isReadOnlyUser(me.username)) {
    return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  }
  if (!isWebStockStore(input.store)) {
    return { ok: false, error: "Divisi stok tidak dikenali." };
  }
  if (!canAccessDataSheetStore(me.username, input.store)) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  if (!input.manualMovementId?.trim() || !input.vhpMovementId?.trim()) {
    return { ok: false, error: "Data keluar manual atau OUT POS VHP tidak valid." };
  }
  const trimmedNote = String(input.changeNote ?? "").trim();
  if (trimmedNote.length > 300) {
    return { ok: false, error: "Catatan pencocokan maksimal 300 karakter." };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("reconcile_manual_out_with_vhp", {
    p_store: input.store,
    p_manual_movement_id: input.manualMovementId.trim(),
    p_vhp_movement_id: input.vhpMovementId.trim(),
    p_change_note: trimmedNote || "Cocokkan keluar manual dengan pemakaian resep POS VHP",
  });
  if (error) {
    return { ok: false, error: translateVhpInventoryRpcError(error.message) };
  }

  invalidateDailyInventoryCaches(me.propertyId);
  return {
    ok: true,
    message: "Catatan keluar manual berhasil dicocokkan dengan OUT POS VHP. Stok sudah dihitung ulang tanpa hitung ganda.",
  };
}

/** Membaca audit harian POS + COGS + daftar menu tanpa resep (terlarang untuk akun sederhana, Marketing, dan Direksi). */
export async function getVhpPosDailyAuditAction(input: {
  dateFrom: string;
  dateTo: string;
  deptNo?: number | null;
}): Promise<{ ok: true; data: VhpPosDailyAuditResult } | { ok: false; error: string }> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return { ok: false, error: "Silakan login terlebih dahulu." };
  }
  const caps = getUserCapabilities(me.username);
  if (caps.dataSheetsOnly || !caps.canAccessDailyInventory) {
    return { ok: false, error: FORBIDDEN_POS_AUDIT_MESSAGE };
  }
  if (!isValidIsoDate(input.dateFrom) || !isValidIsoDate(input.dateTo) || input.dateTo < input.dateFrom) {
    return { ok: false, error: "Rentang tanggal audit POS tidak valid." };
  }
  try {
    const data = await getVhpPosDailyAuditSummary(me.propertyId, input);
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal membaca audit POS & COGS harian.",
    };
  }
}

/** Membaca rekap pemakaian bahan hasil ledakan resep POS (preview / posted) dengan pembatasan divisi sesuai RBAC. */
export async function getVhpPosDailyConsumptionAction(input: {
  store?: WebStockStore | null;
  dateFrom: string;
  dateTo: string;
}): Promise<{ ok: true; data: VhpPosDailyConsumptionResult } | { ok: false; error: string }> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return { ok: false, error: "Silakan login terlebih dahulu." };
  }
  const caps = getUserCapabilities(me.username);
  if (caps.dataSheetsOnly || !caps.canAccessDailyInventory) {
    return { ok: false, error: FORBIDDEN_POS_AUDIT_MESSAGE };
  }
  if (input.store) {
    if (!isWebStockStore(input.store)) {
      return { ok: false, error: "Divisi stok tidak dikenali." };
    }
    if (!canAccessDataSheetStore(me.username, input.store)) {
      return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
    }
  }
  if (!isValidIsoDate(input.dateFrom) || !isValidIsoDate(input.dateTo) || input.dateTo < input.dateFrom) {
    return { ok: false, error: "Rentang tanggal pemakaian bahan tidak valid." };
  }
  try {
    const data = await getVhpPosDailyConsumption(me.propertyId, input);
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal membaca rekap pemakaian bahan POS.",
    };
  }
}

const MAX_POS_RECALC_DAYS = 31;

function inclusiveIsoDaysSpan(dateFrom: string, dateTo: string): number {
  const [fy, fm, fd] = dateFrom.split("-").map(Number);
  const [ty, tm, td] = dateTo.split("-").map(Number);
  const diffMs = Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd);
  return Math.round(diffMs / 86_400_000) + 1;
}

export type RecalculateVhpPosAuditResult =
  | {
      ok: true;
      auditCount: number;
      consumptionCount: number;
      missingRecipeCount: number;
      outPostedCount: number;
      outDeletedCount: number;
      skippedObsoleteCount?: number;
      obsoleteAlertsRemoved?: number;
      obsoleteAlertsRemaining?: number;
      autoPostOut: boolean;
      message: string;
    }
  | { ok: false; error: string };

function rangesOverlap(aFrom: string | null, aTo: string | null, bFrom: string, bTo: string): boolean {
  if (!aFrom || !aTo) return true;
  return aFrom <= bTo && aTo >= bFrom;
}

/**
 * Menghitung ulang COGS, status resep, dan perkiraan OUT bahan kasir untuk rentang tanggal [dateFrom, dateTo]
 * dari baris `vhp_pos_daily_sales_audit` tersimpan memakai katalog resep & Master Barang VHP terbaru.
 * Hanya untuk akun editor non-read-only & non-dataSheetsOnly (Awi, Trian, Demon, Farras); maksimal 31 hari & bukan masa depan.
 */
export async function recalculateVhpPosAuditAction(input: {
  dateFrom: string;
  dateTo: string;
}): Promise<RecalculateVhpPosAuditResult> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return { ok: false, error: "Silakan login terlebih dahulu." };
  }
  if (isReadOnlyUser(me.username)) {
    return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  }
  if (isDataSheetsOnlyUser(me.username)) {
    return { ok: false, error: FORBIDDEN_POS_AUDIT_MESSAGE };
  }
  if (!canEditDataSheets(me.username)) {
    return {
      ok: false,
      error: "Hanya akun editor yang dapat menjalankan Hitung Ulang OUT Kasir & COGS.",
    };
  }

  const dateFrom = String(input.dateFrom ?? "").trim();
  const dateTo = String(input.dateTo ?? "").trim();
  if (!isValidIsoDate(dateFrom) || !isValidIsoDate(dateTo) || dateTo < dateFrom) {
    return { ok: false, error: "Rentang tanggal hitung ulang tidak valid." };
  }
  const today = todayISO();
  if (dateFrom > today || dateTo > today) {
    return { ok: false, error: "Tanggal hitung ulang tidak boleh melebihi hari ini." };
  }
  if (inclusiveIsoDaysSpan(dateFrom, dateTo) > MAX_POS_RECALC_DAYS) {
    return { ok: false, error: `Rentang hitung ulang maksimal ${MAX_POS_RECALC_DAYS} hari dalam sekali proses.` };
  }

  const propertyId = me.propertyId;
  const actorUsername = me.username.trim();
  const autoPostOut = isVhpPosAutoPostOutEnabled();

  try {
    const txRes = await db.$transaction(
      async (tx) => {
        const schemaReady = await checkPosAuditSchemaReady(tx);
        if (!schemaReady) {
          return {
            ok: false as const,
            error: "Tabel audit penjualan kasir dan resep VHP belum tersedia di database.",
          };
        }

        // Ambil kunci audit POS sebelum membaca baris tersimpan agar bebas race condition dengan ingest VHP / klik ganda.
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(hashtext(${`vhp_pos_audit:${propertyId}`}))
        `;

        const existingRows = await tx.$queryRaw<
          {
            sale_date: Date | string;
            dept_no: number;
            outlet_name: string;
            art_no: number;
            item_name: string;
            qty_sold: string;
            qty_cancelled: string;
            sales_amount: string;
            is_complimentary_or_zero: boolean;
          }[]
        >`
          SELECT sale_date::text AS sale_date,
                 dept_no::int AS dept_no,
                 outlet_name,
                 art_no::int AS art_no,
                 item_name,
                 qty_sold::text AS qty_sold,
                 qty_cancelled::text AS qty_cancelled,
                 sales_amount::text AS sales_amount,
                 is_complimentary_or_zero
          FROM public.vhp_pos_daily_sales_audit
          WHERE property_id = ${propertyId}::uuid
            AND sale_date >= ${dateFrom}::date
            AND sale_date <= ${dateTo}::date
          ORDER BY sale_date ASC, dept_no ASC, art_no ASC
        `;

        if (existingRows.length === 0) {
          return {
            ok: false as const,
            error:
              "Belum ada data penjualan kasir dari VHP untuk rentang tanggal ini, sehingga belum ada yang bisa dihitung ulang.",
          };
        }

        const catalogs = await loadVhpRecipeCatalogsTx(tx, propertyId);
        if (!catalogs) {
          return {
            ok: false as const,
            error: "Daftar menu dan resep dari VHP belum tersinkron, sehingga hitung ulang belum dapat dijalankan.",
          };
        }

        const seeds: StoredPosAuditSeedRow[] = existingRows.map((r) => ({
          saleDate:
            r.sale_date instanceof Date ? r.sale_date.toISOString().slice(0, 10) : String(r.sale_date).slice(0, 10),
          deptNo: Number(r.dept_no),
          outletName: String(r.outlet_name),
          artNo: Number(r.art_no),
          itemName: String(r.item_name),
          qtySold: Number(r.qty_sold) || 0,
          qtyCancelled: Number(r.qty_cancelled) || 0,
          salesAmount: Number(r.sales_amount) || 0,
          isComplimentaryOrZero: Boolean(r.is_complimentary_or_zero),
        }));

        const rebuilt = recomputePosAuditAndConsumptionFromStoredAudit(seeds, catalogs);
        const persisted = await persistPosAuditAndConsumptionTx(tx, {
          propertyId,
          dateFrom,
          dateTo,
          built: rebuilt,
          autoPostOut,
          todayIso: today,
          actorLabel: `recalc:${actorUsername}`,
          auditTitlePrefix: "Hitung Ulang OUT Resep POS VHP",
        });

        // Selaraskan atau kosongkan pos_audit_hash pada vhp_cloud_sync_state (pos-journal) yang bertumpuk
        // agar ingest berikutnya tidak pernah melewatkan pembaruan bila resep nanti dikembalikan ke versi lama.
        const newPosAuditHash = computePosAuditAndConsumptionHash(rebuilt, autoPostOut);
        const syncTblCheck = await tx.$queryRaw<{ has_sync: string | null }[]>`
          SELECT to_regclass('public.vhp_cloud_sync_state')::text AS has_sync
        `;
        if (syncTblCheck[0]?.has_sync) {
          const syncRows = await tx.$queryRaw<{ summary: Record<string, unknown> | null }[]>`
            SELECT summary
            FROM public.vhp_cloud_sync_state
            WHERE property_id = ${propertyId}::uuid
              AND stream = 'pos-journal'
            FOR UPDATE
          `;
          const curSummary = syncRows[0]?.summary;
          if (curSummary && typeof curSummary === "object") {
            const nextSummary: Record<string, unknown> = { ...curSummary };
            let syncSummaryChanged = false;

            if (typeof nextSummary.pos_audit_hash === "string") {
              const headFrom =
                typeof nextSummary.pos_audit_from === "string"
                  ? nextSummary.pos_audit_from
                  : typeof nextSummary.date_from === "string"
                    ? nextSummary.date_from
                    : null;
              const headTo =
                typeof nextSummary.pos_audit_to === "string"
                  ? nextSummary.pos_audit_to
                  : typeof nextSummary.date_to === "string"
                    ? nextSummary.date_to
                    : null;
              if (headFrom === dateFrom && headTo === dateTo) {
                if (nextSummary.pos_audit_hash !== newPosAuditHash) {
                  nextSummary.pos_audit_hash = newPosAuditHash;
                  syncSummaryChanged = true;
                }
              } else if (rangesOverlap(headFrom, headTo, dateFrom, dateTo)) {
                delete nextSummary.pos_audit_hash;
                syncSummaryChanged = true;
              }
            }

            if (nextSummary.last_backfill && typeof nextSummary.last_backfill === "object") {
              const bf = { ...(nextSummary.last_backfill as Record<string, unknown>) };
              if (typeof bf.pos_audit_hash === "string") {
                const bfFrom =
                  typeof bf.pos_audit_from === "string"
                    ? bf.pos_audit_from
                    : typeof bf.period_start === "string"
                      ? bf.period_start
                      : null;
                const bfTo =
                  typeof bf.pos_audit_to === "string"
                    ? bf.pos_audit_to
                    : typeof bf.period_end === "string"
                      ? bf.period_end
                      : null;
                if (bfFrom === dateFrom && bfTo === dateTo) {
                  if (bf.pos_audit_hash !== newPosAuditHash) {
                    bf.pos_audit_hash = newPosAuditHash;
                    nextSummary.last_backfill = bf;
                    syncSummaryChanged = true;
                  }
                } else if (rangesOverlap(bfFrom, bfTo, dateFrom, dateTo)) {
                  delete bf.pos_audit_hash;
                  nextSummary.last_backfill = bf;
                  syncSummaryChanged = true;
                }
              }
            }

            if (syncSummaryChanged) {
              await tx.$executeRaw`
                UPDATE public.vhp_cloud_sync_state
                SET summary = ${JSON.stringify(nextSummary)}::jsonb,
                    version = version + 1,
                    updated_at = now()
                WHERE property_id = ${propertyId}::uuid
                  AND stream = 'pos-journal'
              `;
            }
          }
        }

        const affectedMonths = [
          ...new Set([
            `${dateFrom.slice(0, 7)}-01`,
            `${dateTo.slice(0, 7)}-01`,
            ...rebuilt.consumptionRows.map((c) => c.periodMonth),
          ]),
        ];
        const obsoleteSync = await syncObsoleteRecipeAlertsFromConsumptionTx(tx, propertyId, affectedMonths);

        const missingRecipeCount = new Set(
          rebuilt.auditRows
            .filter((r) => r.costStatus === "missing_recipe")
            .map((r) => `${r.deptNo}:${r.artNo}`),
        ).size;

        return {
          ok: true as const,
          auditCount: persisted.auditCount,
          consumptionCount: persisted.consumptionCount,
          missingRecipeCount,
          outPostedCount: persisted.outPostedCount,
          outDeletedCount: persisted.outDeletedCount,
          skippedObsoleteCount: persisted.skippedObsoleteCount,
          obsoleteAlertsRemoved: obsoleteSync.removedCount,
          obsoleteAlertsRemaining: obsoleteSync.remainingCount,
        };
      },
      { maxWait: 10_000, timeout: 45_000 },
    );

    if (!txRes.ok) {
      return txRes;
    }

    invalidateTags([
      ...INVALIDATION_GROUPS.forSheetsMutation(propertyId),
      CACHE_TAGS.vhpSales(propertyId),
    ]);
    clearKnowledgeGraphGroundingMemo();
    revalidatePath("/data-sheets");
    if (txRes.outPostedCount > 0 || txRes.outDeletedCount > 0) {
      revalidatePath("/");
    }

    const modeNote = autoPostOut
      ? txRes.outPostedCount > 0 && txRes.outDeletedCount > 0
        ? `, ${txRes.outPostedCount.toLocaleString("id-ID")} baris OUT dipotong dan ${txRes.outDeletedCount.toLocaleString("id-ID")} baris usang dibersihkan dari stok harian`
        : txRes.outPostedCount > 0
          ? `, ${txRes.outPostedCount.toLocaleString("id-ID")} baris OUT dipotong ke stok harian`
          : txRes.outDeletedCount > 0
            ? `, ${txRes.outDeletedCount.toLocaleString("id-ID")} baris OUT usang dibersihkan dari stok harian`
            : ", tidak ada baris OUT baru yang dipotong ke stok harian"
      : " (Mode Pratinjau)";
    const obsoleteHeldNote =
      autoPostOut && txRes.skippedObsoleteCount > 0
        ? ` (${txRes.skippedObsoleteCount.toLocaleString("id-ID")} baris bahan kode lama ditahan sampai resep VHP diperbarui)`
        : "";
    const obsoleteResolvedNote =
      txRes.obsoleteAlertsRemoved > 0
        ? `, ${txRes.obsoleteAlertsRemoved.toLocaleString("id-ID")} kode bahan lama selesai dibereskan`
        : "";
    const missingNote =
      txRes.missingRecipeCount > 0
        ? `, ${txRes.missingRecipeCount.toLocaleString("id-ID")} menu belum punya resep`
        : ", semua menu sudah punya resep";

    return {
      ok: true,
      auditCount: txRes.auditCount,
      consumptionCount: txRes.consumptionCount,
      missingRecipeCount: txRes.missingRecipeCount,
      outPostedCount: txRes.outPostedCount,
      outDeletedCount: txRes.outDeletedCount,
      skippedObsoleteCount: txRes.skippedObsoleteCount,
      obsoleteAlertsRemoved: txRes.obsoleteAlertsRemoved,
      obsoleteAlertsRemaining: txRes.obsoleteAlertsRemaining,
      autoPostOut,
      message: `Hitung ulang selesai: ${txRes.auditCount.toLocaleString("id-ID")} baris penjualan kasir dan ${txRes.consumptionCount.toLocaleString("id-ID")} baris perkiraan bahan keluar diperbarui${missingNote}${obsoleteResolvedNote}${modeNote}${obsoleteHeldNote}.`,
    };
  } catch (err) {
    console.error("[vhp-inventory] Gagal hitung ulang OUT Kasir & COGS:", err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      error: "Gagal menghitung ulang data OUT Kasir & COGS. Coba ulangi beberapa saat lagi.",
    };
  }
}

/** Membaca ringkasan riwayat barang masuk (Receiving VHP & manual) serta transfer lintas departemen sesuai hak akses. */
export async function getReceivingHistorySummaryAction(input: {
  dateFrom: string;
  dateTo: string;
  store?: WebStockStore | null;
}): Promise<{ ok: true; data: ReceivingHistorySummaryResult } | { ok: false; error: string }> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return { ok: false, error: "Silakan login terlebih dahulu." };
  }
  const caps = getUserCapabilities(me.username);
  if (caps.dashboardOnly) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  const allowedStores = caps.allowedDataSheetTabs.filter((t): t is WebStockStore => isWebStockStore(t));
  if (allowedStores.length === 0) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  if (input.store) {
    if (!isWebStockStore(input.store)) {
      return { ok: false, error: "Divisi stok tidak dikenali." };
    }
    if (!canAccessDataSheetStore(me.username, input.store)) {
      return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
    }
  }
  if (!isValidIsoDate(input.dateFrom) || !isValidIsoDate(input.dateTo) || input.dateTo < input.dateFrom) {
    return { ok: false, error: "Rentang tanggal barang masuk tidak valid." };
  }
  try {
    const data = await getReceivingHistorySummary(me.propertyId, {
      allowedStores,
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
      storeFilter: input.store ?? null,
    });
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal membaca ringkasan barang masuk.",
    };
  }
}

/** Mencocokkan transfer manual terhadap transfer otomatis VHP (`vhp_sync`) agar tidak terhitung ganda. */
export async function reconcileManualTransferWithVhpAction(input: {
  manualTransferId: string;
  vhpTransferId: string;
  changeNote?: string | null;
}): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return { ok: false, error: "Silakan login terlebih dahulu." };
  }
  if (isReadOnlyUser(me.username)) {
    return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  }
  if (!canEditDataSheets(me.username)) {
    return { ok: false, error: "Akses pencocokan transfer hanya diizinkan untuk akun editor Data Sheets." };
  }
  const manualId = String(input.manualTransferId ?? "").trim();
  const vhpId = String(input.vhpTransferId ?? "").trim();
  if (!manualId || !vhpId || manualId === vhpId) {
    return { ok: false, error: "Data transfer manual atau transfer VHP tidak valid." };
  }
  const trimmedNote = String(input.changeNote ?? "").trim();
  if (trimmedNote.length > 300) {
    return { ok: false, error: "Catatan pencocokan maksimal 300 karakter." };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("reconcile_manual_transfer_with_vhp", {
    p_manual_transfer_id: manualId,
    p_vhp_transfer_id: vhpId,
    p_change_note: trimmedNote || "Cocokkan transfer manual dengan transfer otomatis VHP",
  });
  if (error) {
    return { ok: false, error: translateVhpInventoryRpcError(error.message) };
  }

  invalidateDailyInventoryCaches(me.propertyId);
  return {
    ok: true,
    message: "Transfer manual berhasil dicocokkan dengan transfer VHP. Stok sudah dihitung ulang tanpa hitung ganda.",
  };
}

/** Membaca daftar peringatan Audit Malam Stok vs VHP sesuai hak akses RBAC akun aktif. */
export async function getVhpInventoryAuditAlertsAction(input: {
  periodMonth: string;
  category?: VhpInventoryAuditAlertCategory | null;
}): Promise<{ ok: true; data: VhpInventoryAuditAlertsResult } | { ok: false; error: string }> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return { ok: false, error: "Silakan login terlebih dahulu." };
  }
  if (!/^\d{4}-\d{2}-01$/.test(input.periodMonth) || !isValidIsoDate(input.periodMonth)) {
    return { ok: false, error: "Bulan audit tidak valid." };
  }
  const caps = getUserCapabilities(me.username);
  if (caps.dashboardOnly || !caps.canAccessDailyInventory) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }
  const allowedStores = caps.allowedDataSheetTabs.filter((t): t is WebStockStore => isWebStockStore(t));
  const includeGlobal = caps.canAccessDailyInventory && !caps.dataSheetsOnly;
  const allowedStockDiffCategories: ReadonlySet<string> = new Set(STOCK_DIFFERENCE_CATEGORIES);

  if (caps.dataSheetsOnly && input.category && !allowedStockDiffCategories.has(input.category)) {
    return { ok: false, error: FORBIDDEN_POS_AUDIT_MESSAGE };
  }
  if (allowedStores.length === 0 && !includeGlobal) {
    return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
  }

  try {
    const data = await getVhpInventoryAuditAlerts(me.propertyId, {
      periodMonth: input.periodMonth,
      allowedStores,
      includeGlobal,
      category: input.category ?? null,
    });
    if (caps.dataSheetsOnly) {
      return {
        ok: true,
        data: {
          ...data,
          alerts: data.alerts.filter((alert) => allowedStockDiffCategories.has(alert.category)),
        },
      };
    }
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal membaca peringatan audit malam stok.",
    };
  }
}
