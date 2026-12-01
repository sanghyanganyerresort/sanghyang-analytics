"use server";

import { revalidatePath } from "next/cache";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { clearKnowledgeGraphGroundingMemo } from "@/lib/knowledge-graph/ai-grounding";
import {
  formatLocationsSelection,
  isWebStockStore,
  storeDisplayName,
  storeItemCodePrefix,
  validateDailyMovementBatch,
  validateWebStockItem,
  type DailyMovementDraft,
  type WebStockItemInput,
  type WebStockStore,
} from "@/lib/sheets/hk-web-input";
import { syncSingleStoreSheet } from "@/lib/sheets/sync";
import { createClient } from "@/lib/supabase/server";

export type HkStockActionResult =
  | { ok: true; message: string; periodMonth?: string }
  | { ok: false; error: string; hasMovementsCount?: number };

const CONFLICT_MESSAGE = "Data barang ini baru saja diubah di tempat lain. Muat ulang halaman, lalu simpan lagi.";

function resolveStore(store?: string): WebStockStore | null {
  const s = store ?? "hk";
  return isWebStockStore(s) ? s : null;
}

function translateRpcError(message: string): string {
  if (/STOCK_ITEM_CONFLICT/.test(message)) return CONFLICT_MESSAGE;
  if (/MONTH_READONLY_SHEET/.test(message)) {
    return "Bulan ini adalah arsip Google Sheet yang terkunci. Pilih atau buka bulan mode web untuk mencatat perubahan.";
  }
  if (/LOCATION_REQUIRED/.test(message)) return "Pilih lokasi pemakaian untuk barang yang keluar.";
  if (/INVALID_QTY/.test(message)) return "Jumlah masuk atau keluar harus lebih dari 0 dan tidak boleh negatif.";
  if (/ITEM_NOT_FOUND/.test(message)) return "Barang tidak ditemukan pada bulan aktif. Muat ulang halaman lalu coba lagi.";
  if (/MOVEMENT_NOT_FOUND/.test(message)) return "Catatan transaksi tidak ditemukan atau sudah dihapus.";
  if (/CROSS_MONTH_EDIT_NOT_ALLOWED/.test(message)) return "Tanggal edit harus tetap berada di bulan yang sama.";
  if (/PGRST202|42883|could not find the function|does not exist/i.test(message)) {
    return "Fungsi database untuk fitur ini belum terpasang. Jalankan migrasi terbaru terlebih dahulu.";
  }
  return `Gagal menyimpan stok: ${message}`;
}

function invalidateAfterHkStockChange(propertyId: string) {
  invalidateTags(INVALIDATION_GROUPS.forSheetsMutation(propertyId));
  clearKnowledgeGraphGroundingMemo();
  revalidatePath("/");
  revalidatePath("/data-sheets");
  revalidatePath("/marketing");
  revalidatePath("/knowledge-graph");
  revalidatePath("/pengaturan");
}

