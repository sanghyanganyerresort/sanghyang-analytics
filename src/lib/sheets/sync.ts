import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseDmlSheet, parseDmlSheetDate, type DmlSheet, type SheetRow } from "./dml-parser";
import { parseHkWorkbook, type HkMonth, type HkParseResult } from "./hk-parser";
import {
  findSheetToWebTransitions,
  planOpeningStockCarryOver,
  type CarryOverMonthMeta,
  type CarryOverPrevItem,
  type CarryOverTargetItem,
} from "./hk-web-input";
import { downloadSheetXlsx, isOutletStore, sheetFileId, SHEET_SOURCES, tabKey, type SheetSource, type StockStore } from "./source";
import { previousMonth } from "./month-name";
import { parseOutletTab } from "./outlet-sheets";
import { dropImplausibleValues, nameUnnamedStockTab, parseBeverageStore, priceTabRows, withPriceTab } from "./store-sheets";
import { readWorkbookRows } from "./workbook-reader";

export interface SourceSyncResult {
  source: SheetSource | "vhp_cloud";
  label: string;
  status: "changed" | "unchanged" | "error" | "not_configured";
  message: string;
}

/** Gudang yang mendukung pengelolaan input langsung di aplikasi web (bulan mode 'web' dilindungi dari timpaan tarikan Google Sheet). */
export const WEB_MANAGED_STORES: ReadonlySet<StockStore> = new Set([
  "hk",
  "main",
  "bev",
  "eng",
  "kitchen",
  "sg_food",
  "sg_bev",
  "bar",
  "dbc",
  "bistro",
  "security",
  "spa",
  "banquet",
  "laundry",
  "hrd",
  "souvenir",
  "sport",
  "admin",
  "sales",
  "front_office",
]);

type Admin = ReturnType<typeof createAdminClient>;

const MAX_STORED_WARNINGS = 300;
/** DML sheets per RPC call, to keep each request body well under a few MB. */
const DML_SHEETS_PER_CALL = 8;
const ADMIN_PAGE = 1000;

async function fetchAllAdminRows<T>(
  what: string,
  pageFn: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; count: number | null; error: { message: string } | null }>,
): Promise<T[]> {
  const first = await pageFn(0, ADMIN_PAGE - 1);
  if (first.error) throw new Error(`${what} gagal dibaca: ${first.error.message}`);
  const all = [...((first.data ?? []) as T[])];
  const total = first.count ?? all.length;
  if (all.length < ADMIN_PAGE || total <= ADMIN_PAGE) return all;

  const rest = await Promise.all(
    Array.from({ length: Math.ceil(total / ADMIN_PAGE) - 1 }, (_, i) =>
      pageFn((i + 1) * ADMIN_PAGE, (i + 2) * ADMIN_PAGE - 1),
    ),
  );
  for (const r of rest) {
    if (r.error) throw new Error(`${what} gagal dibaca: ${r.error.message}`);
    all.push(...((r.data ?? []) as T[]));
  }
  return all;
}

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function writeState(admin: Admin, row: Record<string, unknown>) {
  const { error } = await admin.from("sheet_sync_state").upsert(row, { onConflict: "property_id,source" });
  if (error) throw new Error(`Status sinkron gagal disimpan: ${error.message}`);
}

const monthStart = (month: string) => `${month}-01`;

function hkItemPayload(m: HkMonth) {
  return m.items.map((i) => ({
    period_month: monthStart(m.month),
    row_no: i.rowNo,
    item_code: i.itemCode,
    item_name: i.itemName,
    unit: i.unit,
    content: i.content,
    stock_awal: i.stockAwal,
    total_in: i.totalIn,
    total_out: i.totalOut,
    stock_akhir: i.stockAkhir,
    average_price: i.averagePrice,
    last_price: i.lastPrice,
    stock_value: i.stockValue,
  }));
}

function hkMovementPayload(m: HkMonth) {
  return m.movements.map((mv) => ({
    period_month: monthStart(m.month),
    movement_date: mv.date,
    item_code: mv.itemCode,
    day: mv.day,
    qty_in: mv.qtyIn,
    qty_out: mv.qtyOut,
    location: mv.location,
  }));
}

/** What one pull shares between sources: today (WIB) and a VHP price list for the sheet without one. */
interface PullContext {
  today: string;
  priceRows: SheetRow[] | null;
  /** Workbooks (including failed fetches) cached per fileId for this pull so shared files are fetched once. */
  workbookPromises?: Map<string, Promise<Map<string, SheetRow[]>>>;
}

async function workbookRows(ctx: PullContext, fileId: string): Promise<Map<string, SheetRow[]>> {
  ctx.workbookPromises ??= new Map();
  let pending = ctx.workbookPromises.get(fileId);
  if (!pending) {
    pending = downloadSheetXlsx(fileId).then((buf) => readWorkbookRows(buf, () => true));
    // Prevent unhandled rejection warnings when callers await later or skip on error.
    pending.catch(() => {});
    ctx.workbookPromises.set(fileId, pending);
  }
  return pending;
}

