"use server";

import { revalidatePath } from "next/cache";
import { canAccessDataSheetStore, isDataSheetsOnlyUser, isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { todayISO } from "@/lib/format-date";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import {
  isValidIsoDate,
  isWebStockStore,
  storeDisplayName,
  validateStockPeriodNotLocked,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";
import {
  getVhpMasterGroups,
  getVhpPosDailyAuditSummary,
  getVhpPosDailyConsumption,
  searchVhpMasterItems,
  type VhpMasterGroupsResult,
  type VhpMasterSearchResult,
  type VhpPosDailyAuditResult,
  type VhpPosDailyConsumptionResult,
} from "@/lib/sheets/vhp-master-queries";
import { createClient } from "@/lib/supabase/server";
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
    return "Catatan keluar manual ini sudah pernah dicocokkan dengan data VHP.";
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

/** Mencari Master Barang VHP (terbuka untuk seluruh akun terlogin di properti, termasuk devita & gm/owner). */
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

/** Membaca audit harian POS + COGS + daftar menu tanpa resep (terlarang untuk akun khusus Data Sheets seperti devita). */
export async function getVhpPosDailyAuditAction(input: {
  dateFrom: string;
  dateTo: string;
  deptNo?: number | null;
}): Promise<{ ok: true; data: VhpPosDailyAuditResult } | { ok: false; error: string }> {
  const me = await currentUser();
  if (!me?.propertyId || !me.username?.trim()) {
    return { ok: false, error: "Silakan login terlebih dahulu." };
  }
  if (isDataSheetsOnlyUser(me.username)) {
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
  if (input.store) {
    if (!isWebStockStore(input.store)) {
      return { ok: false, error: "Divisi stok tidak dikenali." };
    }
    if (!canAccessDataSheetStore(me.username, input.store)) {
      return { ok: false, error: FORBIDDEN_STORE_MESSAGE };
    }
  } else if (isDataSheetsOnlyUser(me.username)) {
    return { ok: false, error: FORBIDDEN_POS_AUDIT_MESSAGE };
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
