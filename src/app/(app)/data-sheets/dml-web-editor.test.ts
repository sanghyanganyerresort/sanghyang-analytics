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
    useRef: <T,>(initial: T) => {
      const idx = stateRuntime.cursor++;
      if (!(idx in stateRuntime.slots)) {
        stateRuntime.slots[idx] = { current: initial };
      }
      return stateRuntime.slots[idx] as { current: T };
    },
    useEffect: vi.fn(),
    useTransition: () => [false, (fn: () => void) => fn()] as const,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const dmlActions = vi.hoisted(() => ({
  createDmlWebSheet: vi.fn(async () => ({ ok: true, sheetName: "02-12-26", message: "ok" })),
  saveDmlWebLine: vi.fn(async () => ({ ok: true, sheetName: "02-12-26", message: "ok" })),
  deleteDmlWebLine: vi.fn(async () => ({ ok: true, sheetName: "02-12-26", message: "ok" })),
  deleteDmlWebSheet: vi.fn(async () => ({ ok: true, message: "ok" })),
}));

vi.mock("@/lib/actions/dml-web", () => dmlActions);

import { DmlSection } from "./dml-section";
import { DmlWebEditor } from "./dml-web-editor";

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

const SAMPLE_SHEET = {
  sheet_name: "02-12-26",
  list_date: "2026-12-02",
  total_request: 630000,
  sheet_grand_total: 630000,
  line_count: 1,
  outlets: [{ outlet: "MAIN KITCHEN", total: 630000, lineCount: 1, sheetSubtotal: 630000 }],
  warnings: [],
};

const SAMPLE_LINES = [
  {
    id: "line-1",
    row_no: 1,
    outlet: "MAIN KITCHEN",
    item_code: "1102001",
    item_name: "Ayam Fillet Segar",
    unit: "Kg",
    price: 42000,
    soh: 3,
    qty_req: 15,
    total: 630000,
    purchase_channel: "DARUS PUTRA",
    note: "Pagi jam 07.00",
  },
];

