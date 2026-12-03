import { cellNumber, cellText, headerKey, type RawCell } from "./cell";
import type { SheetRow } from "./dml-parser";
import type { HkItem, HkMonth, HkMovement, HkParseResult } from "./hk-parser";
import { dateInMonth, daysInMonth } from "./month-name";
import { monthForUnnamedTab } from "./store-sheets";

/**
 * Outlet opname tabs the owner listed for "Daily Inventory" (3 Dec 2026, study in data/raw/sheets-audit-*):
 * - F&B layout (Kitchen, SG Food, SG Bev, Bistro): NO | No Art | ITEM | Price | D-Unit | .. | Stok Awal |
 *   [TOTAL] IN, TF.., OUT | Stok Akhir, then per day IN, TF.., OUT. Days are dates (01/11/26) or 1..31.
 * - Bar layout (d'Bar, DBC): Art No | Description | D-Unit | Cont (unit price) | SAW | Total IN | Total TF |
 *   Total Sales | SAK, then per day IN | TF | Sales (Botol, Mixing) | | Stock Akhir | Opname Bill | Selisih.
 * Figures are taken as written; doubtful rows become warnings instead of being corrected.
 */

const ITEM_CODE = /^\d{5,}$/;
const STOCK_AWAL = /^sto(c)?k awal$/;
const STOCK_AKHIR = /^sto(c)?k akhir$/;

/** Where an outlet's "out" column sends the goods, in words the staff use. */
function outLocation(label: string): string | null {
  if (label === "out") return "Pemakaian";
  if (label === "tf") return "Transfer";
  const tf = /^tf (.+)$/.exec(label);
  if (tf) return `Transfer ${tf[1].toUpperCase()}`;
  return null;
}

interface DayColumn {
  day: number;
  /** "YYYY-MM" when the header holds a full date. */
  month: string | null;
  col: number;
}

/** Excel day serials of 2000-01-01 and 2100-01-01: the streaming reader skips styles, so date headers arrive as these numbers. */
const SERIAL_2000 = 36526;
const SERIAL_2100 = 73051;
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

function dayHeader(v: RawCell): { day: number; month: string | null } | null {
  const raw = v !== null && typeof v === "object" && !(v instanceof Date) && "result" in (v as object) ? (v as { result: unknown }).result : v;
  const date = raw instanceof Date ? raw : null;
  const n = date ? null : cellNumber(raw);
  const asDate =
    date ?? (n?.kind === "number" && Number.isInteger(n.value) && n.value >= SERIAL_2000 && n.value < SERIAL_2100 ? new Date(EXCEL_EPOCH_MS + n.value * 86_400_000) : null);
  if (asDate) return { day: asDate.getUTCDate(), month: asDate.toISOString().slice(0, 7) };
  if (n?.kind === "number" && Number.isInteger(n.value) && n.value >= 1 && n.value <= 31) return { day: n.value, month: null };
  return null;
}

function findDays(header: RawCell[], fromCol: number): DayColumn[] {
  const days: DayColumn[] = [];
  for (let col = fromCol; col < header.length; col++) {
    const d = dayHeader(header[col]);
    if (d) days.push({ ...d, col });
  }
  return days;
}

/**
 * A tab without dates is last month's in the first week of a month when it already has later days, as
 * for the other stock sheets; an empty one (Bistro, Nov 2026) is treated the same way, since the team
 * starts the new month on the web rather than in this tab.
 */
function outletMonth(days: DayColumn[], lastFilledDay: number | null, today: string): string {
  const dated = days.find((d) => d.month !== null);
  if (dated) return dated.month!;
  return monthForUnnamedTab(lastFilledDay ?? 31, today);
}

interface Movement {
  col: number;
  kind: "in" | "out";
  location: string | null;
}

interface Layout {
  firstDataRow: number;
  codeCol: number;
  nameCol: number;
  unitCol: number | null;
  contentCol: number | null;
  priceCol: number | null;
  awalCol: number;
  akhirCol: number;
  totalIn: number[];
  totalOut: number[];
  days: { day: DayColumn; columns: Movement[] }[];
}