/**
 * Resolves the pre-web archive month ("YYYY-MM") for undated single-tab sheets so that once a store
 * transitions to web input (or on day 8+ when an archive tab has not moved on), pulls stay anchored
 * to the archive month instead of colliding with or deleting prior months.
 */
export function resolveArchiveAnchorMonth(
  storedRows: ReadonlyArray<{ period_month: string; input_mode?: string }>,
  store: StockStore,
  today: string,
): string | null {
  const webMonths = storedRows
    .filter((r) => r.input_mode === "web")
    .map((r) => String(r.period_month).slice(0, 7))
    .sort();
  const sheetMonths = storedRows
    .filter((r) => r.input_mode !== "web")
    .map((r) => String(r.period_month).slice(0, 7))
    .sort();

  if (webMonths.length > 0) {
    const earliestWeb = webMonths[0];
    const latestSheetBeforeWeb = [...sheetMonths].reverse().find((m) => m < earliestWeb);
    return latestSheetBeforeWeb ?? previousMonth(earliestWeb);
  }

  const todayMonth = today.slice(0, 7);
  if (isOutletStore(store)) {
    const latestArchive = [...sheetMonths].reverse().find((m) => m < todayMonth);
    if (latestArchive) return latestArchive;
  }
  return null;
}

export function monthContentHash(m: HkMonth): string {
  return sha256({ s: m.sheetName, i: m.items, mv: m.movements, w: m.warnings });
}

/**
 * Parses a store workbook against stored month metadata and prevents untouched undated single-tab
 * archives (e.g. tab LH / Sheet1 whose calendar clock crossed day 25+) from fabricating duplicate
 * future months when the spreadsheet content is byte-for-byte identical to the latest stored archive.
 */
export function parseStoreForSync(
  store: StockStore,
  sheets: Map<string, SheetRow[]>,
  ctx: Pick<PullContext, "today" | "priceRows">,
  storedRows: ReadonlyArray<{ period_month: string; content_hash: string; input_mode?: string }>,
): { parsed: HkParseResult; undated: boolean; hashes: Map<string, string> } {
  const anchorArchiveMonth = resolveArchiveAnchorMonth(storedRows, store, ctx.today);
  const { parsed: rawParsed, undated } = parseStore(store, sheets, ctx, anchorArchiveMonth);
  let parsed = dropImplausibleValues(rawParsed);

  const hasWebMonth = storedRows.some((r) => r.input_mode === "web");
  const sheetRowsSorted = storedRows
    .filter((r) => r.input_mode !== "web")
    .sort((a, b) => String(a.period_month).localeCompare(String(b.period_month)));
  const latestSheetRow = sheetRowsSorted[sheetRowsSorted.length - 1];

  if (undated && !hasWebMonth && latestSheetRow && parsed.months.length === 1) {
    const latestMonth = String(latestSheetRow.period_month).slice(0, 7);
    if (parsed.months[0].month > latestMonth) {
      const anchored = dropImplausibleValues(parseStore(store, sheets, ctx, latestMonth).parsed);
      if (anchored.months.length === 1 && monthContentHash(anchored.months[0]) === latestSheetRow.content_hash) {
        parsed = anchored;
      }
    }
  }

  const hashes = new Map(parsed.months.map((m) => [m.month, monthContentHash(m)]));
  return { parsed, undated, hashes };
}

/** Reads one stock sheet into month tabs; Main Store, Engineering and the beverage store differ from HK (store-sheets.ts). */
function parseStore(
  store: StockStore,
  sheets: Map<string, SheetRow[]>,
  ctx: PullContext,
  anchorArchiveMonth: string | null,
): { parsed: HkParseResult; undated: boolean } {
  if (isOutletStore(store)) {
    const wanted = SHEET_SOURCES.find((s) => s.source === store)!.tab!;
    const entry = [...sheets].find(([name]) => tabKey(name) === tabKey(wanted));
    if (!entry) throw new Error(`Tab "${wanted}" tidak ditemukan di sheet. Tab yang ada: ${[...sheets.keys()].join(", ")}.`);
    const result = parseOutletTab(entry[0], entry[1], ctx.today, { anchorArchiveMonth });
    return { parsed: result, undated: Boolean(result.undated) };
  }
  if (store === "bev") {
    const result = parseBeverageStore(sheets, ctx.today, anchorArchiveMonth);
    return { parsed: result, undated: Boolean(result.undated) };
  }
  const named = store === "hk" ? { sheets, warnings: [] } : nameUnnamedStockTab(sheets, ctx.today, anchorArchiveMonth);
  const parsed = parseHkWorkbook(store === "eng" ? withPriceTab(named.sheets, ctx.priceRows) : named.sheets);
  return {
    parsed: { ...parsed, warnings: [...named.warnings, ...parsed.warnings] },
    undated: named.warnings.length > 0,
  };
}

