import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stateRuntime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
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
    useRef: <T,>(initial: T) => ({ current: initial }),
    useEffect: vi.fn(),
    useTransition: () => [false, (fn: () => void) => fn()] as const,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/lib/actions/hk-stock", () => ({
  openHkWebMonth: vi.fn(async () => ({ ok: true, message: "ok" })),
  pullStoreSheetAndRefreshOpening: vi.fn(async () => ({ ok: true, message: "ok" })),
  recordHkDailyMovements: vi.fn(async () => ({ ok: true, message: "ok" })),
  updateHkMovement: vi.fn(async () => ({ ok: true, message: "ok" })),
  deleteHkMovement: vi.fn(async () => ({ ok: true, message: "ok" })),
  saveHkWebItem: vi.fn(async () => ({ ok: true, message: "ok" })),
  deleteHkWebItem: vi.fn(async () => ({ ok: true, message: "ok" })),
}));

import { HkDailyInput } from "./hk-daily-input";
import { WarningsBell } from "./warnings-bell";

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

const SAMPLE_ITEMS = [
  {
    period_month: "2026-11-01",
    item_code: "2200003",
    item_name: "Air Mineral 600 Ml",
    unit: "Carton",
    stock_awal: 0,
    total_in: 1080,
    total_out: 1059,
    stock_akhir: 21,
    average_price: 1354,
    stock_value: 28434,
  },
  {
    period_month: "2026-11-01",
    item_code: "3304000",
    item_name: "Amplop Kosong",
    unit: "Pcs",
    stock_awal: 0,
    total_in: 0,
    total_out: 0,
    stock_akhir: 0,
    average_price: 500,
    stock_value: 0,
  },
];