function fnbLayout(rows: SheetRow[]): Layout | null {
  const h = rows.findIndex((r) => {
    const keys = Array.from(r.values, headerKey);
    return keys.includes("no art") && keys.some((k) => STOCK_AKHIR.test(k));
  });
  if (h < 0) return null;
  const header = Array.from(rows[h].values);
  const sub = Array.from(rows[h + 1]?.values ?? []);
  const keys = header.map(headerKey);
  const subKeys = sub.map(headerKey);
  const find = (test: (k: string) => boolean) => {
    const i = keys.findIndex(test);
    return i < 0 ? null : i;
  };
  const codeCol = find((k) => k === "no art")!;
  const awalCol = find((k) => STOCK_AWAL.test(k));
  const akhirCol = find((k) => STOCK_AKHIR.test(k))!;
  if (awalCol === null) return null;

  const label = (col: number) => (["in", "out"].includes(keys[col]) || keys[col].startsWith("tf") ? keys[col] : subKeys[col] ?? "");
  const totalIn: number[] = [];
  const totalOut: number[] = [];
  for (let col = awalCol + 1; col < akhirCol; col++) {
    const l = label(col);
    if (l === "in") totalIn.push(col);
    else if (outLocation(l)) totalOut.push(col);
  }

  const dayCols = findDays(header, akhirCol + 1);
  const days = dayCols.map((day, i) => {
    const end = dayCols[i + 1]?.col ?? day.col + (i > 0 ? day.col - dayCols[i - 1].col : 1);
    const columns: Movement[] = [];
    for (let col = day.col; col < end; col++) {
      const l = subKeys[col] ?? "";
      if (l === "in") columns.push({ col, kind: "in", location: null });
      else if (outLocation(l)) columns.push({ col, kind: "out", location: outLocation(l) });
    }
    return { day, columns };
  });

  return {
    firstDataRow: rows[h + 1]?.number ?? rows[h].number,
    codeCol,
    nameCol: find((k) => k === "item") ?? codeCol + 1,
    unitCol: find((k) => k === "d-unit"),
    contentCol: find((k) => k === "content"),
    priceCol: find((k) => k === "price"),
    awalCol,
    akhirCol,
    totalIn,
    totalOut,
    days,
  };
}

function barLayout(rows: SheetRow[]): Layout | null {
  const top = rows.slice(0, 4);
  const locate = (key: string) => {
    for (const r of top) {
      const col = Array.from(r.values, headerKey).indexOf(key);
      if (col >= 0) return { row: r, col };
    }
    return null;
  };
  const tIn = locate("total in");
  const tTf = locate("total tf");
  const tSales = locate("total sales");
  const code = locate("art no");
  if (!tIn || !tTf || !tSales || !code) return null;
  const akhirCol = tSales.col + 1;

  const dayRow = top.find((r) => findDays(Array.from(r.values), akhirCol + 1).length > 0);
  if (!dayRow) return null;
  const dayCols = findDays(Array.from(dayRow.values), akhirCol + 1);
  const below = rows.filter((r) => r.number > dayRow.number).slice(0, 2);
  const labelAt = (col: number) => below.map((r) => headerKey(r.values[col])).find((k) => k !== "") ?? "";

  const days = dayCols.map((day, i) => {
    const end = dayCols[i + 1]?.col ?? day.col + (i > 0 ? day.col - dayCols[i - 1].col : 1);
    const columns: Movement[] = [];
    for (let col = day.col; col < end; col++) {
      const l = labelAt(col);
      if (l === "in") columns.push({ col, kind: "in", location: null });
      else if (l === "tf") columns.push({ col, kind: "out", location: "Transfer" });
      else if (l === "sales" || l === "botol") columns.push({ col, kind: "out", location: "Terjual botol" });
      else if (l === "mixing") columns.push({ col, kind: "out", location: "Terjual mixing" });
    }
    return { day, columns };
  });

  const keysOf = (key: string) => locate(key)?.col ?? null;
  return {
    firstDataRow: Math.max(...top.slice(0, 3).map((r) => r.number)),
    codeCol: code.col,
    nameCol: keysOf("description") ?? code.col + 1,
    unitCol: keysOf("d-unit"),
    contentCol: null,
    priceCol: keysOf("cont"),
    awalCol: tIn.col - 1,
    akhirCol,
    totalIn: [tIn.col],
    totalOut: [tTf.col, tSales.col],
    days,
  };
}

