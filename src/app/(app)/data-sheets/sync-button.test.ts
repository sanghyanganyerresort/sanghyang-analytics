import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SourceSyncResult } from "@/lib/sheets/sync";

const stateRuntime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
}));

const syncSheetsNowMock = vi.hoisted(() => vi.fn());
const routerRefreshMock = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: routerRefreshMock }),
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = stateRuntime.cursor++;
      if (!(idx in stateRuntime.slots)) {
        stateRuntime.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setter = (next: T | ((prev: T) => T)) => {
        const cur = stateRuntime.slots[idx] as T;
        stateRuntime.slots[idx] = typeof next === "function" ? (next as (prev: T) => T)(cur) : next;
      };
      return [stateRuntime.slots[idx] as T, setter] as const;
    },
    useRef: <T,>(initial: T) => {
      const idx = stateRuntime.cursor++;
      if (!(idx in stateRuntime.slots)) {
        stateRuntime.slots[idx] = { current: initial };
      }
      return stateRuntime.slots[idx] as { current: T };
    },
    useEffect: vi.fn(),
    useTransition: () => [false, (fn: () => void | Promise<void>) => { void fn(); }] as const,
  };
});

vi.mock("@/lib/actions/sheets", () => ({
  syncSheetsNow: syncSheetsNowMock,
  dataPullQueueStatus: vi.fn(),
}));

import { evaluateVhpSyncPollStatus, MAX_POLL_TICKS, nextQueueStep, resolveServedVhpFollowUp, SyncButton, VHP_POLL_INTERVAL_MS } from "./sync-button";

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

const ELEVEN_RESULTS: SourceSyncResult[] = [
  { source: "hk", label: "Inventory HK", status: "unchanged", message: "ok" },
  { source: "dml", label: "DML Pembelian Outlet", status: "unchanged", message: "ok" },
  { source: "main", label: "Inventory Main Store", status: "changed", message: "1 bulan diperbarui" },
  { source: "bev", label: "Inventory Minuman (gudang LH)", status: "unchanged", message: "ok" },
  { source: "eng", label: "Inventory Engineering", status: "unchanged", message: "ok" },
  { source: "kitchen", label: "Opname Kitchen", status: "changed", message: "1 bulan diperbarui" },
  { source: "sg_food", label: "Opname SG Food", status: "unchanged", message: "ok" },
  { source: "sg_bev", label: "Opname SG Beverage", status: "unchanged", message: "ok" },
  { source: "bar", label: "Opname Bar", status: "unchanged", message: "ok" },
  { source: "dbc", label: "Opname DBC", status: "unchanged", message: "ok" },
  { source: "bistro", label: "Opname Bistro", status: "not_configured", message: "belum diatur" },
];