export interface OpeningCarryOverSummary {
  targetMonth: string;
  updatedItems: number;
  insertedItems: number;
}

async function carryOverSheetClosingToWebOpening(
  admin: Admin,
  propertyId: string,
  store: StockStore,
): Promise<OpeningCarryOverSummary[]> {
  const { data: monthRows, error: mErr } = await admin
    .from("sheet_hk_months")
    .select("period_month, input_mode")
    .eq("property_id", propertyId)
    .eq("store", store)
    .order("period_month", { ascending: true });
  if (mErr) {
    // Bila migrasi 0090 belum terpasang (kolom input_mode tidak ada), lewati carry-over dengan aman.
    if (mErr.code === "42703" || mErr.code === "PGRST204") return [];
    throw new Error(`Daftar bulan stok ${store} gagal dibaca: ${mErr.message}`);
  }

  const normalized: CarryOverMonthMeta[] = (monthRows ?? []).map((r) => ({
    period_month: String(r.period_month),
    input_mode: (r as { input_mode?: string }).input_mode === "web" ? "web" : "sheet",
  }));
  const transitions = findSheetToWebTransitions(normalized);
  if (transitions.length === 0) return [];

  const summaries: OpeningCarryOverSummary[] = [];

  for (const { sourceMonth, targetMonth } of transitions) {
    const prevItems = await fetchAllAdminRows<CarryOverPrevItem>(`Stok akhir bulan ${sourceMonth}`, (from, to) =>
      admin
        .from("sheet_hk_items")
        .select("row_no, item_code, item_name, unit, content, stock_akhir, average_price, last_price", { count: "exact" })
        .eq("property_id", propertyId)
        .eq("store", store)
        .eq("period_month", sourceMonth)
        .order("id", { ascending: true })
        .range(from, to),
    );

    // Baca target berikut kolom opening_locked & price_locked (migrasi 0092) bila sudah terpasang agar opname/harga manual tidak ditimpa.
    let targetItems: CarryOverTargetItem[] = [];
    const firstTargetWithLock = await admin
      .from("sheet_hk_items")
      .select("id, row_no, item_code, stock_awal, average_price, last_price, version, opening_locked, price_locked", {
        count: "exact",
      })
      .eq("property_id", propertyId)
      .eq("store", store)
      .eq("period_month", targetMonth)
      .order("id", { ascending: true })
      .range(0, ADMIN_PAGE - 1);
    if (firstTargetWithLock.error) {
      if (firstTargetWithLock.error.code === "42703" || firstTargetWithLock.error.code === "PGRST204") {
        targetItems = await fetchAllAdminRows<CarryOverTargetItem>(`Stok awal bulan ${targetMonth}`, (from, to) =>
          admin
            .from("sheet_hk_items")
            .select("id, row_no, item_code, stock_awal, average_price, last_price, version", { count: "exact" })
            .eq("property_id", propertyId)
            .eq("store", store)
            .eq("period_month", targetMonth)
            .order("id", { ascending: true })
            .range(from, to),
        );
      } else {
        throw new Error(`Stok awal bulan ${targetMonth} gagal dibaca: ${firstTargetWithLock.error.message}`);
      }
    } else {
      targetItems = [...((firstTargetWithLock.data ?? []) as CarryOverTargetItem[])];
      const total = firstTargetWithLock.count ?? targetItems.length;
      if (targetItems.length >= ADMIN_PAGE && total > ADMIN_PAGE) {
        const rest = await Promise.all(
          Array.from({ length: Math.ceil(total / ADMIN_PAGE) - 1 }, (_, i) =>
            admin
              .from("sheet_hk_items")
              .select("id, row_no, item_code, stock_awal, average_price, last_price, version, opening_locked, price_locked")
              .eq("property_id", propertyId)
              .eq("store", store)
              .eq("period_month", targetMonth)
              .order("id", { ascending: true })
              .range((i + 1) * ADMIN_PAGE, (i + 2) * ADMIN_PAGE - 1),
          ),
        );
        for (const r of rest) {
          if (r.error) throw new Error(`Stok awal bulan ${targetMonth} gagal dibaca: ${r.error.message}`);
          targetItems.push(...((r.data ?? []) as CarryOverTargetItem[]));
        }
      }
    }

    // Baca daftar kode barang yang sengaja dihapus di bulan web agar tidak bangkit lagi saat tarikan Google Sheet.
    const deletedCodes = new Set<string>();
    const firstDeleted = await admin
      .from("sheet_hk_deleted_items")
      .select("item_code", { count: "exact" })
      .eq("property_id", propertyId)
      .eq("store", store)
      .eq("period_month", targetMonth)
      .order("item_code", { ascending: true })
      .range(0, ADMIN_PAGE - 1);
    if (firstDeleted.error) {
      const missingTombstone =
        firstDeleted.error.code === "42P01" ||
        firstDeleted.error.code === "PGRST205" ||
        /sheet_hk_deleted_items/i.test(firstDeleted.error.message);
      if (!missingTombstone) {
        throw new Error(`Daftar barang terhapus bulan ${targetMonth} gagal dibaca: ${firstDeleted.error.message}`);
      }
    } else {
      const deletedRows = [...((firstDeleted.data ?? []) as Array<{ item_code: string }>)];
      const totalDeleted = firstDeleted.count ?? deletedRows.length;
      if (deletedRows.length >= ADMIN_PAGE && totalDeleted > ADMIN_PAGE) {
        const restDeleted = await Promise.all(
          Array.from({ length: Math.ceil(totalDeleted / ADMIN_PAGE) - 1 }, (_, i) =>
            admin
              .from("sheet_hk_deleted_items")
              .select("item_code")
              .eq("property_id", propertyId)
              .eq("store", store)
              .eq("period_month", targetMonth)
              .order("item_code", { ascending: true })
              .range((i + 1) * ADMIN_PAGE, (i + 2) * ADMIN_PAGE - 1),
          ),
        );
        for (const r of restDeleted) {
          if (r.error) throw new Error(`Daftar barang terhapus bulan ${targetMonth} gagal dibaca: ${r.error.message}`);
          deletedRows.push(...((r.data ?? []) as Array<{ item_code: string }>));
        }
      }
      for (const row of deletedRows) {
        deletedCodes.add(row.item_code);
      }
    }

    const plan = planOpeningStockCarryOver(prevItems, targetItems, deletedCodes);

    if (plan.inserts.length > 0) {
      const { error: insErr } = await admin.from("sheet_hk_items").insert(
        plan.inserts.map((item) => ({
          property_id: propertyId,
          store,
          period_month: targetMonth,
          row_no: item.row_no,
          item_code: item.item_code,
          item_name: item.item_name,
          unit: item.unit,
          content: item.content,
          stock_awal: item.stock_awal,
          total_in: 0,
          total_out: 0,
          stock_akhir: item.stock_awal,
          average_price: item.average_price,
          last_price: item.last_price,
          stock_value:
            item.average_price !== null && item.average_price >= 0 && item.stock_awal >= 0
              ? item.stock_awal * item.average_price
              : null,
          version: 1,
        })),
      );
      if (insErr) throw new Error(`Barang baru dari ${sourceMonth} gagal disalin ke ${targetMonth}: ${insErr.message}`);
    }

    const appliedUpdatedCodes: string[] = [];
    if (plan.updates.length > 0) {
      const CHUNK = 25;
      for (let i = 0; i < plan.updates.length; i += CHUNK) {
        const slice = plan.updates.slice(i, i + CHUNK);
        const results = await Promise.all(
          slice.map((u) =>
            admin
              .from("sheet_hk_items")
              .update({
                stock_awal: u.stock_awal,
                average_price: u.average_price,
                last_price: u.last_price,
                version: u.version,
                updated_at: new Date().toISOString(),
              })
              .eq("id", u.id)
              .eq("property_id", propertyId)
              .eq("version", u.version - 1)
              .select("id"),
          ),
        );
        for (let idx = 0; idx < results.length; idx++) {
          const r = results[idx];
          if (r.error) {
            throw new Error(`Stok awal bulan ${targetMonth} gagal diperbarui: ${r.error.message}`);
          }
          if ((r.data?.length ?? 0) > 0) {
            appliedUpdatedCodes.push(slice[idx].item_code);
          }
        }
      }
    }

    if (appliedUpdatedCodes.length > 0 || plan.inserts.length > 0) {
      const { error: recalcErr } = await admin.rpc("recalc_web_stock_month", {
        p_property_id: propertyId,
        p_store: store,
        p_period_month: targetMonth,
      });
      if (recalcErr) throw new Error(`Hitung ulang stok akhir ${targetMonth} gagal: ${recalcErr.message}`);

      // Catat carry-over otomatis ke log audit permanen (migrasi 0092) bila tabel sudah terpasang.
      const { error: logErr } = await admin.from("sheet_audit_logs").insert({
        property_id: propertyId,
        module: "stock",
        store,
        period_key: targetMonth,
        action: "sheet_carryover",
        entity_type: "month",
        entity_id: targetMonth,
        item_code: null,
        item_name: `Carry-over ${sourceMonth} -> ${targetMonth}`,
        actor_user_id: null,
        actor_username: "system:google-sheets",
        actor_role: "system",
        summary: `Sinkron stok awal dari ${sourceMonth} ke ${targetMonth}: ${appliedUpdatedCodes.length} barang diperbarui, ${plan.inserts.length} barang baru ditambahkan (barang terkunci opname & barang dihapus tetap aman)`,
        change_note: `Tarikan Google Sheet arsip ${sourceMonth}`,
        before_data: null,
        after_data: {
          source_month: sourceMonth,
          target_month: targetMonth,
          updated_codes: appliedUpdatedCodes.slice(0, 50),
          inserted_codes: plan.inserts.slice(0, 50).map((ins) => ins.item_code),
          updated_count: appliedUpdatedCodes.length,
          inserted_count: plan.inserts.length,
        },
      });
      if (
        logErr &&
        logErr.code !== "42P01" &&
        logErr.code !== "PGRST205" &&
        !/sheet_audit_logs/i.test(logErr.message)
      ) {
        throw new Error(`Log audit carry-over ${targetMonth} gagal dicatat: ${logErr.message}`);
      }
    }

    summaries.push({
      targetMonth,
      updatedItems: appliedUpdatedCodes.length,
      insertedItems: plan.inserts.length,
    });
  }

  return summaries;
}