describe("HkDailyInput & WarningsBell", () => {
  beforeEach(() => {
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
  });

  it("menyiapkan bulan Desember 2026 otomatis saat baru November yang ada dan mengunci arsip saat Desember sudah dibuka", () => {
    const autoHtml = textOf(
      HkDailyInput({
        items: SAMPLE_ITEMS,
        movements: [],
        months: ["2026-11-01"],
        activeMonth: "2026-11-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-01",
      }),
    );

    expect(autoHtml).toContain("Menyiapkan bulan Desember 2026 otomatis (HK)");
    expect(autoHtml).not.toContain("Buka Desember 2026");
    expect(autoHtml).not.toContain("—");

    stateRuntime.slots = [];
    stateRuntime.cursor = 0;

    const archiveHtml = textOf(
      HkDailyInput({
        items: SAMPLE_ITEMS,
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-11-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-01",
      }),
    );

    expect(archiveHtml).toContain("November 2026 adalah arsip Google Sheet");
    expect(archiveHtml).toContain("Tarik Final Nov");
    expect(archiveHtml).toContain("Pindah ke Desember 2026");
  });

  it("menampilkan tabel vertikal semua barang, tombol Layar Penuh, filter stok, dan tombol Riwayat saat mode web", () => {
    const html = textOf(
      HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "mov-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-01",
            item_code: "2200003",
            day: 1,
            qty_in: null,
            qty_out: 5,
            location: "Room & SRD",
          },
        ],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: { "2026-12-01": "2026-12-01T04:00:00Z" },
          itemVersions: { "2026-12-01|2200003": 1 },
          movementNotes: { "mov-1": { note: "Kamar 101", created_at: "2026-12-01T04:00:00Z" } },
        },
        todayIso: "2026-12-01",
      }),
    );

    expect(html).toContain("Lembar Harian Stok HK");
    expect(html).toContain("Stok awal diambil dari stok terakhir 30 November 2026");
    expect(html).toContain("Stok 30 Nov");
    expect(html).toContain("Sisa Skrg");
    expect(html).toContain("Tgl Berikutnya");
    expect(html).toContain("Layar Penuh");
    expect(html).toContain("Semua (2)");
    expect(html).toContain("Ada stok (1)");
    expect(html).toContain("Riwayat (1)");
    expect(html).toContain("Menampilkan 1-2 dari 2 barang");
    expect(html).toContain("Air Mineral 600 Ml");
    expect(html).toContain("Amplop Kosong");
    expect(html).not.toContain("—");
  });

  it("menampilkan peringatan jujur bila migrasi 0090 belum dipasang", () => {
    const html = textOf(
      HkDailyInput({
        items: SAMPLE_ITEMS,
        movements: [],
        months: ["2026-11-01"],
        activeMonth: "2026-11-01",
        webMeta: {
          schemaReady: false,
          schemaMessage: "Jalankan migrasi 0090_hk_web_stock_input.sql terlebih dahulu.",
          monthModes: {},
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-01",
      }),
    );

    expect(html).toContain("Fitur input stok web belum aktif di database");
    expect(html).toContain("0090_hk_web_stock_input.sql");
  });

  it("merangkum total peringatan sheet ke ikon lonceng notifikasi", () => {
    const html = textOf(
      WarningsBell({
        groups: [
          { title: "Main Store", items: ["1 masalah"] },
          { title: "Gudang Minuman (LH)", items: ["A", "B"] },
          { title: "Engineering", items: ["C"] },
        ],
      }),
    );
    expect(html).toContain("Peringatan");
    expect(html).toContain("4");
  });

  it("mengubah tanggal dan pindah halaman 50 barang saat tombol Tgl Berikutnya dan Berikutnya diklik", () => {
    const sixtyItems = Array.from({ length: 60 }, (_, idx) => ({
      period_month: "2026-12-01",
      item_code: `HK-${String(idx + 1).padStart(3, "0")}`,
      item_name: `Barang ${String(idx + 1).padStart(3, "0")}`,
      unit: "Pcs",
      stock_awal: 10,
      total_in: 0,
      total_out: 0,
      stock_akhir: 10,
      average_price: 1000,
      stock_value: 10000,
    }));

    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: sixtyItems,
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-01",
      });
    };

    const tree1 = renderOnce();
    const prevDateBtn1 = findElement(tree1, (el) => el.type === "button" && el.props["aria-label"] === "Tanggal sebelumnya");
    const nextDateBtn1 = findElement(tree1, (el) => el.type === "button" && el.props["aria-label"] === "Tanggal berikutnya");
    const dateInput1 = findElement(tree1, (el) => el.type === "input" && el.props.type === "date");
    const nextPageBtn1 = findElement(tree1, (el) => el.type === "button" && el.props["aria-label"] === "Halaman berikutnya");

    expect(dateInput1?.props.value).toBe("2026-12-01");
    expect(prevDateBtn1?.props.disabled).toBe(true);
    expect(nextDateBtn1?.props.disabled).toBe(false);
    expect(nextPageBtn1?.props.disabled).toBe(false);
    expect(textOf(tree1)).toContain("Menampilkan 1-50 dari 60 barang");

    // Klik Tgl Berikutnya dan Halaman berikutnya
    (nextDateBtn1?.props.onClick as () => void)();
    (nextPageBtn1?.props.onClick as () => void)();

    const tree2 = renderOnce();
    const prevDateBtn2 = findElement(tree2, (el) => el.type === "button" && el.props["aria-label"] === "Tanggal sebelumnya");
    const dateInput2 = findElement(tree2, (el) => el.type === "input" && el.props.type === "date");
    const prevPageBtn2 = findElement(tree2, (el) => el.type === "button" && el.props["aria-label"] === "Halaman sebelumnya");

    expect(dateInput2?.props.value).toBe("2026-12-02");
    expect(prevDateBtn2?.props.disabled).toBe(false);
    expect(prevPageBtn2?.props.disabled).toBe(false);
    expect(textOf(tree2)).toContain("Menampilkan 51-60 dari 60 barang");

    // Klik kembali ke tanggal 1 dan halaman 1
    (prevDateBtn2?.props.onClick as () => void)();
    (prevPageBtn2?.props.onClick as () => void)();

    const tree3 = renderOnce();
    const dateInput3 = findElement(tree3, (el) => el.type === "input" && el.props.type === "date");
    expect(dateInput3?.props.value).toBe("2026-12-01");
    expect(textOf(tree3)).toContain("Menampilkan 1-50 dari 60 barang");
  });

  it("menampilkan status penyiapan otomatis sesuai divisi stok lain (Main Store / Minuman / Engineering)", () => {
    const html = textOf(
      HkDailyInput({
        store: "main",
        storeShort: "Main Store",
        tab: "main",
        items: SAMPLE_ITEMS,
        movements: [],
        months: ["2026-11-01"],
        activeMonth: "2026-11-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-01",
      }),
    );

    expect(html).toContain("Menyiapkan bulan Desember 2026 otomatis (Main Store)");
    expect(html).not.toContain("Buka Desember 2026");
    expect(html).not.toContain("—");
  });

  it("menyembunyikan tombol Tarik Final saat bulan sebelumnya sudah mode web (Januari 2027)", () => {
    const html = textOf(
      HkDailyInput({
        store: "hk",
        storeShort: "HK",
        tab: "hk",
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2027-01-01" })),
        movements: [],
        months: ["2027-01-01", "2026-12-01", "2026-11-01"],
        activeMonth: "2027-01-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2027-01-01": "web", "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2027-01-02",
      }),
    );

    expect(html).toContain("Lembar Harian Stok HK (Januari 2027)");
    expect(html).not.toContain("Tarik Final");
  });
});
