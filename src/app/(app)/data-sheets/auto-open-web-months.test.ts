import { beforeEach, describe, expect, it, vi } from "vitest";

interface EffectSlot {
  deps?: unknown[];
  cleanup?: () => void;
  runs: number;
  cleanups: number;
}

const runtime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  refs: [] as Array<{ current: unknown }>,
  refCursor: 0,
  effects: [] as EffectSlot[],
  effectCursor: 0,
  ensureCurrentWebStockMonths: vi.fn(),
  createDmlWebSheet: vi.fn(),
  refresh: vi.fn(),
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
    useRef: <T,>(initial: T) => {
      const idx = runtime.refCursor++;
      if (!(idx in runtime.refs)) runtime.refs[idx] = { current: initial };
      return runtime.refs[idx] as { current: T };
    },
    useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
      const idx = runtime.effectCursor++;
      const slot: EffectSlot = runtime.effects[idx] ?? { runs: 0, cleanups: 0 };
      runtime.effects[idx] = slot;
      const changed =
        !slot.deps ||
        !deps ||
        deps.length !== slot.deps.length ||
        deps.some((d, i) => !Object.is(d, slot.deps![i]));
      if (changed) {
        if (slot.cleanup) {
          slot.cleanups += 1;
          slot.cleanup();
          slot.cleanup = undefined;
        }
        slot.deps = deps;
        slot.runs += 1;
        const ret = fn();
        if (typeof ret === "function") slot.cleanup = ret;
      }
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: runtime.refresh }),
}));

vi.mock("@/lib/actions/hk-stock", () => ({
  ensureCurrentWebStockMonths: runtime.ensureCurrentWebStockMonths,
}));

vi.mock("@/lib/actions/dml-web", () => ({
  createDmlWebSheet: runtime.createDmlWebSheet,
}));

import { AutoOpenWebMonths } from "./auto-open-web-months";

describe("AutoOpenWebMonths", () => {
  beforeEach(() => {
    runtime.slots = [];
    runtime.cursor = 0;
    runtime.refs = [];
    runtime.refCursor = 0;
    runtime.effects = [];
    runtime.effectCursor = 0;
    vi.clearAllMocks();
  });

  it("mengembalikan null dan tidak memanggil server action saat daftar gudang kosong dan ensureDmlDate null", () => {
    const out = AutoOpenWebMonths({ targetMonth: "2026-12-01", stores: [], ensureDmlDate: null });
    expect(out).toBeNull();
    expect(runtime.ensureCurrentWebStockMonths).not.toHaveBeenCalled();
    expect(runtime.createDmlWebSheet).not.toHaveBeenCalled();
  });

  it("tidak membatalkan efek yang sedang berjalan saat re-render mengirim instance array stores atau router baru dengan isi identik", async () => {
    let resolveRpc!: (val: { ok: true; message: string }) => void;
    runtime.ensureCurrentWebStockMonths.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRpc = resolve;
        }),
    );

    const renderOnce = (stores: Array<"hk" | "eng">) => {
      runtime.cursor = 0;
      runtime.refCursor = 0;
      runtime.effectCursor = 0;
      return AutoOpenWebMonths({ targetMonth: "2026-12-01", stores, ensureDmlDate: null });
    };

    const el1 = renderOnce(["hk", "eng"]);
    expect(el1).not.toBeNull();
    // Efek ke-2 (index 1) adalah efek pembukaan otomatis
    expect(runtime.effects[1]?.runs).toBe(1);
    expect(runtime.effects[1]?.cleanups).toBe(0);

    // Re-render dengan array baru dan objek router baru tidak boleh memicu cleanup active=false
    renderOnce(["hk", "eng"]);
    expect(runtime.effects[1]?.runs).toBe(1);
    expect(runtime.effects[1]?.cleanups).toBe(0);

    resolveRpc({ ok: true, message: "ok" });
    await Promise.resolve();
    await Promise.resolve();
    expect(runtime.ensureCurrentWebStockMonths).toHaveBeenCalledTimes(1);
    expect(runtime.ensureCurrentWebStockMonths).toHaveBeenCalledWith("2026-12-01", ["hk", "eng"]);
    expect(runtime.refresh).toHaveBeenCalledTimes(1);
  });

  it("tetap menyelesaikan pembukaan dan memanggil refresh pada siklus React Strict Mode (mount -> cleanup -> remount)", async () => {
    const resolvers: Array<(val: { ok: true; message: string }) => void> = [];
    runtime.ensureCurrentWebStockMonths.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );

    const renderOnce = () => {
      runtime.cursor = 0;
      runtime.refCursor = 0;
      runtime.effectCursor = 0;
      return AutoOpenWebMonths({ targetMonth: "2026-12-01", stores: ["hk", "eng"], ensureDmlDate: null });
    };

    // Mount pertama di Strict Mode
    renderOnce();
    expect(runtime.ensureCurrentWebStockMonths).toHaveBeenCalledTimes(1);

    // Simulasikan Strict Mode cleanup lalu remount efek yang sama (deps belum berubah)
    const slot = runtime.effects[1]!;
    expect(slot.cleanup).toBeDefined();
    slot.cleanup!();
    slot.cleanup = undefined;
    slot.deps = undefined; // paksa remount efek seperti React Strict Mode
    renderOnce();

    // Selesaikan semua panggilan yang tertunda
    for (const r of resolvers) r({ ok: true, message: "ok" });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(runtime.refresh).toHaveBeenCalledTimes(1);
  });

  it("menangkap galat jaringan / exception saat auto-open tanpa menggantung spinner selamanya", async () => {
    runtime.ensureCurrentWebStockMonths.mockRejectedValueOnce(new Error("Jaringan terputus"));

    const renderOnce = () => {
      runtime.cursor = 0;
      runtime.refCursor = 0;
      runtime.effectCursor = 0;
      return AutoOpenWebMonths({ targetMonth: "2026-12-01", stores: ["hk"], ensureDmlDate: null });
    };

    renderOnce();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const afterError = renderOnce();
    expect(afterError).not.toBeNull();
    expect(runtime.slots[0]).toBe("Jaringan terputus");
    expect(runtime.refresh).not.toHaveBeenCalled();
  });
});