describe("DmlWebEditor & DmlSection wajib catatan edit/hapus + Log Permanen", () => {
  beforeEach(() => {
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    vi.clearAllMocks();
  });

  it("menampilkan catatan opsional saat Tambah Barang DML dan mewajibkan alasan perubahan saat Edit Barang DML", () => {
    const renderEditor = () => {
      stateRuntime.cursor = 0;
      return DmlWebEditor({
        sheet: SAMPLE_SHEET,
        lines: SAMPLE_LINES,
        webMeta: {
          schemaReady: true,
          sheetModes: { "02-12-26": "web" },
          sheetUpdatedAt: { "02-12-26": "2026-12-02T09:00:00Z" },
          lineVersions: { "line-1": 1 },
        },
        catalogRows: [],
        canEdit: true,
      });
    };

    const tree1 = renderEditor();
    const addBtn = findElement(
      tree1,
      (el) => el.type === "button" && textOf(el).includes("Tambah Barang"),
    );
    expect(addBtn).not.toBeNull();
    (addBtn?.props.onClick as () => void)();

    // Modal Tambah Barang menampilkan catatan opsional untuk Log Permanen
    const tree2 = renderEditor();
    const text2 = textOf(tree2);
    expect(text2).toContain("Tambah Barang DML");
    expect(text2).toContain("Catatan Penambahan (opsional, tercatat di Log Permanen)");

    // Tutup modal tambah lalu buka modal Edit Barang
    const closeBtn = findElement(
      tree2,
      (el) => el.type === "button" && el.props["aria-label"] === "Tutup formulir barang DML",
    );
    (closeBtn?.props.onClick as () => void)();

    const tree3 = renderEditor();
    const editBtn = findElement(
      tree3,
      (el) => el.type === "button" && textOf(el).trim() === "Edit",
    );
    expect(editBtn).not.toBeNull();
    (editBtn?.props.onClick as () => void)();

    const tree4 = renderEditor();
    expect(textOf(tree4)).toContain("Ubah Barang DML");
    expect(textOf(tree4)).toContain("Alasan / Catatan Perubahan (Wajib untuk Log Permanen)");

    // Submit Edit tanpa alasan perubahan harus ditolak di sisi klien tanpa memanggil server action
    const editForm = findElement(tree4, (el) => el.type === "form");
    expect(editForm).not.toBeNull();
    (editForm?.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: () => {} });
    expect(dmlActions.saveDmlWebLine).not.toHaveBeenCalled();

    const tree5 = renderEditor();
    expect(textOf(tree5)).toContain("wajib diisi minimal 3 karakter");
  });

  it("menampilkan tombol Log Permanen dengan totalCount dan modal read-only di DmlSection", () => {
    const renderSection = () => {
      stateRuntime.cursor = 0;
      return DmlSection({
        sheets: [SAMPLE_SHEET],
        selected: SAMPLE_SHEET,
        lines: SAMPLE_LINES,
        webMeta: {
          schemaReady: true,
          sheetModes: { "02-12-26": "web" },
          sheetUpdatedAt: { "02-12-26": "2026-12-02T09:00:00Z" },
          lineVersions: { "line-1": 1 },
        },
        auditLogs: {
          schemaReady: true,
          logs: [
            {
              id: "dml-log-1",
              module: "dml",
              store: "dml",
              period_key: "02-12-26",
              action: "dml_line_update",
              entity_type: "dml_line",
              entity_id: "line-1",
              item_code: "1102001",
              item_name: "Ayam Fillet Segar",
              actor_user_id: "u-1",
              actor_username: "farras",
              actor_role: "admin",
              summary: "Ubah baris DML (MAIN KITCHEN): Ayam Fillet Segar",
              change_note: "Revisi harga supplier",
              before_data: { price: 40000 },
              after_data: { price: 42000 },
              created_at: "2026-12-02T09:00:00Z",
            },
          ],
          totalCount: 242,
        },
        todayIso: "2026-12-02",
      });
    };

    const tree1 = renderSection();
    const text1 = textOf(tree1);
    expect(text1).toContain("Log Permanen (242)");

    const auditBtn = findElement(
      tree1,
      (el) =>
        el.type === "button" &&
        typeof el.props.title === "string" &&
        el.props.title.includes("log audit permanen"),
    );
    expect(auditBtn).not.toBeNull();
    (auditBtn?.props.onClick as () => void)();

    const tree2 = renderSection();
    const text2 = textOf(tree2);
    expect(text2).toContain("Log Perubahan Permanen (DML)");
    expect(text2).toContain("total 242 log permanen di PostgreSQL");
    expect(text2).toContain("Revisi harga supplier");
    expect(text2).not.toContain("Hapus Log");
  });

  it("mengosongkan itemCode hasil autofill katalog saat Nama Barang diubah ke barang baru agar kode lama tidak terbawa", () => {
    const renderEditor = () => {
      stateRuntime.cursor = 0;
      return DmlWebEditor({
        sheet: SAMPLE_SHEET,
        lines: SAMPLE_LINES,
        webMeta: {
          schemaReady: true,
          sheetModes: { "02-12-26": "web" },
          sheetUpdatedAt: { "02-12-26": "2026-12-02T09:00:00Z" },
          lineVersions: { "line-1": 1 },
        },
        catalogRows: [
          {
            outlet: "MAIN KITCHEN",
            item_code: "1102001",
            item_name: "Ayam Fillet Segar",
            unit: "Kg",
            price: 42000,
            purchase_channel: "DARUS PUTRA",
          },
        ],
      });
    };

    const tree1 = renderEditor();
    const addBtn = findElement(tree1, (el) => el.type === "button" && textOf(el).includes("Tambah Barang"));
    (addBtn?.props.onClick as () => void)();

    // Pilih barang dari katalog -> itemCode terisi otomatis 1102001
    const tree2 = renderEditor();
    const nameInput1 = findElement(tree2, (el) => el.type === "input" && el.props.list === "dml-catalog-items");
    expect(nameInput1).not.toBeNull();
    (nameInput1?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Ayam Fillet Segar" } });

    const tree3 = renderEditor();
    const codeInput1 = findElement(tree3, (el) => el.type === "input" && el.props.placeholder === "Contoh: 1102001");
    expect(codeInput1?.props.value).toBe("1102001");

    // Ubah Nama Barang ke barang baru di luar katalog -> itemCode autofill dibersihkan
    const nameInput2 = findElement(tree3, (el) => el.type === "input" && el.props.list === "dml-catalog-items");
    (nameInput2?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Ayam Kampung Organik" } });

    const tree4 = renderEditor();
    const codeInput2 = findElement(tree4, (el) => el.type === "input" && el.props.placeholder === "Contoh: 1102001");
    expect(codeInput2?.props.value).toBe("");

    // Ketik kode manual lalu ubah nama -> kode manual tetap dipertahankan
    (codeInput2?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "MANUAL-99" } });
    const tree5 = renderEditor();
    const nameInput3 = findElement(tree5, (el) => el.type === "input" && el.props.list === "dml-catalog-items");
    (nameInput3?.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Ayam Kampung Organik 2" } });

    const tree6 = renderEditor();
    const codeInput3 = findElement(tree6, (el) => el.type === "input" && el.props.placeholder === "Contoh: 1102001");
    expect(codeInput3?.props.value).toBe("MANUAL-99");
  });

  it("menampilkan status kosong (tanpa spinner abadi) di DmlSection saat tidak ada lembar dan autoOpening=false", () => {
    stateRuntime.cursor = 0;
    const emptyTree = DmlSection({
      sheets: [],
      selected: undefined,
      lines: [],
      webMeta: {
        schemaReady: true,
        sheetModes: {},
        sheetUpdatedAt: {},
        lineVersions: {},
      },
      autoOpening: false,
      todayIso: "2026-12-02",
    });
    const emptyText = textOf(emptyTree);
    expect(emptyText).toContain("Belum ada lembar DML aktif");
    expect(emptyText).not.toContain("Menyiapkan lembar DML baru hari ini secara otomatis");

    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const loadingTree = DmlSection({
      sheets: [],
      selected: undefined,
      lines: [],
      webMeta: {
        schemaReady: true,
        sheetModes: {},
        sheetUpdatedAt: {},
        lineVersions: {},
      },
      autoOpening: true,
      todayIso: "2026-12-02",
    });
    expect(textOf(loadingTree)).toContain("Menyiapkan lembar DML baru hari ini secara otomatis");
  });

  it("menyembunyikan tombol Edit, Hapus, dan Hapus Lembar di DmlWebEditor saat canEdit=false sambil mempertahankan Tambah Barang", () => {
    stateRuntime.cursor = 0;
    const tree = DmlWebEditor({
      sheet: SAMPLE_SHEET,
      lines: SAMPLE_LINES,
      webMeta: {
        schemaReady: true,
        sheetModes: { "02-12-26": "web" },
        sheetUpdatedAt: { "02-12-26": "2026-12-02T09:00:00Z" },
        lineVersions: { "line-1": 1 },
      },
      catalogRows: [],
      canEdit: false,
    });
    expect(findElement(tree, (el) => el.type === "button" && textOf(el).includes("Tambah Barang"))).not.toBeNull();
    expect(findElement(tree, (el) => el.type === "button" && textOf(el).trim() === "Edit")).toBeNull();
    expect(findElement(tree, (el) => el.type === "button" && textOf(el).trim() === "Hapus")).toBeNull();
    expect(findElement(tree, (el) => el.type === "button" && textOf(el).includes("Hapus Lembar"))).toBeNull();
  });

  it("menyembunyikan Buka Tanggal dan tombol input/edit/hapus saat readOnly=true sambil mempertahankan tampilan DML identik baca-saja", () => {
    const renderReadOnly = () => {
      stateRuntime.cursor = 0;
      return DmlSection({
        sheets: [SAMPLE_SHEET],
        selected: SAMPLE_SHEET,
        lines: SAMPLE_LINES,
        webMeta: {
          schemaReady: true,
          sheetModes: { "02-12-26": "web" },
          sheetUpdatedAt: { "02-12-26": "2026-12-02T09:00:00Z" },
          lineVersions: { "line-1": 1 },
        },
        auditLogs: { schemaReady: true, logs: [], totalCount: 12 },
        todayIso: "2026-12-02",
        canEdit: false,
        readOnly: true,
      });
    };

    const tree1 = renderReadOnly();
    expect(findElement(tree1, (el) => el.type === "form")).toBeNull();
    const editorEl = findElement(tree1, (el) => el.type === DmlWebEditor);
    expect(editorEl).not.toBeNull();
    expect(editorEl?.props.readOnly).toBe(true);
    expect(editorEl?.props.canEdit).toBe(false);
    const text1 = textOf(tree1);
    expect(text1).not.toContain("Buka Tanggal");
    expect(text1).toContain("Ringkasan per Outlet");
    expect(text1).toContain("Unduh CSV");
    expect(text1).toContain("Log Permanen (12)");

    // Render langsung DmlWebEditor dengan readOnly=true (meski canEdit=true): seluruh tombol mutasi hilang bersih
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    const editorTree = DmlWebEditor({
      sheet: SAMPLE_SHEET,
      lines: SAMPLE_LINES,
      webMeta: {
        schemaReady: true,
        sheetModes: { "02-12-26": "web" },
        sheetUpdatedAt: { "02-12-26": "2026-12-02T09:00:00Z" },
        lineVersions: { "line-1": 1 },
      },
      catalogRows: [],
      canEdit: true,
      readOnly: true,
    });
    expect(findElement(editorTree, (el) => el.type === "button" && textOf(el).includes("Tambah Barang"))).toBeNull();
    expect(findElement(editorTree, (el) => el.type === "button" && textOf(el).trim() === "Edit")).toBeNull();
    expect(findElement(editorTree, (el) => el.type === "button" && textOf(el).trim() === "Hapus")).toBeNull();
    expect(findElement(editorTree, (el) => el.type === "button" && textOf(el).includes("Hapus Lembar"))).toBeNull();
    const editorText = textOf(editorTree);
    expect(editorText).toContain("Mode baca-saja");
    expect(editorText).toContain("Ayam Fillet Segar");
  });
});
