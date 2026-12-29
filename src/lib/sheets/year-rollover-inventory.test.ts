import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const reactState = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effects: [] as Array<() => void | (() => void)>,
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = reactState.cursor++;
      if (!(idx in reactState.slots)) {
        reactState.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const cur = reactState.slots[idx] as T;
        reactState.slots[idx] = typeof next === "function" ? (next as (prev: T) => T)(cur) : next;
      };
      return [reactState.slots[idx] as T, setState] as const;
    },
    useMemo: <T,>(factory: () => T) => factory(),
    useRef: <T,>(initial: T) => {
      const idx = reactState.cursor++;
      if (!(idx in reactState.slots)) {
        reactState.slots[idx] = { current: initial };
      }
      return reactState.slots[idx] as { current: T };
    },
    useEffect: (fn: () => void | (() => void)) => {
      reactState.effects.push(fn);
    },
    useTransition: () => [false, (fn: () => void | Promise<void>) => { void fn(); }] as const,
  };
});

const routerMocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => routerMocks,
}));

const cacheRuntime = vi.hoisted(() => ({
  client: null as unknown,
  keyHistory: [] as string[][],
  invalidatedTags: [] as string[][],
  revalidatedPaths: [] as string[],
}));

vi.mock("next/cache", () => ({
  revalidatePath: (path: string) => {
    cacheRuntime.revalidatedPaths.push(path);
  },
}));

vi.mock("@/lib/cache/cached", () => ({
  withPropertySupabaseCache: async <T,>(opts: {
    keyParts: readonly string[];
    query: (supabase: unknown) => Promise<T>;
  }) => {
    cacheRuntime.keyHistory.push([...opts.keyParts]);
    return opts.query(cacheRuntime.client);
  },
  invalidateTags: (tags: string[]) => {
    cacheRuntime.invalidatedTags.push([...tags]);
  },
}));

const authRuntime = vi.hoisted(() => ({
  user: { id: "u-trian", role: "staff", propertyId: "11111111-1111-4111-8111-111111111111", username: "trian" },
  rpc: vi.fn(),
  today: "2027-01-01",
}));

vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => authRuntime.user,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: authRuntime.rpc,
  }),
}));

vi.mock("@/lib/format-date", async () => {
  const actual = await vi.importActual<typeof import("@/lib/format-date")>("@/lib/format-date");
  return {
    ...actual,
    todayISO: () => authRuntime.today,
  };
});

vi.mock("@/lib/knowledge-graph/ai-grounding", () => ({
  clearKnowledgeGraphGroundingMemo: vi.fn(),
}));

const actionMocks = vi.hoisted(() => ({
  getVhpPosDailyAuditAction: vi.fn(),
  getVhpPosDailyConsumptionAction: vi.fn(),
  recalculateVhpPosAuditAction: vi.fn(),
  getVhpInventoryAuditAlertsAction: vi.fn(),
}));

vi.mock("@/lib/actions/vhp-inventory", () => actionMocks);

import {
  computeOutgoingDay1To8Discrepancies,
  isVhpAutoSyncPeriodOpen,
  previousPeriodMonthIso,
  VHP_AUTO_SYNC_GRACE_DAYS,
} from "./hk-web-input";
import {
  getHkItems,
  getHkMovements,
  getOutgoingDay1To8DiscrepanciesForProperty,
  getStoreMonths,
  getStoreWebMeta,
} from "./queries";
import { getVhpInventoryAuditAlerts } from "./vhp-master-queries";
import { ensureCurrentWebStockMonths } from "@/lib/actions/hk-stock";
import { CheckCogsSection } from "@/app/(app)/data-sheets/check-cogs-section";
import { OutCogsSection } from "@/app/(app)/data-sheets/out-cogs-section";
import { DmlSection } from "@/app/(app)/data-sheets/dml-section";

const PROP = "11111111-1111-4111-8111-111111111111";

function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ").replace(/\s+/g, " ");
  if (isValidElement(node)) {
    const el = node as ReactElement<{ children?: ReactNode }>;
    if (typeof el.type === "function") {
      return textOf((el.type as (props: Record<string, unknown>) => ReactNode)(el.props as Record<string, unknown>));
    }
    return textOf(el.props.children);
  }
  return "";
}

function findElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findElement(child, predicate);
      if (hit) return hit;
    }
    return null;
  }
  if (isValidElement(node)) {
    const el = node as ReactElement<Record<string, unknown>>;
    if (predicate(el)) return el;
    return findElement(el.props.children as ReactNode, predicate);
  }
  return null;
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

function createFilterableSupabaseMock(tables: Record<string, Array<Record<string, unknown>>>) {
  const queried: Array<{ table: string; eqs: Array<[string, unknown]>; lts: Array<[string, unknown]>; gtes: Array<[string, unknown]>; ltes: Array<[string, unknown]> }> = [];

  const client = {
    from: (table: string) => {
      const eqs: Array<[string, unknown]> = [];
      const ins: Array<[string, readonly unknown[]]> = [];
      const lts: Array<[string, unknown]> = [];
      const gtes: Array<[string, unknown]> = [];
      const ltes: Array<[string, unknown]> = [];
      const isNulls: Array<[string, unknown]> = [];
      let orderCol: string | null = null;
      let orderAsc = true;

      const execute = async (from?: number, to?: number) => {
        queried.push({ table, eqs: [...eqs], lts: [...lts], gtes: [...gtes], ltes: [...ltes] });
        const source = [...(tables[table] ?? [])];
        const filtered = source.filter((row) => {
          for (const [col, val] of eqs) {
            if (col === "property_id") continue;
            if (row[col] !== val) return false;
          }
          for (const [col, vals] of ins) {
            if (!vals.includes(row[col])) return false;
          }
          for (const [col, val] of lts) {
            if (String(row[col] ?? "") >= String(val)) return false;
          }
          for (const [col, val] of gtes) {
            if (String(row[col] ?? "") < String(val)) return false;
          }
          for (const [col, val] of ltes) {
            if (String(row[col] ?? "") > String(val)) return false;
          }
          for (const [col, val] of isNulls) {
            if (val === null && row[col] !== null && row[col] !== undefined) return false;
          }
          return true;
        });

        if (orderCol) {
          filtered.sort((a, b) => {
            const av = String(a[orderCol!] ?? "");
            const bv = String(b[orderCol!] ?? "");
            return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }

        const slice = from !== undefined && to !== undefined ? filtered.slice(from, to + 1) : filtered;
        return { data: slice, count: filtered.length, error: null };
      };

      const builder = {
        select: () => builder,
        eq: (col: string, val: unknown) => {
          eqs.push([col, val]);
          return builder;
        },
        in: (col: string, vals: readonly unknown[]) => {
          ins.push([col, vals]);
          return builder;
        },
        lt: (col: string, val: unknown) => {
          lts.push([col, val]);
          return builder;
        },
        gte: (col: string, val: unknown) => {
          gtes.push([col, val]);
          return builder;
        },
        lte: (col: string, val: unknown) => {
          ltes.push([col, val]);
          return builder;
        },
        is: (col: string, val: unknown) => {
          isNulls.push([col, val]);
          return builder;
        },
        or: () => builder,
        not: () => builder,
        order: (col: string, cfg?: { ascending?: boolean }) => {
          if (!orderCol) {
            orderCol = col;
            orderAsc = cfg?.ascending ?? true;
          }
          return builder;
        },
        range: (from: number, to: number) => execute(from, to),
        limit: () => execute(),
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
          execute().then(resolve, reject),
      };
      return builder;
    },
  };

  return { client, queried };
}

describe("Rollover pergantian tahun 2026 -> 2027 (Inventory, Audit VHP, Outgoing, Cache & UI)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheRuntime.keyHistory = [];
    cacheRuntime.invalidatedTags = [];
    cacheRuntime.revalidatedPaths = [];
    reactState.slots = [];
    reactState.cursor = 0;
    reactState.effects = [];
    authRuntime.today = "2027-01-01";
    authRuntime.user = { id: "u-trian", role: "staff", propertyId: PROP, username: "trian" };
  });

  it("isVhpAutoSyncPeriodOpen selaras ADR-015 (+8 hari tgl 1–8 & activeVhpInventoryPeriodMonth) pada 2026-12-31 s.d. 2027-01-12 tanpa pernah membuka bulan masa depan", () => {
    expect(VHP_AUTO_SYNC_GRACE_DAYS).toBe(8);
    expect(previousPeriodMonthIso("2027-01-01")).toBe("2026-12-01");
    expect(previousPeriodMonthIso("2027-01-08")).toBe("2026-12-01");

    // 2026-12-31: Des 2026 terbuka, Jan 2027 (masa depan) ditolak
    expect(isVhpAutoSyncPeriodOpen("2026-12-01", "2026-12-31")).toBe(true);
    expect(isVhpAutoSyncPeriodOpen("2027-01-01", "2026-12-31")).toBe(false);
    expect(isVhpAutoSyncPeriodOpen("2027-01-01", "2026-12-31", 8, "2026-12-01")).toBe(false);

    // 2027-01-01, 2027-01-04, 2027-01-08 (tgl 1–8 tutup buku): Des 2026 dan Jan 2027 sama-sama terbuka
    for (const day of ["2027-01-01", "2027-01-04", "2027-01-08"]) {
      expect(isVhpAutoSyncPeriodOpen("2026-12-01", day), day).toBe(true);
      expect(isVhpAutoSyncPeriodOpen("2027-01-01", day), day).toBe(true);
      expect(isVhpAutoSyncPeriodOpen("2027-02-01", day), day).toBe(false);
    }

    // 2027-01-09 (mulai tgl 9, acuan tunggal VHP): Des 2026 tertutup secara default, tetapi tetap terbuka bila Close Inventory VHP masih di Des 2026
    expect(isVhpAutoSyncPeriodOpen("2026-12-01", "2027-01-09")).toBe(false);
    expect(isVhpAutoSyncPeriodOpen("2026-12-01", "2027-01-09", 8, "2026-12-01")).toBe(true);
    expect(isVhpAutoSyncPeriodOpen("2026-12-01", "2027-01-12", 8, "2026-12-01")).toBe(true);
    expect(isVhpAutoSyncPeriodOpen("2026-11-01", "2027-01-12", 8, "2026-12-01")).toBe(false);
    // Bulan masa depan tetap ditolak walau >= activeVhpInventoryPeriodMonth
    expect(isVhpAutoSyncPeriodOpen("2027-02-01", "2027-01-12", 8, "2026-12-01")).toBe(false);
  });

  it("Lonceng Outgoing pada tgl 1–8 Jan 2027 tetap memantau Outgoing manual Des 2026 yang belum masuk VHP, sambil menyembunyikan tgl 1–8 Jan 2027, lalu beralih ke Jan 2027 mulai tgl 9", async () => {
    const transfers = [
      {
        transfer_date: "2026-12-30",
        from_store: "main",
        to_store: "kitchen",
        item_code: "1100001",
        item_name: "Ayam Fillet",
        unit: "Kg",
        qty: 5,
        doc_no: null,
        source: "web_manual",
        status: "posted",
        reconciled_by_transfer_id: null,
        created_by_username: "gita",
      },
      {
        transfer_date: "2027-01-02",
        from_store: "main",
        to_store: "bar",
        item_code: "2200001",
        item_name: "Air Mineral",
        unit: "Ctn",
        qty: 3,
        doc_no: null,
        source: "web_manual",
        status: "posted",
        reconciled_by_transfer_id: null,
        created_by_username: "fadli",
      },
    ];

    const { client } = createFilterableSupabaseMock({
      sheet_stock_transfers: transfers,
      vhp_transfer_staging: [],
    });
    cacheRuntime.client = client;

    // 2026-12-31: memantau Des 2026
    const onDec31 = await getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2026-12-31");
    expect(onDec31.map((d) => d.transferDate)).toEqual(["2026-12-30"]);

    // 2027-01-01, 2027-01-04, 2027-01-08: tetap memantau 2026-12-30, menyembunyikan 2027-01-02
    for (const day of ["2027-01-01", "2027-01-04", "2027-01-08"]) {
      const diffs = await getOutgoingDay1To8DiscrepanciesForProperty(PROP, day);
      expect(diffs.map((d) => ({ date: d.transferDate, code: d.itemCode, actors: d.actorUsernames })), day).toEqual([
        { date: "2026-12-30", code: "1100001", actors: ["gita"] },
      ]);
    }

    // 2027-01-09: beralih ke bulan berjalan 2027-01 (ADR-015)
    const onJan09 = await getOutgoingDay1To8DiscrepanciesForProperty(PROP, "2027-01-09");
    expect(onJan09.map((d) => ({ date: d.transferDate, code: d.itemCode, actors: d.actorUsernames }))).toEqual([
      { date: "2027-01-02", code: "2200001", actors: ["fadli"] },
    ]);

    // Fungsi murni computeOutgoingDay1To8Discrepancies juga konsisten
    expect(
      computeOutgoingDay1To8Discrepancies({
        todayIso: "2027-01-04",
        manualTransfers: [
          { transfer_date: "2026-12-31", from_store: "main", to_store: "kitchen", item_code: "1100005", item_name: "Bawang", unit: "Kg", qty: 2, created_by_username: "gita" },
          { transfer_date: "2027-01-03", from_store: "main", to_store: "kitchen", item_code: "1100006", item_name: "Garam", unit: "Kg", qty: 1, created_by_username: "gita" },
        ],
        vhpTransfers: [],
      }).map((d) => d.transferDate),
    ).toEqual(["2026-12-31"]);
  });

  it("getVhpInventoryAuditAlerts melakukan fallback dinamis ke Des 2026 saat Jan 2027 belum diaudit (1–8 Jan), dan berhenti fallback begitu audit Jan 2027 selesai (9 Jan)", async () => {
    const decAlert = {
      id: "al-dec-obs",
      audit_date: "2026-12-31",
      period_month: "2026-12-01",
      store: null,
      category: "obsolete_recipe_ingredient",
      severity: "warning",
      item_code: "2201020",
      item_name: "Tequilla Jose Cuervo 750Ml",
      sheet_qty: 2,
      vhp_qty: 0,
      delta_qty: -2,
      summary_text: "Bahan kode lama",
      details: { unit: "Btl", outlets: ["d'Bar Karaoke & DBC"] },
      vhp_synced_at: "2026-12-31T02:00:00Z",
    };

    // Skenario 1 (tgl 1–8 Jan): audit Jan 2027 belum jalan (vhp_cloud_sync_state masih Des 2026) -> fallback ke 2026-12-01
    const mockPending = createFilterableSupabaseMock({
      vhp_inventory_audit_alerts: [decAlert],
      vhp_cloud_sync_state: [
        { stream: "inventory-audit", status: "ok", summary: { period_month: "2026-12-01" } },
      ],
    });
    cacheRuntime.client = mockPending.client;

    const fallbackRes = await getVhpInventoryAuditAlerts(PROP, {
      periodMonth: "2027-01-01",
      allowedStores: ["main", "bar"],
      includeGlobal: true,
      category: "obsolete_recipe_ingredient",
    });
    expect(fallbackRes.schemaReady).toBe(true);
    expect(fallbackRes.periodMonth).toBe("2027-01-01");
    expect(fallbackRes.effectivePeriodMonth).toBe("2026-12-01");
    expect(fallbackRes.alerts.map((a) => a.item_code)).toEqual(["2201020"]);

    // Skenario 2 (tgl 9 Jan): audit Jan 2027 sudah selesai & bersih (0 alert di 2027-01-01) -> TIDAK fallback ke Des 2026
    const mockDoneClean = createFilterableSupabaseMock({
      vhp_inventory_audit_alerts: [decAlert],
      vhp_cloud_sync_state: [
        { stream: "inventory-audit", status: "ok", summary: { period_month: "2027-01-01" } },
      ],
    });
    cacheRuntime.client = mockDoneClean.client;

    const cleanJanRes = await getVhpInventoryAuditAlerts(PROP, {
      periodMonth: "2027-01-01",
      allowedStores: ["main", "bar"],
      includeGlobal: true,
      category: "obsolete_recipe_ingredient",
    });
    expect(cleanJanRes.schemaReady).toBe(true);
    expect(cleanJanRes.periodMonth).toBe("2027-01-01");
    expect(cleanJanRes.effectivePeriodMonth).toBe("2027-01-01");
    expect(cleanJanRes.alerts).toEqual([]);

    // Skenario 3 (bulan historis bersih 0-alert): sync audit sudah maju ke 2027-02-01, request 2027-01-01 -> tetap bersih, TIDAK fallback ke 2026-12-01
    const mockLaterClean = createFilterableSupabaseMock({
      vhp_inventory_audit_alerts: [decAlert],
      vhp_cloud_sync_state: [
        { stream: "inventory-audit", status: "ok", summary: { period_month: "2027-02-01" } },
      ],
    });
    cacheRuntime.client = mockLaterClean.client;

    const historicalCleanRes = await getVhpInventoryAuditAlerts(PROP, {
      periodMonth: "2027-01-01",
      allowedStores: ["main", "bar"],
      includeGlobal: true,
      category: "obsolete_recipe_ingredient",
    });
    expect(historicalCleanRes.schemaReady).toBe(true);
    expect(historicalCleanRes.periodMonth).toBe("2027-01-01");
    expect(historicalCleanRes.effectivePeriodMonth).toBe("2027-01-01");
    expect(historicalCleanRes.alerts).toEqual([]);
  });

  it("skalabilitas cache O(1): getStoreMonths, getHkItems, getHkMovements, dan getStoreWebMeta membatasi query & cache per bulan terpilih tanpa memindai 10 tahun sekaligus", async () => {
    const mock = createFilterableSupabaseMock({
      sheet_hk_months: [
        { store: "main", period_month: "2026-11-01", input_mode: "sheet", updated_at: "2026-11-30T16:00:00Z" },
        { store: "main", period_month: "2026-12-01", input_mode: "web", updated_at: "2026-12-31T16:00:00Z" },
        { store: "main", period_month: "2027-01-01", input_mode: "web", updated_at: "2027-01-04T08:00:00Z" },
      ],
      sheet_hk_items: [
        { id: "i-dec", store: "main", period_month: "2026-12-01", row_no: 1, item_code: "1100001", item_name: "Ayam", unit: "Kg", stock_awal: 10, total_in: 0, total_out: 0, stock_akhir: 10, average_price: 40000, stock_value: 400000, version: 2 },
        { id: "i-jan", store: "main", period_month: "2027-01-01", row_no: 1, item_code: "1100001", item_name: "Ayam", unit: "Kg", stock_awal: 10, total_in: 5, total_out: 0, stock_akhir: 15, average_price: 40000, stock_value: 600000, version: 3 },
      ],
      sheet_hk_movements: [
        { id: "m-dec", store: "main", period_month: "2026-12-01", movement_date: "2026-12-20", item_code: "1100001", day: 20, qty_in: 2, qty_out: 0, location: null, note: "Des", movement_kind: "in_manual" },
        { id: "m-jan", store: "main", period_month: "2027-01-01", movement_date: "2027-01-04", item_code: "1100001", day: 4, qty_in: 5, qty_out: 0, location: null, note: "Jan", movement_kind: "in_manual" },
      ],
    });
    cacheRuntime.client = mock.client;

    const months = await getStoreMonths(PROP, "main");
    expect(months).toEqual(["2026-11-01", "2026-12-01", "2027-01-01"]);
    expect(cacheRuntime.keyHistory.at(-1)).toEqual(["sheets-store-months-v1", "main"]);

    // monthsOnly tidak pernah menyentuh sheet_hk_items maupun sheet_hk_movements
    mock.queried.length = 0;
    const monthsMeta = await getStoreWebMeta(PROP, "main", { monthsOnly: true });
    expect(Object.keys(monthsMeta.monthModes)).toEqual(["2026-11-01", "2026-12-01", "2027-01-01"]);
    expect(mock.queried.map((q) => q.table)).toEqual(["sheet_hk_months"]);
    expect(cacheRuntime.keyHistory.at(-1)).toEqual(["sheets-store-web-meta-months", "main"]);

    // Query per bulan hanya mengambil 2027-01-01
    const janItems = await getHkItems(PROP, "main", "2027-01-01");
    expect(janItems.map((i) => i.period_month)).toEqual(["2027-01-01"]);
    expect(cacheRuntime.keyHistory.at(-1)).toEqual(["sheets-hk-items-v2", "main", "2027-01-01"]);

    const janMovs = await getHkMovements(PROP, "main", "2027-01-01");
    expect(janMovs.map((m) => m.id)).toEqual(["m-jan"]);
    expect(cacheRuntime.keyHistory.at(-1)).toEqual(["sheets-hk-movements-v2", "main", "2027-01-01"]);

    const janWebMeta = await getStoreWebMeta(PROP, "main", "2027-01-01");
    expect(Object.keys(janWebMeta.monthModes)).toEqual(["2026-11-01", "2026-12-01", "2027-01-01"]);
    expect(janWebMeta.itemVersions).toEqual({ "2027-01-01|1100001": 3 });
    expect(Object.keys(janWebMeta.movementNotes)).toEqual(["m-jan"]);
    expect(cacheRuntime.keyHistory.at(-1)).toEqual(["sheets-store-web-meta-v3", "main", "2027-01-01"]);
  });

  it("ensureCurrentWebStockMonths memakai RPC batch open_web_stock_months_batch dan tetap menginvalidasi cache via try/finally saat fallback gagal di tengah jalan", async () => {
    authRuntime.today = "2027-01-01";

    // 1. Jalur batch 0142 sukses dalam 1 panggilan RPC
    authRuntime.rpc.mockResolvedValueOnce({ data: ["hk", "main"], error: null });
    const batchOk = await ensureCurrentWebStockMonths("2027-01-01", ["hk", "main", "bar"]);
    expect(batchOk.ok).toBe(true);
    if (batchOk.ok) expect(batchOk.openedStores).toEqual(["hk", "main"]);
    expect(authRuntime.rpc).toHaveBeenCalledWith("open_web_stock_months_batch", {
      p_stores: ["hk", "main", "bar"],
      p_target_month: "2027-01-01",
    });
    expect(cacheRuntime.invalidatedTags.length).toBe(1);

    // 2. Fallback sekuensial bila RPC batch belum terpasang (PGRST202): store ke-1 terbuka, store ke-2 gagal -> cache TETAP diinvalidasi
    cacheRuntime.invalidatedTags = [];
    authRuntime.rpc
      .mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "Could not find the function open_web_stock_months_batch" } })
      .mockResolvedValueOnce({ data: { created: true }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "db connection reset" } });

    const partialFail = await ensureCurrentWebStockMonths("2027-01-01", ["hk", "main"]);
    expect(partialFail.ok).toBe(false);
    expect(cacheRuntime.invalidatedTags.length).toBe(1);
    expect(cacheRuntime.revalidatedPaths).toContain("/data-sheets");
  });

  it("UI CheckCogsSection & OutCogsSection menampilkan 'Acuan audit VHP: Des 2026' pada 1–8 Jan 2027 dan tidak salah menampilkan 'Pratinjau' untuk bahan kode lama yang ditahan backend", async () => {
    actionMocks.getVhpPosDailyAuditAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [],
        totals: { totalSales: 0, totalCogs: 0, costedCount: 0, missingRecipeCount: 0, packageHeaderCount: 0, openItemCount: 0 },
      },
    });
    actionMocks.getVhpPosDailyConsumptionAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        rows: [
          {
            id: "cons-jan-obs",
            sale_date: "2027-01-04",
            period_month: "2027-01-01",
            dept_no: 3,
            outlet_name: "d'Bar Karaoke & DBC",
            target_store: "bar",
            item_code: "2201020",
            item_name: "Tequilla Jose Cuervo 750Ml",
            unit: "Btl",
            content_snapshot: 1,
            qty_consumed: 1,
            unit_cost_snapshot: 450_000,
            total_cogs: 450_000,
            menu_breakdown: [{ artNo: 3100, itemName: "Tequila Shot", recipeNo: 201009, qtySold: 3, qtyConsumed: 1, cogs: 450_000 }],
            posted_movement_id: null,
            posted_status: "preview",
          },
        ],
      },
    });
    actionMocks.getVhpInventoryAuditAlertsAction.mockResolvedValue({
      ok: true,
      data: {
        schemaReady: true,
        periodMonth: "2027-01-01",
        effectivePeriodMonth: "2026-12-01",
        alerts: [
          {
            id: "al-dec-tequila",
            audit_date: "2026-12-31",
            period_month: "2026-12-01",
            store: null,
            category: "obsolete_recipe_ingredient",
            severity: "warning",
            item_code: "2201020",
            item_name: "Tequilla Jose Cuervo 750Ml",
            sheet_qty: 2,
            vhp_qty: 0,
            delta_qty: -2,
            summary_text: "Bahan kode lama",
            details: { unit: "Btl", outlets: ["d'Bar Karaoke & DBC"], is_fresh_dml: false },
            vhp_synced_at: "2026-12-31T02:00:00Z",
          },
        ],
      },
    });

    // CheckCogsSection pada 2027-01-04 menampilkan acuan audit Des 2026
    reactState.slots = [];
    reactState.cursor = 0;
    reactState.effects = [];
    CheckCogsSection({ todayIso: "2027-01-04", canEdit: false, readOnly: true });
    for (const eff of reactState.effects.splice(0)) eff();
    await flushMicrotasks();

    reactState.cursor = 0;
    const checkTree = CheckCogsSection({ todayIso: "2027-01-04", canEdit: false, readOnly: true });
    expect(textOf(checkTree)).toContain("Acuan audit VHP: Des 2026");

    // OutCogsSection pada 2027-01-04 menampilkan acuan audit Des 2026 DAN menandai baris konsumsi Jan 2027 sebagai Ditahan (Kode Lama), bukan Pratinjau
    reactState.slots = [];
    reactState.cursor = 0;
    reactState.effects = [];
    OutCogsSection({ todayIso: "2027-01-04", canEdit: false, readOnly: true, autoPostOutEnabled: true });
    for (const eff of reactState.effects.splice(0)) eff();
    await flushMicrotasks();

    reactState.cursor = 0;
    const outInitTree = OutCogsSection({ todayIso: "2027-01-04", canEdit: false, readOnly: true, autoPostOutEnabled: true });
    expect(textOf(outInitTree)).toContain("Acuan audit VHP: Des 2026");

    const consBtn = findElement(
      outInitTree,
      (el) => el.type === "button" && textOf(el.props.children as ReactNode).includes("Pemakaian Bahan dari Kasir (1)"),
    );
    expect(consBtn).not.toBeNull();
    (consBtn!.props.onClick as () => void)();

    reactState.cursor = 0;
    const outConsTree = OutCogsSection({ todayIso: "2027-01-04", canEdit: false, readOnly: true, autoPostOutEnabled: true });
    const consText = textOf(outConsTree);
    expect(consText).toContain("Ditahan (Kode Lama)");
    expect(consText).not.toContain("Pratinjau");
  });

  it("DmlSection menampilkan tahun (DD/MM/YY) pada lencana 'Masuk Susulan' saat pembelian susulan melintasi pergantian tahun 2026 -> 2027", () => {
    reactState.slots = [];
    reactState.cursor = 0;
    const sheet = {
      sheet_name: "28-12-26",
      list_date: "2026-12-28",
      total_request: 500_000,
      sheet_grand_total: 500_000,
      line_count: 1,
      outlets: [{ outlet: "Main Store", total: 500_000, sheetSubtotal: 500_000, lineCount: 1 }],
      warnings: [],
    };
    const tree = DmlSection({
      sheets: [sheet],
      selected: sheet,
      lines: [
        {
          row_no: 1,
          outlet: "Main Store",
          item_code: "1100001",
          item_name: "Ayam Fillet",
          unit: "Kg",
          price: 50_000,
          soh: 0,
          qty_req: 10,
          total: 500_000,
          purchase_channel: "Online",
          note: null,
        },
      ],
      vhpPurchases: {
        dateFrom: "2026-12-29",
        dateTo: "2027-01-02",
        rows: [],
        lateTrackingFrom: "2027-01-03",
        lateTrackingTo: "2027-01-12",
        lateRows: [
          {
            receive_date: "2027-01-05",
            supplier_name: "TOKO ONLINE",
            art_no: "1100001",
            description: "Ayam Fillet",
            unit: "Kg",
            qty: 10,
            amount: 500_000,
            doc_no: null,
            source: "vhp_closed",
          },
        ],
        vhpLastSyncedAt: "2027-01-05T03:00:00Z",
        vhpBusinessDate: "2027-01-05",
        vhpClosedMaxDate: "2027-01-05",
      },
      todayIso: "2027-01-05",
    });

    const text = textOf(tree);
    expect(text).toContain("Masuk Susulan · 05/01/27");
  });
});