async function syncStore(
  admin: Admin,
  propertyId: string,
  store: StockStore,
  label: string,
  fileId: string,
  ctx: PullContext,
  options?: { forceCarryOver?: boolean },
): Promise<SourceSyncResult & { carryOver?: OpeningCarryOverSummary[] }> {
  const sheets = await workbookRows(ctx, fileId);
  // Engineering has no VHP price tab: it borrows the first one met (HK, then Main Store).
  if (!ctx.priceRows) ctx.priceRows = priceTabRows(sheets);

  // Baca bulan tersimpan & input_mode lebih dulu agar tab tak bertanggal (SG Bev, Bistro, Bar, DBC, LH, Sheet1)
  // tetap berjangkar ke bulan arsip sebelum mode web, dan bulan mode 'web' tidak pernah ditimpa/dihapus.
  let storedRows: Array<{ period_month: string; content_hash: string; input_mode?: string }> = [];
  const storedWithMode = await admin
    .from("sheet_hk_months")
    .select("period_month, content_hash, input_mode")
    .eq("property_id", propertyId)
    .eq("store", store);
  if (storedWithMode.error) {
    if (storedWithMode.error.code === "42703" || storedWithMode.error.code === "PGRST204") {
      const legacy = await admin
        .from("sheet_hk_months")
        .select("period_month, content_hash")
        .eq("property_id", propertyId)
        .eq("store", store);
      if (legacy.error) throw new Error(`Data ${label} lama gagal dibaca: ${legacy.error.message}`);
      storedRows = (legacy.data ?? []) as typeof storedRows;
    } else {
      throw new Error(`Data ${label} lama gagal dibaca: ${storedWithMode.error.message}`);
    }
  } else {
    storedRows = (storedWithMode.data ?? []) as typeof storedRows;
  }

  const { parsed, undated, hashes } = parseStoreForSync(store, sheets, ctx, storedRows);

  const webMonths = new Set(
    storedRows.filter((r) => r.input_mode === "web").map((r) => String(r.period_month).slice(0, 7)),
  );
  const storedSheetHash = new Map(
    storedRows
      .filter((r) => r.input_mode !== "web")
      .map((r) => [String(r.period_month).slice(0, 7), r.content_hash]),
  );

  // Bulan yang sudah dikelola di web tidak pernah ditimpa; begitu ada bulan web atau tab tunggal tak bertanggal
  // bergeser bulan, arsip bulan sheet lama juga tidak pernah dihapus.
  const sheetParsedMonths = parsed.months.filter((m) => !webMonths.has(m.month));
  const sheetParsedSet = new Set(sheetParsedMonths.map((m) => m.month));
  const changed = sheetParsedMonths.filter((m) => storedSheetHash.get(m.month) !== hashes.get(m.month));
  const preserveArchives = webMonths.size > 0 || undated;
  const removed = preserveArchives ? [] : [...storedSheetHash.keys()].filter((month) => !sheetParsedSet.has(month));
  const presentMonths = preserveArchives
    ? [...new Set([...storedSheetHash.keys(), ...sheetParsedMonths.map((m) => m.month)])]
    : sheetParsedMonths.map((m) => m.month);

  if (changed.length > 0 || removed.length > 0) {
    const { error } = await admin.rpc("apply_store_months", {
      p_property_id: propertyId,
      p_store: store,
      p_present: presentMonths.map((m) => monthStart(m)),
      p_months: changed.map((m) => ({
        period_month: monthStart(m.month),
        sheet_name: m.sheetName,
        content_hash: hashes.get(m.month),
        item_count: m.stats.itemCount,
        total_value: m.stats.totalValue,
        warnings: m.warnings,
      })),
      p_items: changed.flatMap(hkItemPayload),
      p_movements: changed.flatMap(hkMovementPayload),
    });
    if (error) throw new Error(`Data ${label} gagal disimpan: ${error.message}`);
  }

  // Jalankan carry-over hanya jika bulan arsip Google Sheet benar-benar berubah atau pengguna menekan "Tarik Final" secara eksplisit.
  const carryOver =
    changed.length > 0 || options?.forceCarryOver
      ? await carryOverSheetClosingToWebOpening(admin, propertyId, store)
      : [];
  const carriedUpdated = carryOver.reduce((s, c) => s + c.updatedItems, 0);
  const carriedInserted = carryOver.reduce((s, c) => s + c.insertedItems, 0);

  const { data: prev } = await admin
    .from("sheet_sync_state")
    .select("last_changed_at")
    .eq("property_id", propertyId)
    .eq("source", store)
    .maybeSingle();
  const now = new Date().toISOString();
  const isChanged = changed.length > 0 || removed.length > 0 || carriedUpdated > 0 || carriedInserted > 0;
  const warnings = [...parsed.warnings, ...parsed.months.flatMap((m) => m.warnings.map((w) => `${m.sheetName}: ${w}`))];
  await writeState(admin, {
    property_id: propertyId,
    source: store,
    status: "ok",
    content_hash: sha256([...hashes].sort()),
    last_checked_at: now,
    last_changed_at: isChanged ? now : prev?.last_changed_at ?? now,
    error: null,
    warnings: warnings.slice(0, MAX_STORED_WARNINGS),
    stats: {
      months: parsed.months.map((m) => ({ month: m.month, sheet: m.sheetName, ...m.stats, movementCount: m.movements.length })),
      priceSheet: parsed.priceSheet,
    },
  });

  const itemCount = parsed.months.reduce((n, m) => n + m.stats.itemCount, 0);
  const carryNote =
    carryOver.length > 0
      ? carriedUpdated > 0 || carriedInserted > 0
        ? `; stok awal web diperbarui (${carriedUpdated} berubah, ${carriedInserted} barang baru)`
        : "; stok awal web sudah cocok"
      : "";
  return {
    source: store,
    label,
    status: isChanged ? "changed" : "unchanged",
    message: `${parsed.months.map((m) => m.sheetName).join(", ")}: ${itemCount} item, ${warnings.length} peringatan${
      changed.length > 0 || removed.length > 0
        ? ` (${changed.length} bulan diperbarui${removed.length ? `, ${removed.length} dihapus` : ""})`
        : ""
    }${carryNote}`,
    carryOver,
  };
}

