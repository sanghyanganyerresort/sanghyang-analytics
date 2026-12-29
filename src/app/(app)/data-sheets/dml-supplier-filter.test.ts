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
  };
});

vi.mock("react-dom", () => ({
  createPortal: (node: ReactNode) => node,
}));

import { DML_NO_SUPPLIER_LABEL, DML_NO_SUPPLIER_TOKEN, type DmlSupplierOption } from "@/lib/sheets/dml-table-export";
import { DmlSupplierFilterPopover } from "./dml-supplier-filter";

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

const SAMPLE_OPTIONS: DmlSupplierOption[] = [
  { value: "ADAF SAFEER INDONESIA", label: "ADAF SAFEER INDONESIA", count: 1, isEmptyOption: false },
  { value: "ADI SUKSES ABADI (VIT)", label: "ADI SUKSES ABADI (VIT)", count: 3, isEmptyOption: false },
  { value: "CASH ANYER", label: "CASH ANYER", count: 1, isEmptyOption: false },
  { value: "DARUS PUTRA", label: "DARUS PUTRA", count: 4, isEmptyOption: false },
  { value: "PT INDOFOOD", label: "PT INDOFOOD", count: 2, isEmptyOption: false },
  { value: "SUKANDA JAYA", label: "SUKANDA JAYA", count: 5, isEmptyOption: false },
  { value: DML_NO_SUPPLIER_TOKEN, label: DML_NO_SUPPLIER_LABEL, count: 10, isEmptyOption: true },
];

describe("DmlSupplierFilterPopover", () => {
  beforeEach(() => {
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
    vi.stubGlobal("document", { body: {} });
  });

  function renderPopover(overrides: Partial<Parameters<typeof DmlSupplierFilterPopover>[0]> = {}) {
    stateRuntime.cursor = 0;
    return DmlSupplierFilterPopover({
      anchorRef: { current: null },
      initialPos: { top: 120, left: 200, placement: "bottom" },
      label: "Supplier VHP",
      rule: undefined,
      options: SAMPLE_OPTIONS,
      supplierSortDir: null,
      onChangeRule: vi.fn(),
      onChangeSupplierSort: vi.fn(),
      onClose: vi.fn(),
      ...overrides,
    });
  }

  it("mendukung pencarian supplier, tombol Hanya Hasil, tombol cepat Ada Supplier VHP, urut A–Z, dan Reset", () => {
    const onChangeRule = vi.fn();
    const onChangeSupplierSort = vi.fn();
    const onClose = vi.fn();

    const tree1 = renderPopover({ onChangeRule, onChangeSupplierSort, onClose });
    // Kotak cari muncul karena options > 5
    const searchInput = findElement(
      tree1,
      (el) => el.type === "input" && el.props["aria-label"] === "Cari nama di filter Supplier VHP",
    );
    expect(searchInput).not.toBeNull();
    (searchInput?.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "SUKANDA" },
    });

    const treeSearched = renderPopover({ onChangeRule, onChangeSupplierSort, onClose });
    expect(textOf(treeSearched)).toContain("SUKANDA JAYA");
    expect(textOf(treeSearched)).not.toContain("CASH ANYER");

    // Klik "Hanya Hasil" agar checklist hanya memilih hasil pencarian (SUKANDA JAYA) lalu klik "Terapkan"
    const onlyHitsBtn = findElement(
      treeSearched,
      (el) => el.type === "button" && textOf(el).trim() === "Hanya Hasil",
    );
    expect(onlyHitsBtn).not.toBeNull();
    (onlyHitsBtn?.props.onClick as () => void)();

    const treeSelected = renderPopover({ onChangeRule, onChangeSupplierSort, onClose });
    const applyBtn = findElement(
      treeSelected,
      (el) => el.type === "button" && textOf(el).trim() === "Terapkan",
    );
    expect(applyBtn?.props.disabled).toBe(false);
    (applyBtn?.props.onClick as () => void)();

    expect(onChangeRule).toHaveBeenCalledWith({
      mode: "values",
      selectedSuppliers: ["SUKANDA JAYA"],
    });
    expect(onClose).toHaveBeenCalled();

    // Klik urut Supplier A–Z
    const sortAzBtn = findElement(
      treeSelected,
      (el) => el.type === "button" && textOf(el).includes("Supplier A–Z"),
    );
    expect(sortAzBtn).not.toBeNull();
    (sortAzBtn?.props.onClick as () => void)();
    expect(onChangeSupplierSort).toHaveBeenCalledWith("asc");

    // Klik saringan cepat Ada Supplier VHP (memiliki aria-pressed)
    const withSupplierBtn = findElement(
      treeSelected,
      (el) => el.type === "button" && textOf(el).trim() === "Ada Supplier VHP",
    );
    expect(withSupplierBtn?.props["aria-pressed"]).toBe(false);
    (withSupplierBtn?.props.onClick as () => void)();
    expect(onChangeRule).toHaveBeenCalledWith({ mode: "with_supplier" });
  });

  it("menonaktifkan Terapkan dan tidak mengunci tabel ke 0 baris saat daftar pilihan kosong (options.length === 0)", () => {
    const onChangeRule = vi.fn();
    const onClose = vi.fn();

    const tree = renderPopover({ options: [], onChangeRule, onClose });
    const applyBtn = findElement(
      tree,
      (el) => el.type === "button" && textOf(el).trim() === "Terapkan",
    );
    expect(applyBtn).not.toBeNull();
    expect(applyBtn?.props.disabled).toBe(true);

    // Meski handler dipanggil paksa, rule tetap direset ke undefined (bukan selectedSuppliers: [])
    (applyBtn?.props.onClick as () => void)();
    expect(onChangeRule).toHaveBeenCalledWith(undefined);
    expect(onClose).toHaveBeenCalled();
  });
});
