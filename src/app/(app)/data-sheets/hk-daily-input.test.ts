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

const hkActions = vi.hoisted(() => ({
  openHkWebMonth: vi.fn(async () => ({ ok: true, message: "ok" })),
  pullStoreSheetAndRefreshOpening: vi.fn(async () => ({ ok: true, message: "ok" })),
  recordHkDailyMovements: vi.fn(async () => ({ ok: true, message: "ok" })),
  updateHkMovement: vi.fn(async () => ({ ok: true, message: "ok" })),
  deleteHkMovement: vi.fn(async () => ({ ok: true, message: "ok" })),
  saveHkWebItem: vi.fn(async () => ({ ok: true, message: "ok" })),
  deleteHkWebItem: vi.fn(async () => ({ ok: true, message: "ok" })),
}));

vi.mock("@/lib/actions/hk-stock", () => hkActions);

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
        canEdit: true,
      }),
    );

    expect(archiveHtml).toContain("November 2026 adalah arsip Google Sheet");
    expect(archiveHtml).toContain("Tarik Final Nov");
    expect(archiveHtml).toContain("Pindah ke Desember 2026");

    // Non-editor (devita/awi/fadil) tidak boleh melihat tombol Tarik Final pada arsip maupun bulan web
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const nonEditorArchiveHtml = textOf(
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
        canEdit: false,
      }),
    );
    expect(nonEditorArchiveHtml).not.toContain("Tarik Final");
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

  it("mengubah tanggal dalam masa tenggang 3 hari dan pindah halaman 50 barang saat tombol navigasi diklik", () => {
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
        todayIso: "2026-12-03",
      });
    };

    const tree1 = renderOnce();
    const prevDateBtn1 = findElement(tree1, (el) => el.type === "button" && el.props["aria-label"] === "Tanggal sebelumnya");
    const nextDateBtn1 = findElement(tree1, (el) => el.type === "button" && el.props["aria-label"] === "Tanggal berikutnya");
    const dateInput1 = findElement(tree1, (el) => el.type === "input" && el.props.type === "date");
    const nextPageBtn1 = findElement(tree1, (el) => el.type === "button" && el.props["aria-label"] === "Halaman berikutnya");

    // Hari ini 2026-12-03 -> Tgl Berikutnya nonaktif (tidak boleh masa depan), Tgl Sebelumnya aktif (backdate)
    expect(dateInput1?.props.value).toBe("2026-12-03");
    expect(dateInput1?.props.min).toBe("2026-12-01");
    expect(dateInput1?.props.max).toBe("2026-12-03");
    expect(prevDateBtn1?.props.disabled).toBe(false);
    expect(nextDateBtn1?.props.disabled).toBe(true);
    expect(nextPageBtn1?.props.disabled).toBe(false);
    expect(textOf(tree1)).toContain("Menampilkan 1-50 dari 60 barang");

    // Klik Tgl Sebelumnya (backdate ke 2 Des) dan Halaman berikutnya
    (prevDateBtn1?.props.onClick as () => void)();
    (nextPageBtn1?.props.onClick as () => void)();

    const tree2 = renderOnce();
    const nextDateBtn2 = findElement(tree2, (el) => el.type === "button" && el.props["aria-label"] === "Tanggal berikutnya");
    const dateInput2 = findElement(tree2, (el) => el.type === "input" && el.props.type === "date");
    const prevPageBtn2 = findElement(tree2, (el) => el.type === "button" && el.props["aria-label"] === "Halaman sebelumnya");

    expect(dateInput2?.props.value).toBe("2026-12-02");
    expect(nextDateBtn2?.props.disabled).toBe(false);
    expect(prevPageBtn2?.props.disabled).toBe(false);
    expect(textOf(tree2)).toContain("Menampilkan 51-60 dari 60 barang");

    // Klik Tgl Berikutnya kembali ke 3 Des dan halaman 1
    (nextDateBtn2?.props.onClick as () => void)();
    (prevPageBtn2?.props.onClick as () => void)();

    const tree3 = renderOnce();
    const dateInput3 = findElement(tree3, (el) => el.type === "input" && el.props.type === "date");
    expect(dateInput3?.props.value).toBe("2026-12-03");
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

  it("mengganti tombol Barang/Opname dengan Tambah Barang, ikon pensil per baris untuk edit + alasan wajib, dan tombol Log Permanen", () => {
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: { "2026-12-01": "2026-12-02T09:00:00Z" },
          itemVersions: { "2026-12-01|2200003": 2 },
          lockedItems: { "2026-12-01|2200003": true },
          movementNotes: {},
        },
        auditLogs: {
          schemaReady: true,
          logs: [
            {
              id: "log-1",
              module: "stock",
              store: "hk",
              period_key: "2026-12-01",
              action: "item_update",
              entity_type: "item",
              entity_id: "item-1",
              item_code: "2200003",
              item_name: "Air Mineral 600 Ml",
              actor_user_id: "u-1",
              actor_username: "farras",
              actor_role: "admin",
              summary: "Koreksi / Opname barang: Stok Awal 21 -> 25",
              change_note: "Hasil opname fisik 2 Des",
              before_data: { stock_awal: 21 },
              after_data: { stock_awal: 25 },
              created_at: "2026-12-02T09:00:00Z",
            },
          ],
        },
        todayIso: "2026-12-02",
        canEdit: true,
      });
    };

    const tree1 = renderOnce();
    const text1 = textOf(tree1);
    expect(text1).not.toContain("Barang / Opname");
    expect(text1).toContain("Tambah Barang");
    expect(text1).toContain("Log Permanen (1)");
    expect(text1).toContain("Opname");

    // Klik ikon pensil langsung pada baris Air Mineral 600 Ml
    const pencilBtn = findElement(
      tree1,
      (el) => el.type === "button" && el.props["aria-label"] === "Edit barang Air Mineral 600 Ml",
    );
    expect(pencilBtn).not.toBeNull();
    (pencilBtn?.props.onClick as () => void)();

    const tree2 = renderOnce();
    const text2 = textOf(tree2);
    expect(text2).toContain("Edit Barang / Opname (HK)");
    expect(text2).toContain("Catatan / Alasan Perubahan (Wajib untuk Log Permanen)");
    expect(text2).toContain("Hapus Barang Ini");

    // Tutup modal edit lalu buka modal Log Permanen dan pastikan tidak ada tombol hapus/edit log
    const closeEditBtn = findElement(
      tree2,
      (el) => el.type === "button" && el.props["aria-label"] === "Tutup formulir barang",
    );
    (closeEditBtn?.props.onClick as () => void)();

    const tree3 = renderOnce();
    const auditBtn = findElement(
      tree3,
      (el) =>
        el.type === "button" &&
        typeof el.props.title === "string" &&
        el.props.title.includes("log audit permanen"),
    );
    expect(auditBtn).not.toBeNull();
    (auditBtn?.props.onClick as () => void)();

    const tree4 = renderOnce();
    const text4 = textOf(tree4);
    expect(text4).toContain("Log Perubahan Permanen (HK)");
    expect(text4).toContain("Append-Only");
    expect(text4).toContain("@farras");
    expect(text4).toContain("Hasil opname fisik 2 Des");
    expect(text4).not.toContain("Hapus Log");
  });

  it("meminta konfirmasi sebelum menyimpan jika angka Keluar menyebabkan stok menjadi minus, serta menampilkan badge Harga & total Log Permanen", () => {
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: { "2026-12-01|2200003": 1 },
          lockedItems: {},
          lockedPrices: { "2026-12-01|3304000": true },
          movementNotes: {},
        },
        auditLogs: {
          schemaReady: true,
          logs: [],
          totalCount: 250,
        },
        todayIso: "2026-12-02",
      });
    };

    const tree1 = renderOnce();
    const text1 = textOf(tree1);
    expect(text1).toContain("Log Permanen (250)");
    expect(text1).toContain("Harga");

    const outInput = findElement(
      tree1,
      (el) => el.type === "input" && el.props["aria-label"] === "Keluar Air Mineral 600 Ml",
    );
    expect(outInput).not.toBeNull();
    (outInput?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "30" } });

    const tree2 = renderOnce();
    const locSelect = findElement(
      tree2,
      (el) => el.type === "select" && el.props["aria-label"] === "Lokasi pemakaian Air Mineral 600 Ml",
    );
    expect(locSelect).not.toBeNull();
    (locSelect?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Room" } });

    const tree3 = renderOnce();
    const saveBtn = findElement(
      tree3,
      (el) => el.type === "button" && textOf(el).includes("Simpan 1 Barang"),
    );
    expect(saveBtn).not.toBeNull();
    (saveBtn?.props.onClick as () => void)();

    const tree4 = renderOnce();
    const text4 = textOf(tree4);
    expect(text4).toContain("stok MINUS");
    expect(text4).toContain("Tetap Simpan (Stok Minus)");
    expect(text4).toContain("Periksa Kembali");
  });

  it("menampilkan catatan opsional saat Tambah Barang Baru dan wajib catatan saat Edit/Opname barang", () => {
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: { "2026-12-01|2200003": 1 },
          lockedItems: {},
          lockedPrices: {},
          movementNotes: {},
        },
        todayIso: "2026-12-02",
      });
    };

    const tree1 = renderOnce();
    const addBtn = findElement(
      tree1,
      (el) => el.type === "button" && textOf(el).includes("Tambah Barang"),
    );
    expect(addBtn).not.toBeNull();
    (addBtn?.props.onClick as () => void)();

    const tree2 = renderOnce();
    const text2 = textOf(tree2);
    expect(text2).toContain("Tambah Barang Baru (HK)");
    expect(text2).toContain("Catatan Penambahan (opsional, tercatat di Log Permanen)");
  });

  it("meletakkan drawer Hapus Barang Ini di luar <form> edit agar Enter pada alasan hapus tidak mengirim form simpan edit", () => {
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: { "2026-12-01|2200003": 2 },
          lockedItems: {},
          lockedPrices: {},
          movementNotes: {},
        },
        todayIso: "2026-12-02",
        canEdit: true,
      });
    };

    const tree1 = renderOnce();
    const pencilBtn = findElement(
      tree1,
      (el) => el.type === "button" && el.props["aria-label"] === "Edit barang Air Mineral 600 Ml",
    );
    (pencilBtn?.props.onClick as () => void)();

    const tree2 = renderOnce();
    const toggleDeleteBtn = findElement(
      tree2,
      (el) => el.type === "button" && textOf(el).includes("Hapus Barang Ini"),
    );
    expect(toggleDeleteBtn).not.toBeNull();
    (toggleDeleteBtn?.props.onClick as () => void)();

    const tree3 = renderOnce();
    const editForm = findElement(tree3, (el) => el.type === "form");
    expect(editForm).not.toBeNull();
    // Drawer hapus harus ada di dialog, tetapi TIDAK di dalam <form> simpan edit.
    expect(textOf(tree3)).toContain("Alasan Penghapusan Barang (Wajib untuk Log Permanen)");
    expect(textOf(editForm)).not.toContain("Alasan Penghapusan Barang");
  });

  it("menolak simpan harian bila tanggal diubah ke luar bulan aktif dan mengabaikan pengosongan tanggal agar tidak menjadi NaN", () => {
    vi.clearAllMocks();
    const renderOnce = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: { "2026-12-01|2200003": 1 },
          lockedItems: {},
          lockedPrices: {},
          movementNotes: {},
        },
        todayIso: "2026-12-02",
      });
    };

    const tree1 = renderOnce();
    const dateInput = findElement(tree1, (el) => el.type === "input" && el.props.type === "date");
    expect(dateInput?.props.value).toBe("2026-12-02");

    // Mengosongkan input tanggal tidak boleh menghapus tanggal aktif menjadi NaN
    (dateInput?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "" } });
    const treeCleared = renderOnce();
    const dateAfterClear = findElement(treeCleared, (el) => el.type === "input" && el.props.type === "date");
    expect(dateAfterClear?.props.value).toBe("2026-12-02");
    expect(textOf(treeCleared)).not.toContain("NaN");

    // Ketik tanggal bulan lain (Januari 2027) lalu isi Masuk dan tekan Simpan -> wajib ditolak tanpa memanggil server action
    (dateAfterClear?.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "2027-01-05" },
    });
    const inInput = findElement(
      treeCleared,
      (el) => el.type === "input" && el.props["aria-label"] === "Masuk Air Mineral 600 Ml",
    );
    (inInput?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "5" } });

    const tree2 = renderOnce();
    const saveBtn = findElement(
      tree2,
      (el) => el.type === "button" && textOf(el).includes("Simpan 1 Barang"),
    );
    expect(saveBtn).not.toBeNull();
    (saveBtn?.props.onClick as () => void)();

    expect(hkActions.recordHkDailyMovements).not.toHaveBeenCalled();
    const tree3 = renderOnce();
    expect(textOf(tree3)).toContain("harus berada di dalam bulan aktif");
  });

  it("menghilangkan ikon pensil & edit/hapus riwayat saat canEdit=false sambil tetap menampilkan Tambah Barang, serta mengunci periode sesudah masa tenggang 3 hari", () => {
    const renderNonEditor = (todayIso: string) => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2026-12-01" })),
        movements: [
          {
            id: "mov-1",
            period_month: "2026-12-01",
            movement_date: "2026-12-02",
            item_code: "2200003",
            day: 2,
            qty_in: 5,
            qty_out: null,
            location: null,
          },
        ],
        months: ["2027-01-01", "2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2027-01-01": "web", "2026-12-01": "web", "2026-11-01": "sheet" },
          monthUpdatedAt: {},
          itemVersions: { "2026-12-01|2200003": 1 },
          movementNotes: {},
        },
        todayIso,
        canEdit: false,
      });
    };

    // Pada bulan aktif (3 Des): non-editor tidak punya ikon pensil, tetap punya Tambah Barang
    const treeActive = renderNonEditor("2026-12-03");
    expect(
      findElement(treeActive, (el) => el.type === "button" && el.props["aria-label"] === "Edit barang Air Mineral 600 Ml"),
    ).toBeNull();
    expect(findElement(treeActive, (el) => el.type === "button" && textOf(el).includes("Tambah Barang"))).not.toBeNull();

    // Buka modal Riwayat: tombol Edit & Hapus tidak boleh muncul di DOM
    const histBtn = findElement(treeActive, (el) => el.type === "button" && textOf(el).includes("Riwayat"));
    expect(histBtn).not.toBeNull();
    (histBtn?.props.onClick as () => void)();
    const treeHist = renderNonEditor("2026-12-03");
    expect(findElement(treeHist, (el) => el.type === "button" && textOf(el).trim() === "Edit")).toBeNull();
    expect(findElement(treeHist, (el) => el.type === "button" && textOf(el).trim() === "Hapus")).toBeNull();

    // Pada masa tenggang akhir periode (2 Jan 2027 untuk Des 2026): tampil spanduk Masa Tenggang 3 Hari (30-31 Des)
    stateRuntime.slots = [];
    const treeGrace = renderNonEditor("2027-01-02");
    const graceText = textOf(treeGrace);
    expect(graceText).toContain("Masa Tenggang 3 Hari");
    expect(graceText).toContain("30/12/2026");
    expect(graceText).toContain("31/12/2026");
    expect(graceText).toContain("04/01/2027");

    // Lewat masa tenggang (4 Jan 2027 untuk Des 2026): periode terkunci penuh
    stateRuntime.slots = [];
    const treeLocked = renderNonEditor("2027-01-04");
    const lockedText = textOf(treeLocked);
    expect(lockedText).toContain("Desember 2026 sudah terkunci (tutup periode)");
    expect(lockedText).toContain("03/01/2027");
    expect(lockedText).toContain("Pindah ke Januari 2027");
    expect(findElement(treeLocked, (el) => el.type === "button" && textOf(el).includes("Tambah Barang"))).toBeNull();
  });

  it("menangani gudang tanpa daftar bulan (months=[]) tanpa spinner abadi dan memblokir tampilan bulan masa depan", () => {
    const emptyStoreHtml = textOf(
      HkDailyInput({
        store: "eng",
        storeShort: "Engineering",
        items: [],
        movements: [],
        months: [],
        activeMonth: null,
        webMeta: {
          schemaReady: true,
          monthModes: {},
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-03",
        canEdit: false,
      }),
    );
    expect(emptyStoreHtml).not.toContain("Menyiapkan bulan Desember 2026 otomatis");
    expect(emptyStoreHtml).toContain("Belum ada bulan stok web");
    expect(emptyStoreHtml).not.toContain("Data bulan arsip terkunci");
    expect(emptyStoreHtml).toContain("Buka Desember 2026");

    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const futureMonthTree = HkDailyInput({
      store: "hk",
      storeShort: "HK",
      items: SAMPLE_ITEMS.map((i) => ({ ...i, period_month: "2027-01-01" })),
      movements: [],
      months: ["2027-01-01", "2026-12-01"],
      activeMonth: "2027-01-01",
      webMeta: {
        schemaReady: true,
        monthModes: { "2027-01-01": "web", "2026-12-01": "web" },
        monthUpdatedAt: {},
        itemVersions: {},
        movementNotes: {},
      },
      todayIso: "2026-12-03",
      canEdit: true,
    });
    const futureText = textOf(futureMonthTree);
    expect(futureText).toContain("Januari 2027 belum dimulai");
    expect(futureText).toContain("Pindah ke Desember 2026");
    expect(findElement(futureMonthTree, (el) => el.type === "button" && textOf(el).includes("Tambah Barang"))).toBeNull();
    expect(findElement(futureMonthTree, (el) => el.type === "button" && textOf(el).includes("Simpan Catatan"))).toBeNull();
  });

  it("mereset halaman ke 1 dan menampilkan penanda draf di bagian lain saat berpindah partId Main Store", () => {
    const foodItems = Array.from({ length: 55 }, (_, i) => ({
      period_month: "2026-12-01",
      item_code: `11${String(i + 1).padStart(5, "0")}`,
      item_name: `Bahan Makanan ${String(i + 1).padStart(2, "0")}`,
      unit: "Kg",
      stock_awal: 10,
      total_in: 0,
      total_out: 0,
      stock_akhir: 10,
      average_price: 10000,
      stock_value: 100000,
    }));
    const bevItems = Array.from({ length: 55 }, (_, i) => ({
      period_month: "2026-12-01",
      item_code: `22${String(i + 1).padStart(5, "0")}`,
      item_name: `Minuman ${String(i + 1).padStart(2, "0")}`,
      unit: "Btl",
      stock_awal: 10,
      total_in: 0,
      total_out: 0,
      stock_akhir: 10,
      average_price: 15000,
      stock_value: 150000,
    }));
    const meta = {
      schemaReady: true,
      monthModes: { "2026-12-01": "web" as const, "2026-11-01": "sheet" as const },
      monthUpdatedAt: {},
      itemVersions: {},
      movementNotes: {},
    };
    const renderPart = (partId: string, items: typeof foodItems) => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "main",
        storeShort: `Main Store ${partId}`,
        tab: "main",
        partId,
        items,
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: meta,
        todayIso: "2026-12-04",
        canEdit: true,
      });
    };

    const treeFood1 = renderPart("makanan", foodItems);
    // Isi draf pada barang pertama makanan dan pindah ke halaman 2.
    const qtyInInput = findElement(
      treeFood1,
      (el) => el.type === "input" && el.props["aria-label"] === "Masuk Bahan Makanan 01",
    );
    expect(qtyInInput).not.toBeNull();
    (qtyInInput!.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "5" } });

    const nextPageBtn = findElement(
      treeFood1,
      (el) => el.type === "button" && el.props["aria-label"] === "Halaman berikutnya",
    );
    expect(nextPageBtn).not.toBeNull();
    (nextPageBtn!.props.onClick as () => void)();

    const treeFoodPage2 = renderPart("makanan", foodItems);
    expect(textOf(treeFoodPage2)).toContain("Menampilkan 51-55 dari 55 barang");

    // Pindah ke Minuman tanpa remount: halaman kembali ke 1-50 dan penanda draf bagian lain tampil.
    const treeBev = renderPart("minuman", bevItems);
    const bevText = textOf(treeBev);
    expect(bevText).toContain("Menampilkan 1-50 dari 55 barang");
    expect(bevText).toContain("+1 draf di bagian lain");
  });

  it("mengikat konfirmasi stok minus (pendingNegativeConfirm) ke partScope sehingga tidak terbawa saat berpindah bagian Main Store", () => {
    const foodItems = [
      {
        period_month: "2026-12-01",
        item_code: "1100001",
        item_name: "Beras Premium",
        unit: "Kg",
        stock_awal: 10,
        total_in: 0,
        total_out: 0,
        stock_akhir: 10,
        average_price: 15000,
        stock_value: 150000,
      },
    ];
    const bevItems = [
      {
        period_month: "2026-12-01",
        item_code: "2200001",
        item_name: "Air Mineral 600 Ml",
        unit: "Btl",
        stock_awal: 10,
        total_in: 0,
        total_out: 0,
        stock_akhir: 10,
        average_price: 5000,
        stock_value: 50000,
      },
    ];
    const allItems = [...foodItems, ...bevItems];
    const meta = {
      schemaReady: true,
      monthModes: { "2026-12-01": "web" as const, "2026-11-01": "sheet" as const },
      monthUpdatedAt: {},
      itemVersions: {},
      movementNotes: {},
    };
    const renderPart = (partId: string | undefined, items: typeof foodItems) => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "main",
        storeShort: partId ? `Main Store ${partId}` : "Main Store",
        tab: "main",
        partId,
        items,
        movements: [],
        months: ["2026-12-01", "2026-11-01"],
        activeMonth: "2026-12-01",
        webMeta: meta,
        todayIso: "2026-12-04",
        canEdit: true,
      });
    };

    // Isi draf stok minus di bagian Minuman lebih dulu (belum menekan Simpan).
    const treeBev1 = renderPart("minuman", bevItems);
    const bevOut = findElement(treeBev1, (el) => el.type === "input" && el.props["aria-label"] === "Keluar Air Mineral 600 Ml");
    (bevOut?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "20" } });
    const treeBev2 = renderPart("minuman", bevItems);
    const bevLoc = findElement(treeBev2, (el) => el.type === "select" && el.props["aria-label"] === "Lokasi pemakaian Air Mineral 600 Ml");
    (bevLoc?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Kitchen" } });

    // Pindah ke Makanan, isi draf stok minus, lalu klik Simpan untuk memunculkan konfirmasi stok minus.
    const treeFood1 = renderPart("makanan", foodItems);
    const foodOut = findElement(treeFood1, (el) => el.type === "input" && el.props["aria-label"] === "Keluar Beras Premium");
    (foodOut?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "15" } });
    const treeFood2 = renderPart("makanan", foodItems);
    const foodLoc = findElement(treeFood2, (el) => el.type === "select" && el.props["aria-label"] === "Lokasi pemakaian Beras Premium");
    (foodLoc?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Kitchen" } });

    const treeFood3 = renderPart("makanan", foodItems);
    const saveFoodBtn = findElement(treeFood3, (el) => el.type === "button" && textOf(el).includes("Simpan 1 Barang"));
    expect(saveFoodBtn).not.toBeNull();
    (saveFoodBtn?.props.onClick as () => void)();

    const treeFoodConfirm = renderPart("makanan", foodItems);
    expect(textOf(treeFoodConfirm)).toContain("Tetap Simpan (Stok Minus)");

    // Di mode non-fullscreen, banner konfirmasi stok minus wajib berada di dalam bilah sticky bottom-0 agar selalu tampak tanpa gulir ke bawah 50 baris.
    const stickyFooter = findElement(
      treeFoodConfirm,
      (el) => el.type === "div" && typeof el.props.className === "string" && el.props.className.includes("sticky bottom-0"),
    );
    expect(stickyFooter).not.toBeNull();
    expect(textOf(stickyFooter)).toContain("Tetap Simpan (Stok Minus)");

    // Pindah ke Minuman tanpa remount: banner konfirmasi dari Makanan tidak boleh terbawa ke Minuman.
    const treeBevSwitched = renderPart("minuman", bevItems);
    expect(textOf(treeBevSwitched)).not.toContain("Tetap Simpan (Stok Minus)");

    // Kembali lagi ke Makanan: konfirmasi lama tidak boleh muncul kembali secara diam-diam.
    const treeFoodReturned = renderPart("makanan", foodItems);
    expect(textOf(treeFoodReturned)).not.toContain("Tetap Simpan (Stok Minus)");

    // Pindah ke Semua (partId=undefined): banner konfirmasi juga tidak boleh terbawa.
    const treeAllSwitched = renderPart(undefined, allItems);
    expect(textOf(treeAllSwitched)).not.toContain("Tetap Simpan (Stok Minus)");

    // Menekan Simpan di Minuman memunculkan konfirmasi khusus untuk Minuman, dan mengganti tanggal membatalkannya.
    const treeBevAgain = renderPart("minuman", bevItems);
    const saveBevBtn = findElement(treeBevAgain, (el) => el.type === "button" && textOf(el).includes("Simpan 1 Barang"));
    expect(saveBevBtn).not.toBeNull();
    (saveBevBtn?.props.onClick as () => void)();
    const treeBevConfirm = renderPart("minuman", bevItems);
    expect(textOf(treeBevConfirm)).toContain("Tetap Simpan (Stok Minus)");
    expect(textOf(treeBevConfirm)).toContain("Air Mineral 600 Ml");

    const prevDateBtn = findElement(treeBevConfirm, (el) => el.type === "button" && el.props["aria-label"] === "Tanggal sebelumnya");
    expect(prevDateBtn).not.toBeNull();
    (prevDateBtn?.props.onClick as () => void)();
    const treeBevDateChanged = renderPart("minuman", bevItems);
    expect(textOf(treeBevDateChanged)).not.toContain("Tetap Simpan (Stok Minus)");
  });

  it("kolom pencarian menemukan barang lintas halaman (dari halaman 1 ke halaman 2 atau sebaliknya) termasuk pencarian multi-kata", () => {
    const manyItems = Array.from({ length: 70 }, (_, idx) => ({
      period_month: "2026-12-01",
      item_code: idx === 65 ? "2200004" : `4450${String(idx + 1).padStart(3, "0")}`,
      item_name: idx === 65 ? "Air Mineral 19 Ltr" : idx === 2 ? "Paku 12 Cm" : `Barang Uji ${idx + 1}`,
      unit: "Pcs",
      stock_awal: 5,
      total_in: 0,
      total_out: 0,
      stock_akhir: 5,
      average_price: null,
      stock_value: 0,
      row_no: idx + 1,
    }));
    const meta = {
      schemaReady: true,
      monthModes: { "2026-12-01": "web" as const },
      monthUpdatedAt: {},
      itemVersions: {},
      movementNotes: {},
    };
    const render = () => {
      stateRuntime.cursor = 0;
      return HkDailyInput({
        store: "eng",
        storeShort: "Engineering",
        tab: "eng",
        items: manyItems,
        movements: [],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: meta,
        todayIso: "2026-12-08",
        canEdit: true,
      });
    };

    // Di halaman 1, barang urutan ke-66 (halaman 2) belum terlihat sebelum dicari.
    const page1 = render();
    expect(textOf(page1)).not.toContain("Air Mineral 19 Ltr");

    // Cari dari halaman 1 memakai multi-kata "air 19": barang di halaman 2 langsung muncul.
    const searchInput1 = findElement(page1, (el) => el.type === "input" && el.props["aria-label"] === "Cari nama atau kode barang");
    expect(searchInput1).not.toBeNull();
    (searchInput1?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "air 19" } });
    const foundFromPage1 = render();
    expect(textOf(foundFromPage1)).toContain("Air Mineral 19 Ltr");

    // Hapus pencarian, pindah ke halaman 2, lalu cari barang di halaman 1 ("paku 12"): kembali muncul di halaman 1.
    const clearBtn = findElement(foundFromPage1, (el) => el.type === "button" && el.props["aria-label"] === "Hapus pencarian");
    (clearBtn?.props.onClick as () => void)();
    const cleared = render();
    const page2Btn = findElement(cleared, (el) => el.type === "button" && textOf(el).trim() === "2");
    expect(page2Btn).not.toBeNull();
    (page2Btn?.props.onClick as () => void)();
    const page2 = render();
    expect(textOf(page2)).toContain("Air Mineral 19 Ltr");
    expect(textOf(page2)).not.toContain("Paku 12 Cm");

    const searchInput2 = findElement(page2, (el) => el.type === "input" && el.props["aria-label"] === "Cari nama atau kode barang");
    (searchInput2?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "paku 12" } });
    const foundFromPage2 = render();
    expect(textOf(foundFromPage2)).toContain("Paku 12 Cm");
  });

  it("menampilkan angka stok 3 desimal secara utuh (mis. 0,445 dan 4,175) tanpa dibulatkan ke 2 desimal", () => {
    const decimalItems = [
      {
        period_month: "2026-12-01",
        item_code: "1107053",
        item_name: "Cokelat Rice / Meises @1kg",
        unit: "Kg",
        stock_awal: 0.445,
        total_in: 0,
        total_out: 0,
        stock_akhir: 0.445,
        average_price: null,
        stock_value: 0,
        row_no: 1,
      },
      {
        period_month: "2026-12-01",
        item_code: "1101013",
        item_name: "Udang Berut (Windu)",
        unit: "Kg",
        stock_awal: 4.175,
        total_in: 0,
        total_out: 0,
        stock_akhir: 4.175,
        average_price: null,
        stock_value: 0,
        row_no: 2,
      },
    ];
    const html = textOf(
      HkDailyInput({
        store: "sg_food",
        storeShort: "SG Food",
        tab: "sg_food",
        items: decimalItems,
        movements: [],
        months: ["2026-12-01"],
        activeMonth: "2026-12-01",
        webMeta: {
          schemaReady: true,
          monthModes: { "2026-12-01": "web" },
          monthUpdatedAt: {},
          itemVersions: {},
          movementNotes: {},
        },
        todayIso: "2026-12-08",
        canEdit: true,
      }),
    );
    expect(html).toContain("0,445");
    expect(html).toContain("4,175");
    expect(html).not.toContain("0,45");
    expect(html).not.toContain("4,18");
  });
});