function dmlSheetPayload(s: DmlSheet, hash: string) {
  return {
    sheet_name: s.sheetName,
    list_date: s.listDate,
    content_hash: hash,
    total_request: s.totalRequest,
    sheet_grand_total: s.sheetGrandTotal,
    line_count: s.lines.length,
    outlets: s.outlets,
    warnings: s.warnings,
  };
}

function dmlLinePayload(s: DmlSheet) {
  return s.lines.map((l) => ({
    sheet_name: s.sheetName,
    list_date: s.listDate,
    row_no: l.rowNo,
    outlet: l.outlet,
    item_code: l.itemCode,
    item_name: l.itemName,
    unit: l.unit,
    price: l.price,
    soh: l.soh,
    qty_req: l.qtyReq,
    total: l.total,
    purchase_channel: l.purchaseChannel,
    note: l.note,
  }));
}

/**
 * Earliest DML list date to keep (DML_MIN_LIST_DATE, YYYY-MM-DD). Older sheets are
 * skipped and removed from the database; unset keeps every dated sheet.
 */
function dmlMinListDate(): string | null {
  const raw = process.env.DML_MIN_LIST_DATE?.trim();
  if (!raw) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error(`DML_MIN_LIST_DATE harus YYYY-MM-DD, terisi "${raw}".`);
  return raw;
}