/** Last day with any movement written, to tell which month an undated tab belongs to. */
function lastFilledDay(rows: SheetRow[], layout: Layout): number | null {
  let last: number | null = null;
  for (const row of rows) {
    if (row.number <= layout.firstDataRow || !ITEM_CODE.test(cellText(row.values[layout.codeCol]))) continue;
    for (const { day, columns } of layout.days) {
      if (columns.some((m) => {
        const n = cellNumber(row.values[m.col]);
        return n.kind === "number" && n.value !== 0;
      }) && (last === null || day.day > last)) last = day.day;
    }
  }
  return last;
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6;
const fmt = (n: number) => Number(n.toFixed(4)).toLocaleString("id-ID");

/** Reads one outlet opname tab; throws when neither layout is recognised. */
export function parseOutletTab(sheetName: string, rows: SheetRow[], today: string): HkParseResult {
  const layout = fnbLayout(rows) ?? barLayout(rows);
  if (!layout) {
    throw new Error(`Tab "${sheetName}" tidak dikenali: butuh kolom "No Art", "Stok Awal", "Stok Akhir" (atau "Total IN", "Total TF", "Total Sales").`);
  }
  const month = outletMonth(layout.days.map((d) => d.day), lastFilledDay(rows, layout), today);
  const lastDay = daysInMonth(month);
  const warnings: string[] = [];
  const byCode = new Map<string, HkItem & { rows: number[] }>();
  const movements: HkMovement[] = [];

  for (const row of rows) {
    if (row.number <= layout.firstDataRow) continue;
    const v = row.values;
    const code = cellText(v[layout.codeCol]);
    if (!ITEM_CODE.test(code)) continue;
    const itemName = cellText(v[layout.nameCol]);
    const where = `Baris ${row.number} (${code} ${itemName})`;
    const num = (col: number | null, label: string): number | null => {
      if (col === null) return null;
      const c = cellNumber(v[col]);
      if (c.kind === "number") return c.value;
      if (c.kind === "invalid") warnings.push(`${where}: kolom ${label} berisi "${c.text}".`);
      return null;
    };
    const sum = (cols: number[], label: string) =>
      cols.reduce<number | null>((s, col) => {
        const n = num(col, label);
        return n === null ? s : (s ?? 0) + n;
      }, null);

    const stockAwal = num(layout.awalCol, "stok awal");
    const totalIn = sum(layout.totalIn, "total masuk");
    const totalOut = sum(layout.totalOut, "total keluar");
    const stockAkhir = num(layout.akhirCol, "stok akhir");
    const price = num(layout.priceCol, "harga");
    const expected = (stockAwal ?? 0) + (totalIn ?? 0) - (totalOut ?? 0);
    if (stockAkhir !== null && !close(expected, stockAkhir)) {
      warnings.push(`${where}: stok akhir ${fmt(stockAkhir)}, seharusnya stok awal + masuk − keluar = ${fmt(expected)}.`);
    }

    let dailyIn = 0;
    let dailyOut = 0;
    for (const { day, columns } of layout.days) {
      if (day.day > lastDay) continue;
      const date = dateInMonth(month, day.day);
      for (const m of columns) {
        const qty = num(m.col, `tgl ${day.day}`);
        if (!qty) continue;
        if (m.kind === "in") dailyIn += qty;
        else dailyOut += qty;
        movements.push({ itemCode: code, day: day.day, date, qtyIn: m.kind === "in" ? qty : null, qtyOut: m.kind === "out" ? qty : null, location: m.location });
      }
    }
    if (totalIn !== null && !close(totalIn, dailyIn)) warnings.push(`${where}: total masuk ${fmt(totalIn)}, jumlah harian ${fmt(dailyIn)}.`);
    if (totalOut !== null && !close(totalOut, dailyOut)) warnings.push(`${where}: total keluar ${fmt(totalOut)}, jumlah harian ${fmt(dailyOut)}.`);

    const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);
    const prev = byCode.get(code);
    if (prev) {
      prev.rows.push(row.number);
      prev.stockAwal = add(prev.stockAwal, stockAwal);
      prev.totalIn = add(prev.totalIn, totalIn);
      prev.totalOut = add(prev.totalOut, totalOut);
      prev.stockAkhir = add(prev.stockAkhir, stockAkhir);
      prev.averagePrice ??= price;
      continue;
    }
    byCode.set(code, {
      rows: [row.number],
      rowNo: row.number,
      itemCode: code,
      itemName,
      unit: layout.unitCol === null ? null : cellText(v[layout.unitCol]) || null,
      // Staff often type the unit ("Kg") here; content is informational, so text is dropped without a warning.
      content: layout.contentCol === null ? null : (() => { const c = cellNumber(v[layout.contentCol]); return c.kind === "number" ? c.value : null; })(),
      stockAwal,
      totalIn,
      totalOut,
      stockAkhir,
      averagePrice: price,
      lastPrice: null,
      stockValue: null,
    });
  }

  const items: HkItem[] = [...byCode.values()].map(({ rows: at, ...item }) => {
    if (at.length > 1) warnings.push(`Nomor barang ${item.itemCode} (${item.itemName}) tercatat ${at.length} kali (baris ${at.join(", ")}); angkanya dijumlahkan.`);
    // A negative count is a unit or entry mistake, not stock: it gets no Rupiah value until fixed.
    if (item.stockAkhir !== null && item.stockAkhir < 0) {
      warnings.push(`Baris ${item.rowNo} (${item.itemCode} ${item.itemName}): stok akhir minus ${fmt(item.stockAkhir)} ${item.unit ?? ""}; tidak dihitung ke nilai stok sampai dibetulkan.`.replace(/ ;/, ";"));
      return item;
    }
    return { ...item, stockValue: item.stockAkhir !== null && item.averagePrice !== null ? item.stockAkhir * item.averagePrice : null };
  });

  const priced = items.filter((i) => i.stockValue !== null);
  const result: HkMonth = {
    month,
    sheetName,
    items,
    movements,
    warnings,
    stats: { itemCount: items.length, pricedCount: priced.length, totalValue: priced.reduce((s, i) => s + (i.stockValue ?? 0), 0) },
  };
  return { priceSheet: null, months: [result], warnings: [] };
}