describe("SyncButton popover 11 sumber", () => {
  beforeEach(() => {
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    syncSheetsNowMock.mockReset();
    routerRefreshMock.mockReset();
  });

  it("membatasi tinggi popover hasil sinkronisasi 11 sumber dengan max-h-[75vh] overflow-y-auto agar tombol Tutup tetap terjangkau di ponsel", async () => {
    syncSheetsNowMock.mockResolvedValue({ ok: true, results: ELEVEN_RESULTS });
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return SyncButton();
    };

    const tree1 = renderOnce();
    const triggerBtn = findElement(tree1, (el) => el.type === "button");
    expect(triggerBtn).not.toBeNull();
    (triggerBtn!.props.onClick as () => void)();
    await Promise.resolve();

    const tree2 = renderOnce();
    const popover = findElement(
      tree2,
      (el) => el.type === "div" && typeof el.props.className === "string" && el.props.className.includes("max-sm:fixed"),
    );
    expect(popover).not.toBeNull();
    const cls = String(popover!.props.className);
    expect(cls).toContain("max-h-[75vh]");
    expect(cls).toContain("max-sm:max-h-[min(75dvh,calc(100dvh-6.5rem))]");
    expect(cls).toContain("overflow-y-auto");
    expect(cls).toContain("max-sm:top-20");

    const popoverText = textOf(popover);
    for (const r of ELEVEN_RESULTS) {
      expect(popoverText).toContain(r.label);
    }

    const closeBtn = findElement(popover, (el) => el.type === "button" && textOf(el).trim() === "Tutup");
    expect(closeBtn).not.toBeNull();
    (closeBtn!.props.onClick as () => void)();

    const tree3 = renderOnce();
    const closedPopover = findElement(
      tree3,
      (el) => el.type === "div" && typeof el.props.className === "string" && el.props.className.includes("max-sm:fixed"),
    );
    expect(closedPopover).toBeNull();
  });

  it("menghapus hasil sinkronisasi lama saat tarikan berikutnya gagal atau melempar galat jaringan", async () => {
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return SyncButton();
    };

    syncSheetsNowMock.mockResolvedValueOnce({ ok: true, results: ELEVEN_RESULTS });
    const tree1 = renderOnce();
    (findElement(tree1, (el) => el.type === "button")!.props.onClick as () => void)();
    await Promise.resolve();
    const treeSuccess = renderOnce();
    expect(textOf(treeSuccess)).toContain("Inventory HK");

    // Tarikan kedua mengembalikan ok: false -> 11 baris lama wajib hilang, hanya pesan galat yang tampil.
    syncSheetsNowMock.mockResolvedValueOnce({ ok: false, error: "Sesi habis" });
    (findElement(treeSuccess, (el) => el.type === "button")!.props.onClick as () => void)();
    await Promise.resolve();
    const treeErr = renderOnce();
    const errText = textOf(treeErr);
    expect(errText).toContain("Sesi habis");
    expect(errText).not.toContain("Inventory HK");

    // Tarikan ketiga melempar pengecualian jaringan -> tertangkap aman menjadi pesan galat.
    syncSheetsNowMock.mockRejectedValueOnce(new Error("Network down"));
    (findElement(treeErr, (el) => el.type === "button")!.props.onClick as () => void)();
    await Promise.resolve();
    await Promise.resolve();
    const treeThrow = renderOnce();
    expect(textOf(treeThrow)).toContain("Network down");
    expect(textOf(treeThrow)).not.toContain("Inventory HK");
    expect(routerRefreshMock).toHaveBeenCalledTimes(1);
  });

  it("menampilkan baris hasil Stok & Transaksi VHP Cloud dan menyegarkan router saat selesai sinkron", async () => {
    const withVhp: SourceSyncResult[] = [
      { source: "dml", label: "DML Pembelian Outlet", status: "unchanged", message: "ok" },
      { source: "vhp_cloud", label: "Stok & Transaksi VHP Cloud", status: "changed", message: "Sinkron lokal selesai" },
    ];
    syncSheetsNowMock.mockResolvedValueOnce({
      ok: true,
      results: withVhp,
      vhpSync: { state: "completed", beforeLastSyncedAt: "2026-12-10T06:00:00Z" },
    });
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return SyncButton();
    };
    const tree1 = renderOnce();
    (findElement(tree1, (el) => el.type === "button")!.props.onClick as () => void)();
    await Promise.resolve();
    const tree2 = renderOnce();
    expect(textOf(tree2)).toContain("Stok & Transaksi VHP Cloud");
    expect(textOf(tree2)).toContain("Sinkron lokal selesai");
    expect(routerRefreshMock).toHaveBeenCalledTimes(1);
  });

  it("evaluateVhpSyncPollStatus mengabaikan workflow run lama yang sudah completed dan menunggu run baru benar-benar selesai", () => {
    // 1. Run lama id=100 sudah completed (sebelum dispatch baru) -> WAJIB tetap menunggu meski ticks >= 2!
    const staleOldRun = evaluateVhpSyncPollStatus({
      baselineSyncAt: "2026-12-10T10:00:00Z",
      beforeRunId: 100,
      activeRunId: null,
      lastSyncedAt: "2026-12-10T10:00:00Z",
      workflowRun: { id: 100, status: "completed", conclusion: "success" },
    });
    expect(staleOldRun.done).toBe(false);

    // 2. Run lama id=100 sebelumnya failure -> tidak boleh melapor gagal palsu untuk dispatch baru!
    const staleFailedOldRun = evaluateVhpSyncPollStatus({
      baselineSyncAt: "2026-12-10T10:00:00Z",
      beforeRunId: 100,
      activeRunId: null,
      lastSyncedAt: "2026-12-10T10:00:00Z",
      workflowRun: { id: 100, status: "completed", conclusion: "failure" },
    });
    expect(staleFailedOldRun.done).toBe(false);

    // 3. Run baru id=101 sudah jalan (in_progress) dan POST katalog pertama sudah memajukan lastSyncedAt -> WAJIB tetap menunggu sampai run 101 selesai agar receiving/transfer/audit tidak terpotong!
    const midRunNew = evaluateVhpSyncPollStatus({
      baselineSyncAt: "2026-12-10T10:00:00Z",
      beforeRunId: 100,
      activeRunId: null,
      lastSyncedAt: "2026-12-10T10:05:15Z",
      workflowRun: { id: 101, status: "in_progress", conclusion: null },
    });
    expect(midRunNew.done).toBe(false);

    // 4. Run baru id=101 selesai success -> done=true, ok=true
    const newRunDone = evaluateVhpSyncPollStatus({
      baselineSyncAt: "2026-12-10T10:00:00Z",
      beforeRunId: 100,
      activeRunId: null,
      lastSyncedAt: "2026-12-10T10:06:10Z",
      workflowRun: { id: 101, status: "completed", conclusion: "success" },
    });
    expect(newRunDone).toEqual({ done: true, ok: true, conclusion: "success" });

    // 5. Run baru id=101 selesai failure -> done=true, ok=false
    const newRunFail = evaluateVhpSyncPollStatus({
      baselineSyncAt: "2026-12-10T10:00:00Z",
      beforeRunId: 100,
      activeRunId: null,
      lastSyncedAt: "2026-12-10T10:00:00Z",
      workflowRun: { id: 101, status: "completed", conclusion: "failure" },
    });
    expect(newRunFail).toEqual({ done: true, ok: false, conclusion: "failure" });

    // 6. Menempel pada run yang sedang berjalan (activeRunId=200) -> selesai hanya bila id >= 200 completed
    expect(
      evaluateVhpSyncPollStatus({
        baselineSyncAt: "2026-12-10T10:00:00Z",
        beforeRunId: null,
        activeRunId: 200,
        lastSyncedAt: "2026-12-10T10:05:10Z",
        workflowRun: { id: 200, status: "in_progress", conclusion: null },
      }).done,
    ).toBe(false);
    expect(
      evaluateVhpSyncPollStatus({
        baselineSyncAt: "2026-12-10T10:00:00Z",
        beforeRunId: null,
        activeRunId: 200,
        lastSyncedAt: "2026-12-10T10:06:10Z",
        workflowRun: { id: 200, status: "completed", conclusion: "success" },
      }),
    ).toEqual({ done: true, ok: true, conclusion: "success" });

    // 7. Jika GitHub API tidak tersedia (workflowRun=null), gunakan kemajuan lastSyncedAt DB
    expect(
      evaluateVhpSyncPollStatus({
        baselineSyncAt: "2026-12-10T10:00:00Z",
        beforeRunId: 100,
        activeRunId: null,
        lastSyncedAt: "2026-12-10T10:06:10Z",
        workflowRun: null,
      }),
    ).toEqual({ done: true, ok: true, conclusion: null });
  });
});