export async function syncDmlFromSheet(admin: Admin, propertyId: string, fileId: string): Promise<SourceSyncResult> {
  const minDate = dmlMinListDate();
  const rows = await readWorkbookRows(await downloadSheetXlsx(fileId), (name) => {
    const date = parseDmlSheetDate(name);
    return date !== null && (minDate === null || date >= minDate);
  });
  if (rows.size === 0) {
    throw new Error(
      minDate
        ? `Tidak ada sheet DML bertanggal sejak ${minDate} (DML_MIN_LIST_DATE).`
        : 'Tidak ada sheet bertanggal (contoh "15-11-26") di file DML.',
    );
  }
  const sheets = [...rows].map(([name, r]) => parseDmlSheet(name, r));
  const hashes = new Map(sheets.map((s) => [s.sheetName, sha256({ l: s.lines, o: s.outlets, g: s.sheetGrandTotal, w: s.warnings })]));

  let storedRows: Array<{ sheet_name: string; list_date?: string | null; content_hash: string; input_mode?: string }> = [];
  const firstStoredWithMode = await admin
    .from("sheet_dml_sheets")
    .select("sheet_name, list_date, content_hash, input_mode", { count: "exact" })
    .eq("property_id", propertyId)
    .order("sheet_name", { ascending: true })
    .range(0, ADMIN_PAGE - 1);
  if (firstStoredWithMode.error) {
    if (firstStoredWithMode.error.code === "42703" || firstStoredWithMode.error.code === "PGRST204") {
      storedRows = await fetchAllAdminRows<typeof storedRows[number]>("Data DML lama", (from, to) =>
        admin
          .from("sheet_dml_sheets")
          .select("sheet_name, list_date, content_hash", { count: "exact" })
          .eq("property_id", propertyId)
          .order("sheet_name", { ascending: true })
          .range(from, to),
      );
    } else {
      throw new Error(`Data DML lama gagal dibaca: ${firstStoredWithMode.error.message}`);
    }
  } else {
    storedRows = [...((firstStoredWithMode.data ?? []) as typeof storedRows)];
    const totalStored = firstStoredWithMode.count ?? storedRows.length;
    if (storedRows.length >= ADMIN_PAGE && totalStored > ADMIN_PAGE) {
      const restStored = await Promise.all(
        Array.from({ length: Math.ceil(totalStored / ADMIN_PAGE) - 1 }, (_, i) =>
          admin
            .from("sheet_dml_sheets")
            .select("sheet_name, list_date, content_hash, input_mode")
            .eq("property_id", propertyId)
            .order("sheet_name", { ascending: true })
            .range((i + 1) * ADMIN_PAGE, (i + 2) * ADMIN_PAGE - 1),
        ),
      );
      for (const r of restStored) {
        if (r.error) throw new Error(`Data DML lama gagal dibaca: ${r.error.message}`);
        storedRows.push(...((r.data ?? []) as typeof storedRows));
      }
    }
  }

  const webSheets = new Set(storedRows.filter((s) => s.input_mode === "web").map((s) => s.sheet_name));
  const webDates = new Set(
    storedRows.filter((s) => s.input_mode === "web" && s.list_date).map((s) => String(s.list_date).slice(0, 10)),
  );
  const storedHash = new Map(
    storedRows.filter((s) => s.input_mode !== "web").map((s) => [s.sheet_name, s.content_hash]),
  );

  // Lindungi lembar DML mode 'web' berdasarkan nama tab maupun tanggalnya agar selaras dengan apply_dml_sheets (0092).
  const sheetManagedDml = sheets.filter((s) => !webSheets.has(s.sheetName) && !webDates.has(s.listDate));
  const sheetManagedSet = new Set(sheetManagedDml.map((s) => s.sheetName));
  const present =
    webSheets.size > 0
      ? [...new Set([...storedHash.keys(), ...sheetManagedDml.map((s) => s.sheetName)])]
      : sheetManagedDml.map((s) => s.sheetName);
  const changedSheets = sheetManagedDml.filter((s) => storedHash.get(s.sheetName) !== hashes.get(s.sheetName));
  const removed =
    webSheets.size > 0 ? [] : [...storedHash.keys()].filter((name) => !sheetManagedSet.has(name));

  const batches: DmlSheet[][] = [];
  for (let i = 0; i < changedSheets.length; i += DML_SHEETS_PER_CALL) batches.push(changedSheets.slice(i, i + DML_SHEETS_PER_CALL));
  if (batches.length === 0 && removed.length > 0) batches.push([]);
  for (const batch of batches) {
    const { error } = await admin.rpc("apply_dml_sheets", {
      p_property_id: propertyId,
      p_present: present,
      p_sheets: batch.map((s) => dmlSheetPayload(s, hashes.get(s.sheetName)!)),
      p_lines: batch.flatMap(dmlLinePayload),
    });
    if (error) throw new Error(`Data DML gagal disimpan: ${error.message}`);
  }

  const changed = changedSheets.length > 0 || removed.length > 0;
  const { data: prev } = await admin
    .from("sheet_sync_state")
    .select("last_changed_at")
    .eq("property_id", propertyId)
    .eq("source", "dml")
    .maybeSingle();
  const now = new Date().toISOString();
  const sorted = [...sheets].sort((a, b) => a.listDate.localeCompare(b.listDate));
  const warnings = sorted.flatMap((s) => s.warnings.map((w) => `${s.sheetName}: ${w}`));
  await writeState(admin, {
    property_id: propertyId,
    source: "dml",
    status: "ok",
    content_hash: sha256([...hashes].sort()),
    last_checked_at: now,
    last_changed_at: changed ? now : prev?.last_changed_at ?? now,
    error: null,
    warnings: warnings.slice(-MAX_STORED_WARNINGS),
    stats: {
      sheetCount: sheets.length,
      lineCount: sheets.reduce((n, s) => n + s.lines.length, 0),
      latestListDate: sorted.at(-1)?.listDate ?? null,
      warningCount: warnings.length,
    },
  });

  return {
    source: "dml",
    label: "DML Pembelian Outlet",
    status: changed ? "changed" : "unchanged",
    message: changed
      ? `${changedSheets.length} sheet diperbarui${removed.length ? `, ${removed.length} dihapus` : ""} dari ${sheets.length}`
      : `${sheets.length} sheet, tidak ada perubahan`,
  };
}

