import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface EffectRecord {
  fn: () => void | (() => void);
  deps: readonly unknown[] | undefined;
  cleanup?: () => void;
}

const stateRuntime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effectSlots: [] as EffectRecord[],
  effectCursor: 0,
  pendingEffects: [] as number[],
  copiedText: "",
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
    useMemo: <T,>(factory: () => T) => factory(),
    useRef: <T,>(initial: T) => {
      const idx = stateRuntime.cursor++;
      if (!(idx in stateRuntime.slots)) {
        stateRuntime.slots[idx] = { current: initial };
      }
      return stateRuntime.slots[idx] as { current: T };
    },
    useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
      const idx = stateRuntime.effectCursor++;
      const prev = stateRuntime.effectSlots[idx];
      const changed =
        !prev ||
        !deps ||
        !prev.deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, i) => !Object.is(d, prev.deps![i]));
      stateRuntime.effectSlots[idx] = { fn, deps, cleanup: prev?.cleanup };
      if (changed) stateRuntime.pendingEffects.push(idx);
    },
  };
});

import type { OutgoingDay1To8Discrepancy, WebStockStore } from "@/lib/sheets/hk-web-input";
import { OutgoingDiscrepancyBell } from "./outgoing-discrepancy-bell";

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

function flushEffects() {
  const toRun = [...stateRuntime.pendingEffects];
  stateRuntime.pendingEffects = [];
  for (const idx of toRun) {
    const rec = stateRuntime.effectSlots[idx];
    if (!rec) continue;
    rec.cleanup?.();
    rec.cleanup = undefined;
    const cl = rec.fn();
    if (typeof cl === "function") rec.cleanup = cl;
  }
}

function unmountAllEffects() {
  for (const rec of stateRuntime.effectSlots) {
    rec?.cleanup?.();
    if (rec) rec.cleanup = undefined;
  }
}

function attachRef(el: ReactElement<Record<string, unknown>> | undefined, target: unknown) {
  const ref = el?.props?.ref as { current: unknown } | undefined;
  if (ref && typeof ref === "object" && "current" in ref) {
    ref.current = target;
  }
}

const SAMPLE_DISCREPANCIES: OutgoingDay1To8Discrepancy[] = [
  {
    key: "2026-12-20|dbc|bar|2201126",
    transferDate: "2026-12-20",
    fromStore: "dbc",
    toStore: "bar",
    itemCode: "2201126",
    itemName: "Tequilla Jose Cuervo 750ml",
    unit: "Btl",
    manualQty: 2,
    vhpQty: 0,
    diffQty: 2,
    kind: "only_manual",
    docNos: ["M-101"],
    actorUsernames: ["fadli"],
  },
  {
    key: "2026-12-21|main|hk|3304007",
    transferDate: "2026-12-21",
    fromStore: "main",
    toStore: "hk",
    itemCode: "3304007",
    itemName: "Guest Sleeper",
    unit: "Pair",
    manualQty: 10,
    vhpQty: 6,
    diffQty: 4,
    kind: "qty_mismatch",
    docNos: ["M-102"],
    actorUsernames: ["yudi"],
  },
  {
    key: "2026-12-22|kitchen|bistro|1104003",
    transferDate: "2026-12-22",
    fromStore: "kitchen",
    toStore: "bistro",
    itemCode: "1104003",
    itemName: "Bawang Putih",
    unit: "Kg",
    manualQty: 1.5,
    vhpQty: 0,
    diffQty: 1.5,
    kind: "only_manual",
    docNos: [],
    actorUsernames: ["gita"],
  },
  {
    // Guard defensif: kategori terbalik only_vhp tidak boleh pernah muncul
    key: "2026-12-22|main|bar|2200001",
    transferDate: "2026-12-22",
    fromStore: "main",
    toStore: "bar",
    itemCode: "2200001",
    itemName: "Air Mineral",
    unit: "Ctn",
    manualQty: 0,
    vhpQty: 5,
    diffQty: -5,
    kind: "only_vhp",
    docNos: ["T-999"],
    actorUsernames: [],
  },
];