describe("nextQueueStep (antrean Tarik Data Sekarang)", () => {
  it("menunggu selama tarikan akun lain berjalan", () => {
    expect(nextQueueStep({ running: true, pending: true })).toBe("wait");
    expect(nextQueueStep({ running: true, pending: false })).toBe("wait");
  });

  it("selesai bila kunci lepas dan antrean sudah dilayani tarikan lain", () => {
    expect(nextQueueStep({ running: false, pending: false })).toBe("served");
  });

  it("menekan ulang sendiri bila kunci lepas tetapi antrean belum terlayani", () => {
    expect(nextQueueStep({ running: false, pending: true })).toBe("retry");
  });

  it("menutup popover saat VHP Cloud masih berjalan tidak membatalkan polling latar", async () => {
    syncSheetsNowMock.mockResolvedValueOnce({
      ok: true,
      queued: false,
      results: [
        { source: "vhp_cloud", label: "Stok & Transaksi VHP Cloud", status: "changed", message: "Penarikan VHP Cloud dimulai di latar." },
      ],
      vhpSync: { state: "queued", beforeRunId: 500, beforeLastSyncedAt: "2026-12-12T03:00:00Z" },
    });
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return SyncButton();
    };
    const tree1 = renderOnce();
    (findElement(tree1, (el) => el.type === "button")!.props.onClick as () => void)();
    await Promise.resolve();

    const tree2 = renderOnce();
    expect(textOf(tree2)).toContain("Menarik VHP Cloud…");
    const closeBtn = findElement(tree2, (el) => el.type === "button" && textOf(el).trim() === "Tutup");
    expect(closeBtn).not.toBeNull();
    (closeBtn!.props.onClick as () => void)();

    // Popover tertutup, tetapi tombol tetap dalam status polling latar ("Menarik VHP Cloud…") dan disabled!
    const tree3 = renderOnce();
    const triggerBtnAfterClose = findElement(tree3, (el) => el.type === "button");
    expect(triggerBtnAfterClose?.props.disabled).toBe(true);
    expect(textOf(triggerBtnAfterClose)).toContain("Menarik VHP Cloud…");
  });

  it("resolveServedVhpFollowUp melanjutkan polling bila run VHP Cloud masih aktif atau baru di-dispatch (beforeRunId belum terindeks GitHub)", () => {
    for (const activeStatus of ["queued", "waiting", "in_progress", "requested", "pending"]) {
      expect(
        resolveServedVhpFollowUp({
          ok: true,
          lastSyncedAt: "2026-12-12T03:00:00Z",
          workflowRun: { id: 501, status: activeStatus, conclusion: null },
        }),
        activeStatus,
      ).toEqual({
        action: "poll_vhp",
        activeRunId: 501,
        beforeRunId: null,
        baselineSyncAt: "2026-12-12T03:00:00Z",
      });
    }

    // Eventual consistency GitHub Actions: run baru baru saja di-dispatch (beforeRunId=500), tetapi GET /runs masih mengembalikan run 500 completed -> WAJIB polling menunggu run > 500!
    expect(
      resolveServedVhpFollowUp(
        {
          ok: true,
          lastSyncedAt: "2026-12-12T02:00:00Z",
          workflowRun: { id: 500, status: "completed", conclusion: "success" },
        },
        { state: "queued", runId: null, beforeRunId: 500, beforeLastSyncedAt: "2026-12-12T02:00:00Z" },
      ),
    ).toEqual({
      action: "poll_vhp",
      activeRunId: null,
      beforeRunId: 500,
      baselineSyncAt: "2026-12-12T02:00:00Z",
    });

    // Jika run baru id=501 (> beforeRunId=500) sudah benar-benar completed -> langsung refresh_now.
    expect(
      resolveServedVhpFollowUp(
        {
          ok: true,
          lastSyncedAt: "2026-12-12T03:01:00Z",
          workflowRun: { id: 501, status: "completed", conclusion: "success" },
        },
        { state: "queued", runId: null, beforeRunId: 500, beforeLastSyncedAt: "2026-12-12T02:00:00Z" },
      ),
    ).toEqual({ action: "refresh_now" });

    // Jika lastVhpSync menunjuk runId=501 tetapi GitHub API sempat gagal (workflowRun=null) -> tetap poll activeRunId=501.
    expect(
      resolveServedVhpFollowUp(
        { ok: true, lastSyncedAt: "2026-12-12T02:00:00Z", workflowRun: null },
        { state: "queued", runId: 501, beforeRunId: null, beforeLastSyncedAt: "2026-12-12T02:00:00Z" },
      ),
    ).toEqual({
      action: "poll_vhp",
      activeRunId: 501,
      beforeRunId: null,
      baselineSyncAt: "2026-12-12T02:00:00Z",
    });

    expect(
      resolveServedVhpFollowUp({
        ok: true,
        lastSyncedAt: "2026-12-12T03:01:00Z",
        workflowRun: { id: 501, status: "completed", conclusion: "success" },
      }),
    ).toEqual({ action: "refresh_now" });

    expect(resolveServedVhpFollowUp(null)).toEqual({ action: "refresh_now" });
    // Polling VHP Cloud wajib mencakup >= 30 menit (run penuh 12 stream + rekonsiliasi bulan lalu di produksi memakan 18–24 menit)
    // dengan jeda >= 8 detik agar ramah kuota GitHub API dan Vercel.
    expect(MAX_POLL_TICKS).toBeGreaterThanOrEqual(180);
    expect(VHP_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(8_000);
    expect(VHP_POLL_INTERVAL_MS * MAX_POLL_TICKS).toBeGreaterThanOrEqual(30 * 60_000);
  });

  it("melaporkan galat sumber pendamping secara jujur meski popover sudah ditutup sebelum /api/sync/all selesai (Zero Fallback)", async () => {
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    syncSheetsNowMock.mockReset();
    routerRefreshMock.mockReset();

    let resolveCompanion!: (res: Response) => void;
    const companionPromise = new Promise<Response>((resolve) => {
      resolveCompanion = resolve;
    });
    const origWindow = globalThis.window;
    const origFetch = globalThis.fetch;
    Object.defineProperty(globalThis, "window", { value: {}, configurable: true, writable: true });
    globalThis.fetch = vi.fn(async () => companionPromise) as unknown as typeof fetch;

    try {
      syncSheetsNowMock.mockResolvedValueOnce({
        ok: true,
        queued: false,
        results: [{ source: "vhp_cloud", label: "Stok & Transaksi VHP Cloud", status: "changed", message: "ok" }],
        vhpSync: { state: "completed", beforeLastSyncedAt: "2026-12-28T03:00:00Z" },
      });

      const renderOnce = () => {
        stateRuntime.cursor = 0;
        return SyncButton();
      };

      const tree1 = renderOnce();
      (findElement(tree1, (el) => el.type === "button")!.props.onClick as () => void)();
      await Promise.resolve();

      // Tombol tetap disabled selama companion sync berjalan
      const treeBusy = renderOnce();
      expect(findElement(treeBusy, (el) => el.type === "button")?.props.disabled).toBe(true);

      // Tutup popover sebelum companion selesai
      const closeBtn = findElement(treeBusy, (el) => el.type === "button" && textOf(el).trim() === "Tutup");
      expect(closeBtn).not.toBeNull();
      (closeBtn!.props.onClick as () => void)();
      renderOnce();

      // Companion gagal -> galat wajib tampil, tidak boleh ditelan
      resolveCompanion(
        new Response(
          JSON.stringify({
            ok: false,
            error: "Pembaruan pasar gagal (HTTP 502).",
          }),
          { status: 502, headers: { "content-type": "application/json" } },
        ),
      );
      await new Promise((r) => setTimeout(r, 20));

      const treeAfterFail = renderOnce();
      expect(textOf(treeAfterFail)).toContain("Pembaruan pasar gagal (HTTP 502).");
      expect(findElement(treeAfterFail, (el) => el.type === "button")?.props.disabled).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true, writable: true });
      globalThis.fetch = origFetch;
    }
  });

  it("melewati pemanggilan /api/sync/all saat enableCompanionSync=false (akun khusus /data-sheets seperti amy)", async () => {
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    syncSheetsNowMock.mockReset();
    routerRefreshMock.mockReset();

    const origWindow = globalThis.window;
    const origFetch = globalThis.fetch;
    const fetchSpy = vi.fn();
    Object.defineProperty(globalThis, "window", { value: {}, configurable: true, writable: true });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    try {
      syncSheetsNowMock.mockResolvedValueOnce({
        ok: true,
        queued: false,
        results: [{ source: "vhp_cloud", label: "Stok & Transaksi VHP Cloud", status: "changed", message: "ok" }],
        vhpSync: { state: "completed", beforeLastSyncedAt: "2026-12-28T03:00:00Z" },
      });

      const renderOnce = () => {
        stateRuntime.cursor = 0;
        return SyncButton({ enableCompanionSync: false });
      };

      const tree1 = renderOnce();
      (findElement(tree1, (el) => el.type === "button")!.props.onClick as () => void)();
      await Promise.resolve();
      await Promise.resolve();

      expect(syncSheetsNowMock).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(routerRefreshMock).toHaveBeenCalledTimes(1);
      const treeDone = renderOnce();
      expect(findElement(treeDone, (el) => el.type === "button")?.props.disabled).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true, writable: true });
      globalThis.fetch = origFetch;
    }
  });
});