/**
 * Pemilik (8 Des 2026): daftar barang dan stok semua bagian diisi ulang dari stok akhir November milik
 * pemilik, lalu dikelola langsung di aplikasi. Tarikan Google Sheet untuk stok dimatikan supaya tidak
 * menghidupkan lagi barang lama; DML tetap ditarik.
 */
const STOCK_SHEET_PULL_ENABLED = false;
const STOCK_PULL_STOPPED_MESSAGE =
  "Tarikan Google Sheet untuk stok sudah dihentikan; daftar barang dan stok dikelola langsung di aplikasi.";

/** Sumber yang masih ditarik dari Google Sheet oleh jadwal mingguan dan tombol "Tarik Data Sekarang". */
export function sheetPullSources(): typeof SHEET_SOURCES {
  return STOCK_SHEET_PULL_ENABLED ? SHEET_SOURCES : SHEET_SOURCES.filter((s) => s.source === "dml");
}

/**
 * Menarik ulang 1 divisi gudang dari Google Sheet (hanya bulan arsip sheet seperti November,
 * tanpa pernah menimpa bulan mode web), lalu otomatis menyalin stok akhir ke stok awal bulan web berikutnya.
 */
export async function syncSingleStoreSheet(
  propertyId: string,
  store: StockStore,
): Promise<SourceSyncResult & { carryOver?: OpeningCarryOverSummary[] }> {
  const meta = SHEET_SOURCES.find((s) => s.source === store);
  const label = meta?.label ?? store.toUpperCase();
  if (!STOCK_SHEET_PULL_ENABLED) {
    return { source: store, label, status: "not_configured", message: STOCK_PULL_STOPPED_MESSAGE };
  }
  const admin = createAdminClient();
  const fileId = sheetFileId(store);
  if (!fileId) {
    return { source: store, label, status: "not_configured", message: "ID Google Sheet belum diisi di pengaturan server." };
  }

  const ctx: PullContext = { today: new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10), priceRows: null };

  // Engineering tidak punya tab harga sendiri; pinjam tab harga dari Main Store atau HK bila ada.
  if (store === "eng") {
    for (const donor of ["main", "hk"] as const) {
      const donorId = sheetFileId(donor);
      if (!donorId) continue;
      try {
        const donorSheets = await readWorkbookRows(await downloadSheetXlsx(donorId), () => true);
        const rows = priceTabRows(donorSheets);
        if (rows) {
          ctx.priceRows = rows;
          break;
        }
      } catch {
        // Lanjut coba sumber harga berikutnya bila salah satu gagal diunduh.
      }
    }
  }

  return syncStore(admin, propertyId, store, label, fileId, ctx, { forceCarryOver: true });
}

