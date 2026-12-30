import ExcelJS from "exceljs";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  downloads: [] as Array<{ bytes: Uint8Array; filename: string }>,
  downloadShouldThrow: false,
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = runtime.cursor++;
      if (!(idx in runtime.slots)) {
        runtime.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setter = (next: T | ((prev: T) => T)) => {
        const cur = runtime.slots[idx] as T;
        runtime.slots[idx] = typeof next === "function" ? (next as (prev: T) => T)(cur) : next;
      };
      return [runtime.slots[idx] as T, setter] as const;
    },
    useMemo: <T,>(factory: () => T) => factory(),
    useRef: <T,>(initial: T) => {
      const idx = runtime.cursor++;
      if (!(idx in runtime.slots)) {
        runtime.slots[idx] = { current: initial };
      }
      return runtime.slots[idx] as { current: T };
    },
    useEffect: () => undefined,
  };
});

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => ({
    type: "a",
    props: { href, children },
  }),
}));

vi.mock("@/lib/export/client-xlsx", async () => {
  const actual = await vi.importActual<typeof import("@/lib/export/client-xlsx")>("@/lib/export/client-xlsx");
  return {
    ...actual,
    downloadClientXlsx: (bytes: Uint8Array, filename: string) => {
      if (runtime.downloadShouldThrow) {
        throw new Error("Simulated blob failure");
      }
      runtime.downloads.push({ bytes, filename });
    },
  };
});

import type { GmDailyMonitorData } from "@/lib/gm/daily-monitor";
import { GmDailyMonitorView } from "./gm-daily-monitor-view";

function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ").replace(/\s+/g, " ");
  if (isValidElement(node)) {
    const el = node as ReactElement<{ children?: ReactNode }>;
    return textOf(el.props.children);
  }
  return "";
}

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: ReactElement<Record<string, unknown>>[] = [],
): ReactElement<Record<string, unknown>>[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (isValidElement(node)) {
    const el = node as ReactElement<Record<string, unknown>>;
    if (predicate(el)) out.push(el);
    findElements(el.props.children as ReactNode, predicate, out);
  }
  return out;
}

function makeMonitorDataWith75Rows(): GmDailyMonitorData {
  return {
    todayIso: "2026-12-30",
    periodMonth: "2026-12-01",
    vhpSync: {
      available: true,
      rawStatus: "ok",
      badgeTone: "ok",
      badgeLabel: "Aman",
      lastSyncedAt: "2026-12-30T03:07:00Z",
      businessDate: "2026-12-30",
      latestAuditDate: "2026-12-29",
      occupancy: null,
    },
    pakTrian: {
      missingRecipeCount: 0,
      obsoleteIngredientCount: 0,
      tempCodeCount: 0,
      totalCogsIssues: 0,
      vhpDiffCount: 75,
      missingMenus: [],
      obsoleteIngredients: [],
      tempCodeItems: [],
      outgoingDiscrepancies: Array.from({ length: 75 }, (_, i) => ({
        key: `out-${i + 1}`,
        transferDate: `2026-12-${String((i % 28) + 1).padStart(2, "0")}`,
        fromStore: i === 0 ? "bar" : "dbc",
        toStore: i === 0 ? "dbc" : "bar",
        fromStoreLabel: i === 0 ? "Bar" : "DBC",
        toStoreLabel: i === 0 ? "DBC" : "Bar",
        itemCode: `2201${String(i + 1).padStart(3, "0")}`,
        itemName: `Barang Outgoing ${i + 1}`,
        unit: "Btl",
        manualQty: i + 1,
        vhpQty: 0,
        diffQty: i + 1,
        kind: "only_manual" as const,
        kindLabel: "Belum diinput di VHP",
        docNos: [],
        actorUsernames: [i === 0 ? "supomo" : i === 1 ? "amy" : "fadli"],
        actorLabel: i === 0 ? "Supomo" : i === 1 ? "Amy" : "Fadli",
        departmentLabel: i === 0 ? "D'Bar" : i === 1 ? "Cost Control" : "DBC",
        summarySentence: `Ringkasan ${i + 1}`,
      })),
    },
    purchasing: {
      hasActiveSheet: false,
      sheetName: null,
      listDate: null,
      windowStart: null,
      windowEnd: null,
      totalUniqueItems: 0,
      purchasedItemCount: 0,
      unpurchasedCount: 0,
      partialCount: 0,
      overCount: 0,
      fulfillmentRatePct: null,
      outsideDmlCount: 0,
      vhpLatestPurchaseDate: null,
      outlets: [],
      unpurchasedItems: [],
      outsideItems: [],
    },
    departments: {
      totalNegativeItems: 0,
      affectedDepartmentCount: 0,
      negativeStockDepartments: [],
      staleManualInputCount: 0,
      manualInputCompliance: [],
      woAttentionCount: 0,
      woOverdueCount: 0,
      woUrgentCount: 0,
      woUnreceivedCount: 0,
      woOpenTotalCount: 0,
      attentionWorkOrders: [],
      recentMrCount: 0,
      recentMaterialRequests: [],
    },
    guestComplaints: {
      available: true,
      errorMessage: null,
      windowDays: 30,
      items: [],
    },
    waTexts: {
      pakTrian: "*Pantauan*",
      purchasing: "*DML*",
      purchasingByOutlet: {},
      departments: "*Dept*",
    },
    warnings: [],
  };
}

