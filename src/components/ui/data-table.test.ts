import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { DataTable, sortRows, type Column, type DataTableSort } from "./data-table";

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => [
      typeof initial === "function" ? (initial as () => T)() : initial,
      vi.fn(),
    ],
    useMemo: <T,>(factory: () => T) => factory(),
  };
});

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

type Row = { name: string; value: number | null };
const cols: Column<Row>[] = [
  { key: "name", header: "Nama", sort: (r) => r.name, render: (r) => r.name },
  { key: "value", header: "Nilai", sort: (r) => r.value, render: (r) => String(r.value) },
  { key: "plain", header: "Tanpa urut", render: () => "" },
];
const rows: Row[] = [
  { name: "Bistro", value: 20 },
  { name: "Room", value: null },
  { name: "Adi", value: 50 },
];

describe("sortRows", () => {
  it("sorts numbers both ways and keeps empty values last", () => {
    expect(sortRows(rows, cols, { key: "value", dir: "desc" }).map((r) => r.name)).toEqual(["Adi", "Bistro", "Room"]);
    expect(sortRows(rows, cols, { key: "value", dir: "asc" }).map((r) => r.name)).toEqual(["Bistro", "Adi", "Room"]);
  });

  it("sorts text alphabetically", () => {
    expect(sortRows(rows, cols, { key: "name", dir: "asc" }).map((r) => r.name)).toEqual(["Adi", "Bistro", "Room"]);
  });

  it("leaves the order alone for a column without a sort value", () => {
    expect(sortRows(rows, cols, { key: "plain", dir: "asc" })).toBe(rows);
  });
});

describe("DataTable controlled sort & headerAction", () => {
  it("meneruskan klik sort terkendali ke onSortChange dan merender headerAction sejajar tanpa nested button", () => {
    const received: Array<DataTableSort | null> = [];
    const colsWithAction: Column<Row>[] = [
      {
        key: "name",
        header: "Nama",
        headerAction: createElement("button", { type: "button", "aria-label": "Filter Nama" }, "F"),
        sort: (r) => r.name,
        render: (r) => r.name,
      },
      { key: "value", header: "Nilai", sort: (r) => r.value, render: (r) => String(r.value ?? "-") },
    ];

    const tree = DataTable({
      rows,
      columns: colsWithAction,
      rowKey: (r) => r.name,
      sort: { key: "name", dir: "desc" },
      onSortChange: (next) => received.push(next),
    });

    const ths = findElements(tree, (el) => el.type === "th");
    expect(ths[0]?.props["aria-sort"]).toBe("descending");

    // Pastikan tidak ada <button> bersarang di dalam <button>
    const buttons = findElements(tree, (el) => el.type === "button");
    expect(buttons.length).toBeGreaterThanOrEqual(3);
    for (const btn of buttons) {
      const nestedButtons = findElements(btn.props.children as ReactNode, (el) => el.type === "button");
      expect(nestedButtons).toHaveLength(0);
    }

    // Klik sort pada kolom Nama yang sedang desc -> berubah ke asc
    const sortNameBtn = buttons.find((b) => String(b.props.className ?? "").includes("uppercase"));
    expect(sortNameBtn).toBeDefined();
    (sortNameBtn?.props.onClick as () => void)();
    expect(received).toEqual([{ key: "name", dir: "asc" }]);
  });
});