/**
 * Pulls every configured sheet for one property. A failing source is recorded
 * in sheet_sync_state with its error and reported; it never blocks the other.
 * Bulan yang sudah berstatus mode web (input_mode = 'web') tetap terlindungi dan
 * otomatis menerima pembaruan stok awal dari bulan arsip sheet sebelumnya (misal 30 Nov).
 */
export async function syncAllSheets(propertyId: string): Promise<SourceSyncResult[]> {
  const admin = createAdminClient();
  const results: SourceSyncResult[] = [];
  const ctx: PullContext = { today: new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10), priceRows: null };
  for (const { source, label } of sheetPullSources()) {
    try {
      const fileId = sheetFileId(source);
      if (!fileId) {
        results.push({ source, label, status: "not_configured", message: "ID sheet belum diisi di env." });
        continue;
      }
      if (source === "dml") {
        results.push(await syncDmlFromSheet(admin, propertyId, fileId));
        continue;
      }
      const res = await syncStore(admin, propertyId, source, label, fileId, ctx);
      results.push({ source: res.source, label: res.label, status: res.status, message: res.message });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({ source, label, status: "error", message });
      try {
        await writeState(admin, {
          property_id: propertyId,
          source,
          status: "error",
          error: message,
          last_checked_at: new Date().toISOString(),
        });
      } catch (stateErr) {
        results[results.length - 1].message += ` (status juga gagal disimpan: ${(stateErr as Error).message})`;
      }
    }
  }
  return results;
}