describe("OutgoingDiscrepancyBell (notifikasi lintas departemen baca-saja tanpa eskalasi akses)", () => {
  beforeEach(() => {
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    stateRuntime.effectSlots = [];
    stateRuntime.effectCursor = 0;
    stateRuntime.pendingEffects = [];
    stateRuntime.copiedText = "";
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: async (txt: string) => {
          stateRuntime.copiedText = txt;
        },
      },
    });
    vi.stubGlobal("window", {
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
    });
  });

  function renderBell(discrepancies: readonly OutgoingDay1To8Discrepancy[] = SAMPLE_DISCREPANCIES) {
    stateRuntime.cursor = 0;
    stateRuntime.effectCursor = 0;
    return OutgoingDiscrepancyBell({ discrepancies });
  }

  it("menampilkan jumlah lintas departemen (tanpa only_vhp), menyaring per departemen beserta hitungannya, menyalin WA, dan bebas tautan/nominal rupiah/mutasi", async () => {
    const treeClosed = renderBell();
    flushEffects();
    const triggerBtn = findElements(treeClosed, (el) => el.type === "button")[0];
    expect(triggerBtn).toBeDefined();
    expect(triggerBtn?.props["aria-label"]).toBe("Peringatan Outgoing manual belum masuk VHP (3 transaksi)");
    expect(textOf(treeClosed)).toContain("3");
    expect(findElements(treeClosed, (el) => el.props.role === "dialog")).toHaveLength(0);

    // Buka dialog lonceng
    (triggerBtn?.props.onClick as () => void)();
    const treeOpen = renderBell();
    const dialogs = findElements(treeOpen, (el) => el.props.role === "dialog");
    expect(dialogs).toHaveLength(1);
    const openText = textOf(treeOpen);
    expect(openText).toContain("Outgoing Manual Belum Masuk VHP (3 transaksi)");
    expect(openText).toContain("Tequilla Jose Cuervo 750ml");
    expect(openText).toContain("Guest Sleeper");
    expect(openText).toContain("Bawang Putih");
    expect(openText).not.toContain("Air Mineral");

    // Tidak ada tautan navigasi ke tab gudang lain (<a>), tidak ada nominal Rp, dan tidak ada tombol edit/hapus
    expect(findElements(treeOpen, (el) => el.type === "a")).toHaveLength(0);
    expect(openText).not.toMatch(/Rp\s*\d/);

    // Opsi dropdown departemen mencantumkan jumlah transaksi masing-masing departemen
    const options = findElements(treeOpen, (el) => el.type === "option");
    const optionTexts = options.map((o) => textOf(o));
    expect(optionTexts[0]).toBe("Semua Departemen (3)");
    expect(optionTexts).toContain("Bar (1)");
    expect(optionTexts).toContain("DBC (1)");
    expect(optionTexts).toContain("HK Housekeeping (1)");
    expect(optionTexts).toContain("Kitchen (1)");
    expect(optionTexts).toContain("Main Store (1)");

    // Saring khusus departemen DBC -> hanya tampil Tequilla Jose Cuervo 750ml
    const select = findElements(treeOpen, (el) => el.type === "select")[0];
    expect(select).toBeDefined();
    (select?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "dbc" } });

    const treeFiltered = renderBell();
    const filteredText = textOf(treeFiltered);
    expect(filteredText).toContain("Tequilla Jose Cuervo 750ml");
    expect(filteredText).not.toContain("Guest Sleeper");
    expect(filteredText).not.toContain("Bawang Putih");

    // Salin untuk WA hanya menyalin baris hasil filter departemen DBC
    const copyBtn = findElements(treeFiltered, (el) => el.type === "button" && textOf(el).includes("Salin untuk WA"))[0];
    expect(copyBtn).toBeDefined();
    await (copyBtn?.props.onClick as () => Promise<void>)();
    expect(stateRuntime.copiedText).toContain("Outgoing Manual Belum Diinput di VHP (DBC)");
    expect(stateRuntime.copiedText).toContain("Tequilla Jose Cuervo 750ml");
    expect(stateRuntime.copiedText).not.toContain("Guest Sleeper");

    const treeCopied = renderBell();
    expect(textOf(treeCopied)).toContain("Tersalin!");
    unmountAllEffects();
  });

  it("memindahkan fokus ke dalam dialog saat dibuka, mengunci scroll body & Tab trap, serta mengembalikan fokus nyata saat tutup lewat Escape/tombol/backdrop", () => {
    const listeners = new Map<string, (e: KeyboardEvent) => void>();
    const bodyStyle = { overflow: "auto" };
    const triggerFocus = vi.fn();
    const closeFocus = vi.fn();
    const footerCloseFocus = vi.fn();
    const closeNode = { focus: closeFocus };
    const footerCloseNode = { focus: footerCloseFocus };
    const docMock = {
      body: { style: bodyStyle },
      activeElement: closeNode as unknown,
      addEventListener: (event: string, fn: (e: KeyboardEvent) => void) => listeners.set(event, fn),
      removeEventListener: (event: string) => listeners.delete(event),
    };
    vi.stubGlobal("document", docMock);

    const tree1 = renderBell();
    const triggerBtn = findElements(tree1, (el) => el.type === "button")[0];
    attachRef(triggerBtn, { focus: triggerFocus });
    flushEffects();

    // Buka dialog
    (triggerBtn?.props.onClick as () => void)();
    const treeOpen = renderBell();
    const closeBtn = findElements(
      treeOpen,
      (el) => el.type === "button" && el.props["aria-label"] === "Tutup peringatan Outgoing manual",
    )[0];
    const dialogPanel = findElements(treeOpen, (el) => el.type === "div" && el.props.tabIndex === -1)[0];
    attachRef(closeBtn, closeNode);
    attachRef(dialogPanel, {
      focus: vi.fn(),
      contains: (node: unknown) => node === closeNode || node === footerCloseNode,
      querySelectorAll: () => [closeNode, footerCloseNode],
    });
    flushEffects();

    // Fokus awal masuk ke tombol tutup & scroll body terkunci
    expect(closeFocus).toHaveBeenCalledTimes(1);
    expect(bodyStyle.overflow).toBe("hidden");

    // Shift+Tab pada elemen pertama berputar ke elemen terakhir (focus trap)
    const onKeyDown = listeners.get("keydown");
    expect(onKeyDown).toBeDefined();
    const preventShiftTab = vi.fn();
    docMock.activeElement = closeNode;
    onKeyDown?.({ key: "Shift", shiftKey: true } as unknown as KeyboardEvent);
    onKeyDown?.({ key: "Tab", shiftKey: true, preventDefault: preventShiftTab } as unknown as KeyboardEvent);
    expect(preventShiftTab).toHaveBeenCalledTimes(1);
    expect(footerCloseFocus).toHaveBeenCalledTimes(1);

    // Tab pada elemen terakhir berputar ke elemen pertama
    const preventTab = vi.fn();
    docMock.activeElement = footerCloseNode;
    onKeyDown?.({ key: "Tab", shiftKey: false, preventDefault: preventTab } as unknown as KeyboardEvent);
    expect(preventTab).toHaveBeenCalledTimes(1);
    expect(closeFocus).toHaveBeenCalledTimes(2);

    // Tekan Escape -> modal tutup, fokus kembali ke tombol lonceng, listener dicabut, overflow pulih
    const preventEsc = vi.fn();
    onKeyDown?.({ key: "Escape", preventDefault: preventEsc } as unknown as KeyboardEvent);
    expect(preventEsc).toHaveBeenCalledTimes(1);
    expect(triggerFocus).toHaveBeenCalledTimes(1);

    const treeAfterEsc = renderBell();
    flushEffects();
    expect(findElements(treeAfterEsc, (el) => el.props.role === "dialog")).toHaveLength(0);
    expect(listeners.size).toBe(0);
    expect(bodyStyle.overflow).toBe("auto");

    // Buka lagi, lalu tutup via klik backdrop -> fokus kembali ke tombol lonceng
    (triggerBtn?.props.onClick as () => void)();
    const treeReopen = renderBell();
    flushEffects();
    const backdrop = findElements(treeReopen, (el) => el.props.role === "dialog")[0];
    const fakeBackdrop = {};
    (backdrop?.props.onClick as (e: { target: unknown; currentTarget: unknown }) => void)({
      target: fakeBackdrop,
      currentTarget: fakeBackdrop,
    });
    expect(triggerFocus).toHaveBeenCalledTimes(2);
    renderBell();
    flushEffects();
    expect(bodyStyle.overflow).toBe("auto");
    unmountAllEffects();
  });

  it("menangani 75 transaksi lintas departemen, mencegah hitung ganda fromStore===toStore, mereset filter hilang, dan menutup state open bila data turun ke 0 lalu muncul kembali", () => {
    const listeners = new Map<string, (e: KeyboardEvent) => void>();
    const bodyStyle = { overflow: "" };
    vi.stubGlobal("document", {
      body: { style: bodyStyle },
      activeElement: null,
      addEventListener: (event: string, fn: (e: KeyboardEvent) => void) => listeners.set(event, fn),
      removeEventListener: (event: string) => listeners.delete(event),
    });

    const stores: WebStockStore[] = ["main", "kitchen", "hk", "bar", "dbc", "bistro", "spa", "eng"];
    const seventyFive: OutgoingDay1To8Discrepancy[] = Array.from({ length: 75 }, (_, i) => {
      const day = String(9 + (i % 20)).padStart(2, "0");
      const fromStore = stores[i % stores.length];
      // Item indeks 0 memiliki fromStore === toStore untuk memastikan tidak dihitung ganda
      const toStore = i === 0 ? fromStore : stores[(i + 1) % stores.length];
      return {
        key: `2026-12-${day}|${fromStore}|${toStore}|100${i}`,
        transferDate: `2026-12-${day}`,
        fromStore,
        toStore,
        itemCode: `100${i}`,
        itemName: `Barang Uji ${i + 1}`,
        unit: "Pcs",
        manualQty: i + 1,
        vhpQty: 0,
        diffQty: i + 1,
        kind: "only_manual",
        docNos: [],
        actorUsernames: ["staf"],
      };
    });

    const treeClosed = renderBell(seventyFive);
    expect(textOf(treeClosed)).toContain("75");
    const triggerBtn = findElements(treeClosed, (el) => el.type === "button")[0];
    (triggerBtn?.props.onClick as () => void)();

    const treeOpen = renderBell(seventyFive);
    flushEffects();
    expect(textOf(treeOpen)).toContain("Outgoing Manual Belum Masuk VHP (75 transaksi)");
    expect(listeners.size).toBe(1);
    expect(bodyStyle.overflow).toBe("hidden");

    // Verifikasi Main Store tidak dihitung ganda pada transaksi indeks 0 (main -> main)
    const mainCountExpected = seventyFive.filter((d) => d.fromStore === "main" || d.toStore === "main").length;
    const optionTexts = findElements(treeOpen, (el) => el.type === "option").map((o) => textOf(o));
    expect(optionTexts).toContain(`Main Store (${mainCountExpected})`);

    // Pilih filter 'dbc', lalu perbarui props tanpa transaksi 'dbc' -> otomatis reset ke 'ALL'
    const select = findElements(treeOpen, (el) => el.type === "select")[0];
    (select?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "dbc" } });
    const withoutDbc = seventyFive.filter((d) => d.fromStore !== "dbc" && d.toStore !== "dbc");
    const treeReset = renderBell(withoutDbc);
    const selectAfter = findElements(treeReset, (el) => el.type === "select")[0];
    expect(selectAfter?.props.value).toBe("ALL");

    // Data turun menjadi 0 saat modal sedang terbuka -> return null, listener keydown dicabut, scroll pulih
    const treeEmpty = renderBell([]);
    flushEffects();
    expect(treeEmpty).toBeNull();
    expect(listeners.size).toBe(0);
    expect(bodyStyle.overflow).toBe("");

    // Saat data baru muncul lagi sesudah sempat 0 -> dialog tetap tertutup (tidak tiba-tiba terbuka sendiri)
    const treeRepopulated = renderBell([SAMPLE_DISCREPANCIES[0]]);
    flushEffects();
    expect(treeRepopulated).not.toBeNull();
    expect(findElements(treeRepopulated, (el) => el.props.role === "dialog")).toHaveLength(0);
    unmountAllEffects();
  });

  it("menampilkan 'Gagal menyalin' (bukan 'Tersalin!' palsu) saat clipboard tidak tersedia atau ditolak, dan aman bila unmount sebelum promise selesai", async () => {
    // 1. navigator.clipboard tidak tersedia (konteks non-secure)
    vi.stubGlobal("navigator", {});
    const t1 = renderBell();
    flushEffects();
    (findElements(t1, (el) => el.type === "button")[0]?.props.onClick as () => void)();
    const tOpen1 = renderBell();
    const copyBtn1 = findElements(tOpen1, (el) => el.type === "button" && textOf(el).includes("Salin untuk WA"))[0];
    await (copyBtn1?.props.onClick as () => Promise<void>)();
    const tAfterUnavailable = renderBell();
    expect(textOf(tAfterUnavailable)).toContain("Gagal menyalin");
    expect(textOf(tAfterUnavailable)).not.toContain("Tersalin!");

    // 2. navigator.clipboard.writeText me-reject
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: async () => {
          throw new Error("Permission denied");
        },
      },
    });
    const tOpen2 = renderBell();
    const copyBtn2 = findElements(
      tOpen2,
      (el) => el.type === "button" && (textOf(el).includes("Salin untuk WA") || textOf(el).includes("Gagal menyalin")),
    )[0];
    await (copyBtn2?.props.onClick as () => Promise<void>)();
    const tAfterReject = renderBell();
    expect(textOf(tAfterReject)).toContain("Gagal menyalin");
    expect(textOf(tAfterReject)).not.toContain("Tersalin!");

    // 3. Unmount saat promise clipboard masih tertunda -> tidak memicu setTimeout baru
    let resolveClipboard!: () => void;
    const setTimeoutSpy = vi.fn(() => 99);
    const clearTimeoutSpy = vi.fn();
    vi.stubGlobal("window", { setTimeout: setTimeoutSpy, clearTimeout: clearTimeoutSpy });
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: () =>
          new Promise<void>((res) => {
            resolveClipboard = res;
          }),
      },
    });
    const pendingClick = (copyBtn2?.props.onClick as () => Promise<void>)();
    unmountAllEffects();
    resolveClipboard();
    await pendingClick;
    expect(setTimeoutSpy).not.toHaveBeenCalled();
  });
});