/** Membuka bulan baru mode web untuk salah satu divisi stok, membawa stok akhir bulan terakhir sebelumnya sebagai stok awal. */
export async function openHkWebMonth(
  targetMonth: string,
  store: WebStockStore = "hk",
): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  const validStore = resolveStore(store);
  if (!validStore) return { ok: false, error: "Divisi stok tidak dikenali." };
  if (!/^\d{4}-\d{2}-01$/.test(targetMonth)) {
    return { ok: false, error: "Format bulan tidak valid." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("open_web_stock_month", {
    p_store: validStore,
    p_target_month: targetMonth,
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  const res = (data ?? {}) as { created?: boolean; copied_items?: number };
  if (res.created) {
    return {
      ok: true,
      periodMonth: targetMonth,
      message: `Bulan baru ${storeDisplayName(validStore)} berhasil dibuka di web dengan ${res.copied_items ?? 0} barang dari stok akhir bulan sebelumnya.`,
    };
  }
  return {
    ok: true,
    periodMonth: targetMonth,
    message: `Bulan ${storeDisplayName(validStore)} tersebut sudah terbuka dan siap digunakan.`,
  };
}

/** Membuka bulan berjalan secara otomatis dan idempoten untuk seluruh divisi stok yang belum membukanya. */
export async function ensureCurrentWebStockMonths(
  targetMonth: string,
  stores: WebStockStore[],
): Promise<HkStockActionResult & { openedStores?: WebStockStore[] }> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (!/^\d{4}-\d{2}-01$/.test(targetMonth)) {
    return { ok: false, error: "Format bulan tidak valid." };
  }

  const uniqueStores = [...new Set(stores)].filter((s): s is WebStockStore => isWebStockStore(s));
  if (uniqueStores.length === 0) {
    return { ok: true, periodMonth: targetMonth, openedStores: [], message: "Semua divisi sudah siap." };
  }

  const supabase = await createClient();
  const openedStores: WebStockStore[] = [];
  for (const store of uniqueStores) {
    const { data, error } = await supabase.rpc("open_web_stock_month", {
      p_store: store,
      p_target_month: targetMonth,
    });
    if (error) return { ok: false, error: translateRpcError(error.message) };
    const res = (data ?? {}) as { created?: boolean };
    if (res.created) openedStores.push(store);
  }

  invalidateAfterHkStockChange(me.propertyId);
  return {
    ok: true,
    periodMonth: targetMonth,
    openedStores,
    message:
      openedStores.length > 0
        ? `Bulan baru otomatis disiapkan untuk ${openedStores.map(storeDisplayName).join(", ")}.`
        : "Semua divisi sudah terbuka untuk bulan ini.",
  };
}

/** Menyimpan 1 atau banyak catatan masuk/keluar harian untuk divisi stok pilihan dalam transaksi atomik. */
export async function recordHkDailyMovements(input: {
  store?: WebStockStore;
  movementDate: string;
  entries: DailyMovementDraft[];
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  const validStore = resolveStore(input.store);
  if (!validStore) return { ok: false, error: "Divisi stok tidak dikenali." };

  const validated = validateDailyMovementBatch(input.movementDate, input.entries);
  if (validated.error) return { ok: false, error: validated.error };

  const supabase = await createClient();
  let totalInserted = 0;
  let savedMonth = `${input.movementDate.slice(0, 7)}-01`;
  const CHUNK_SIZE = 100;
  for (let i = 0; i < validated.entries.length; i += CHUNK_SIZE) {
    const chunk = validated.entries.slice(i, i + CHUNK_SIZE);
    const { data, error } = await supabase.rpc("record_web_stock_movements", {
      p_store: validStore,
      p_movement_date: input.movementDate,
      p_entries: chunk,
    });
    if (error) return { ok: false, error: translateRpcError(error.message) };
    const res = (data ?? {}) as { inserted?: number; period_month?: string };
    totalInserted += res.inserted ?? chunk.length;
    if (res.period_month) savedMonth = res.period_month;
  }

  invalidateAfterHkStockChange(me.propertyId);
  return {
    ok: true,
    periodMonth: savedMonth,
    message: `Tersimpan ${totalInserted} catatan harian ${storeDisplayName(validStore)} untuk tanggal ${input.movementDate}. Stok akhir sudah terhitung otomatis.`,
  };
}

/** Mengubah 1 baris catatan masuk/keluar harian pada bulan mode web. */
export async function updateHkMovement(input: {
  id: string;
  movementDate: string;
  qtyIn: number;
  qtyOut: number;
  location: string;
  note?: string | null;
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (!input.id?.trim()) return { ok: false, error: "ID catatan tidak valid." };

  const qtyIn = Number(input.qtyIn ?? 0);
  const qtyOut = Number(input.qtyOut ?? 0);
  if (!Number.isFinite(qtyIn) || !Number.isFinite(qtyOut) || qtyIn < 0 || qtyOut < 0 || (qtyIn === 0 && qtyOut === 0)) {
    return { ok: false, error: "Jumlah masuk atau keluar harus lebih dari 0 dan tidak boleh negatif." };
  }
  const location = formatLocationsSelection([String(input.location ?? "")]);
  if (qtyOut > 0 && !location) {
    return { ok: false, error: "Pilih lokasi pemakaian untuk barang yang keluar." };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("update_web_stock_movement", {
    p_movement_id: input.id,
    p_movement_date: input.movementDate,
    p_qty_in: qtyIn,
    p_qty_out: qtyOut,
    p_location: qtyOut > 0 ? location : null,
    p_note: input.note?.trim() ? input.note.trim().slice(0, 200) : null,
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  return { ok: true, message: "Catatan harian berhasil diperbarui dan stok akhir sudah dihitung ulang." };
}

/** Menghapus 1 baris catatan harian pada bulan mode web lalu menghitung ulang stok akhir. */
export async function deleteHkMovement(id: string): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  if (!id?.trim()) return { ok: false, error: "ID catatan tidak valid." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_web_stock_movement", {
    p_movement_id: id,
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  return { ok: true, message: "Catatan harian dihapus dan stok akhir sudah diperbarui." };
}

/** Menambah barang baru atau mengoreksi stok awal / satuan / harga rata-rata pada bulan mode web (dengan OCC). */
export async function saveHkWebItem(
  input: WebStockItemInput & { store?: WebStockStore },
): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  const validStore = resolveStore(input.store);
  if (!validStore) return { ok: false, error: "Divisi stok tidak dikenali." };

  const validated = validateWebStockItem(input, new Set(), storeItemCodePrefix(validStore));
  if (validated.error || !validated.item) {
    return { ok: false, error: validated.error ?? "Isian barang tidak lengkap." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("upsert_web_stock_item", {
    p_store: validStore,
    p_period_month: validated.item.periodMonth,
    p_item_code: validated.item.itemCode,
    p_item_name: validated.item.itemName,
    p_unit: validated.item.unit,
    p_stock_awal: validated.item.stockAwal,
    p_average_price: validated.item.averagePrice,
    p_expected_version: validated.item.expectedVersion,
  });
  if (error) return { ok: false, error: translateRpcError(error.message) };

  invalidateAfterHkStockChange(me.propertyId);
  const res = (data ?? {}) as { created?: boolean };
  return {
    ok: true,
    periodMonth: validated.item.periodMonth,
    message: res.created
      ? `Barang baru "${validated.item.itemName}" (${validated.item.itemCode}) berhasil ditambahkan.`
      : `Perubahan stok awal / harga "${validated.item.itemName}" berhasil disimpan.`,
  };
}

/** Menghapus 1 barang dari bulan mode web; bila barang punya transaksi harian bulan ini, meminta konfirmasi ulang terlebih dahulu. */
export async function deleteHkWebItem(input: {
  store?: WebStockStore;
  periodMonth: string;
  itemCode: string;
  forceWithMovements?: boolean;
}): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  const validStore = resolveStore(input.store);
  if (!validStore) return { ok: false, error: "Divisi stok tidak dikenali." };
  if (!/^\d{4}-\d{2}-01$/.test(input.periodMonth)) {
    return { ok: false, error: "Format bulan tidak valid." };
  }
  const code = String(input.itemCode ?? "").trim();
  if (!code) return { ok: false, error: "Pilih barang yang ingin dihapus terlebih dahulu." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("delete_web_stock_item", {
    p_store: validStore,
    p_period_month: input.periodMonth,
    p_item_code: code,
    p_force_with_movements: Boolean(input.forceWithMovements),
  });
  if (error) {
    const movMatch = /ITEM_HAS_MOVEMENTS:(\d+)/.exec(error.message);
    if (movMatch) {
      const count = Number(movMatch[1]);
      return {
        ok: false,
        hasMovementsCount: count,
        error: `Barang ini sudah punya ${count} catatan masuk/keluar di bulan ini. Tekan "Hapus beserta catatannya" bila Anda yakin ingin menghapus semuanya.`,
      };
    }
    return { ok: false, error: translateRpcError(error.message) };
  }

  invalidateAfterHkStockChange(me.propertyId);
  const res = (data ?? {}) as { item_name?: string; deleted_movements?: number };
  const extra =
    res.deleted_movements && res.deleted_movements > 0
      ? ` beserta ${res.deleted_movements} catatan hariannya`
      : "";
  return {
    ok: true,
    periodMonth: input.periodMonth,
    message: `Barang "${res.item_name ?? code}" berhasil dihapus dari ${storeDisplayName(validStore)}${extra}.`,
  };
}

/**
 * Menarik ulang Google Sheet bulan arsip (misal November) untuk 1 divisi stok
 * dan otomatis memperbarui stok awal di bulan mode web berikutnya tanpa menghapus catatan web.
 */
export async function pullStoreSheetAndRefreshOpening(
  store: WebStockStore = "hk",
): Promise<HkStockActionResult> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Silakan login terlebih dahulu." };
  const validStore = resolveStore(store);
  if (!validStore) return { ok: false, error: "Divisi stok tidak dikenali." };

  const target = process.env.SHEETS_PROPERTY_ID?.trim();
  if (!target) return { ok: false, error: "Pengaturan Google Sheet belum aktif di server." };
  if (me.propertyId !== target) return { ok: false, error: "Google Sheet ini bukan milik properti Anda." };

  try {
    const res = await syncSingleStoreSheet(target, validStore);
    if (res.status === "error" || res.status === "not_configured") {
      return { ok: false, error: res.message };
    }

    invalidateAfterHkStockChange(me.propertyId);

    const carried = res.carryOver ?? [];
    const updated = carried.reduce((s, c) => s + c.updatedItems, 0);
    const inserted = carried.reduce((s, c) => s + c.insertedItems, 0);
    const name = storeDisplayName(validStore);

    if (carried.length === 0) {
      return {
        ok: true,
        message:
          res.status === "changed"
            ? `Data Google Sheet ${name} berhasil ditarik terbaru. Klik Buka bulan Desember jika sudah siap mulai mencatat di web.`
            : `Data Google Sheet ${name} sudah paling baru (tidak ada perubahan).`,
      };
    }

    if (updated > 0 || inserted > 0) {
      return {
        ok: true,
        message: `Data terbaru ${name} berhasil ditarik. Stok awal bulan aktif ikut diperbarui (${updated} barang berubah, ${inserted} barang baru) dan catatan harian web tetap aman.`,
      };
    }

    return {
      ok: true,
      message: `Data ${name} sudah dicek ke Google Sheet. Stok awal bulan aktif sudah cocok dengan angka akhir bulan sebelumnya.`,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Gagal menarik data Google Sheet." };
  }
}