describe("GmDailyMonitorView klik tombol Ekspor Excel (.xlsx) Outgoing Manual", () => {
  beforeEach(() => {
    runtime.slots = [];
    runtime.cursor = 0;
    runtime.downloads = [];
    runtime.downloadShouldThrow = false;
  });

  function renderView(data: GmDailyMonitorData) {
    runtime.cursor = 0;
    return GmDailyMonitorView({ data });
  }

  it("mengunduh seluruh 75 transaksi (tidak terpotong 25) dengan 9 kolom sah terbaca ExcelJS, dan menampilkan pesan galat role='alert' saat unduhan gagal", async () => {
    const data = makeMonitorDataWith75Rows();
    const tree = renderView(data);

    const exportBtn = findElements(
      tree,
      (el) => el.type === "button" && textOf(el).includes("Ekspor Excel (.xlsx)"),
    )[0];
    expect(exportBtn).toBeDefined();
    expect(exportBtn?.props.disabled).toBe(false);

    // 1. Klik tombol ekspor -> verifikasi bytes .xlsx melalui ExcelJS memuat seluruh 75 baris + kolom Departemen
    (exportBtn?.props.onClick as () => void)();
    expect(runtime.downloads).toHaveLength(1);
    expect(runtime.downloads[0].filename).toBe("Outgoing_Manual_Belum_Masuk_VHP_30-12-2026.xlsx");

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      Buffer.from(runtime.downloads[0].bytes) as unknown as Parameters<typeof wb.xlsx.load>[0],
    );
    const ws = wb.getWorksheet("Outgoing Belum Masuk VHP");
    expect(ws?.rowCount).toBe(76); // 1 header + 75 baris penuh
    expect(ws?.getRow(2).getCell(2).value).toBe("Supomo");
    expect(ws?.getRow(2).getCell(3).value).toBe("D'Bar");
    expect(ws?.getRow(3).getCell(2).value).toBe("Amy");
    expect(ws?.getRow(3).getCell(3).value).toBe("Cost Control");
    expect(ws?.getRow(76).getCell(6).value).toBe("Barang Outgoing 75");

    // 2. Saat unduhan gagal -> menampilkan alert galat jujur tanpa crash
    runtime.downloadShouldThrow = true;
    (exportBtn?.props.onClick as () => void)();
    const treeError = renderView(data);
    const alerts = findElements(treeError, (el) => el.props.role === "alert");
    expect(alerts.some((a) => textOf(a).includes("Gagal menyiapkan file Excel (.xlsx)"))).toBe(true);
  });
});
