export type DailyInputFilterCol =
  | "stock_awal"
  | "in"
  | "in_transfer"
  | "out"
  | "outgoing"
  | "stock_akhir";

export type ColumnFilterMode =
  | "all"
  | "gt_zero"
  | "non_zero"
  | "zero_only"
  | "lt_zero"
  | "values";

export interface ColumnFilterRule {
  mode: ColumnFilterMode;
  /** Nilai angka terpilih saat `mode === "values"` (checklist ala filter Excel). */
  selectedValues?: number[];
}

export type DailyInputColumnFilters = Partial<Record<DailyInputFilterCol, ColumnFilterRule>>;

export interface DailyInputSort {
  col: DailyInputFilterCol;
  dir: "asc" | "desc";
}

export type DailyInputRowMetrics = Record<DailyInputFilterCol, number>;

export interface ColumnValueOption {
  value: number;
  count: number;
}

const EPS = 1e-6;

/** Menormalisasi angka untuk perbandingan filter (menghapus -0 dan derau floating point kecil). */
export function normalizeFilterNumber(raw: number | null | undefined): number {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return 0;
  const rounded = Math.round(raw * 10_000) / 10_000;
  return Math.abs(rounded) < EPS ? 0 : rounded;
}

/** True bila aturan filter pada satu kolom aktif membatasi baris. */
export function isColumnFilterActive(rule: ColumnFilterRule | undefined): boolean {
  if (!rule) return false;
  return rule.mode !== "all";
}

/** Mengembalikan jumlah kolom yang sedang difilter aktif. */
export function countActiveColumnFilters(filters: DailyInputColumnFilters): number {
  let n = 0;
  for (const rule of Object.values(filters)) {
    if (isColumnFilterActive(rule)) n += 1;
  }
  return n;
}

/** Memeriksa apakah satu nilai numerik memenuhi aturan filter kolom ala Excel. */
export function matchesColumnFilterRule(rawValue: number, rule: ColumnFilterRule | undefined): boolean {
  if (!rule || rule.mode === "all") return true;
  const val = normalizeFilterNumber(rawValue);
  if (rule.mode === "gt_zero") return val > EPS;
  if (rule.mode === "non_zero") return Math.abs(val) > EPS;
  if (rule.mode === "zero_only") return Math.abs(val) <= EPS;
  if (rule.mode === "lt_zero") return val < -EPS;
  if (rule.mode === "values") {
    const allowed = rule.selectedValues ?? [];
    if (allowed.length === 0) return false;
    return allowed.some((v) => Math.abs(normalizeFilterNumber(v) - val) <= EPS);
  }
  return true;
}

/** Memeriksa apakah satu baris memenuhi seluruh filter kolom aktif (logika AND seperti Excel AutoFilter). */
export function matchesAllColumnFilters(
  metrics: DailyInputRowMetrics,
  filters: DailyInputColumnFilters,
): boolean {
  for (const [col, rule] of Object.entries(filters) as [DailyInputFilterCol, ColumnFilterRule | undefined][]) {
    if (!isColumnFilterActive(rule)) continue;
    if (!matchesColumnFilterRule(metrics[col], rule)) return false;
  }
  return true;
}

/**
 * Mengumpulkan nilai unik beserta jumlah kemunculannya untuk checklist filter kolom ala Excel.
 * Nilai diurutkan menaik sehingga `0` mudah ditemukan dan dapat dihilangkan centangnya dalam 1 klik.
 */
export function collectColumnValueOptions(
  metricsList: readonly DailyInputRowMetrics[],
  col: DailyInputFilterCol,
): ColumnValueOption[] {
  const counts = new Map<number, number>();
  for (const row of metricsList) {
    const val = normalizeFilterNumber(row[col]);
    counts.set(val, (counts.get(val) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([value, count]) => ({ value, count }));
}

/** Menyusun daftar nilai awal untuk checkbox saat membuka popover filter kolom (semua nilai kecuali 0 / sesuai mode). */
export function resolveCheckedValuesForRule(
  options: readonly ColumnValueOption[],
  rule: ColumnFilterRule | undefined,
): Set<number> {
  if (!rule || rule.mode === "all") {
    return new Set(options.map((o) => o.value));
  }
  if (rule.mode === "values") {
    const allowed = new Set((rule.selectedValues ?? []).map((v) => normalizeFilterNumber(v)));
    return new Set(options.filter((o) => allowed.has(o.value)).map((o) => o.value));
  }
  return new Set(options.filter((o) => matchesColumnFilterRule(o.value, rule)).map((o) => o.value));
}

/** True hanya bila setiap nilai unik yang ada pada kolom benar-benar tercentang. */
export function areAllOptionsChecked(
  options: readonly ColumnValueOption[],
  checked: ReadonlySet<number>,
): boolean {
  return options.length > 0 && options.every((o) => checked.has(o.value));
}

/** Menerapkan filter kolom ala Excel dan pengurutan opsional tanpa mengubah array sumber. */
export function applyDailyInputFiltersAndSort<T>(
  items: readonly T[],
  getMetrics: (item: T) => DailyInputRowMetrics,
  filters: DailyInputColumnFilters,
  sort: DailyInputSort | null,
): T[] {
  const filtered = items.filter((item) => matchesAllColumnFilters(getMetrics(item), filters));
  if (!sort) return filtered;
  const dir = sort.dir === "asc" ? 1 : -1;
  return [...filtered].sort((a, b) => {
    const va = normalizeFilterNumber(getMetrics(a)[sort.col]);
    const vb = normalizeFilterNumber(getMetrics(b)[sort.col]);
    if (va !== vb) return (va - vb) * dir;
    return 0;
  });
}

/** Ringkasan singkat aturan filter kolom untuk chip aktif di atas tabel. */
export function describeColumnFilter(
  colLabel: string,
  rule: ColumnFilterRule,
  formatVal: (n: number) => string = (n) => n.toLocaleString("id-ID", { maximumFractionDigits: 3 }),
): string {
  if (rule.mode === "gt_zero") return `${colLabel}: > 0`;
  if (rule.mode === "non_zero") return `${colLabel}: ≠ 0`;
  if (rule.mode === "zero_only") return `${colLabel}: = 0`;
  if (rule.mode === "lt_zero") return `${colLabel}: < 0`;
  if (rule.mode === "values") {
    const vals = rule.selectedValues ?? [];
    if (vals.length === 0) return `${colLabel}: kosong`;
    if (vals.length <= 2) return `${colLabel}: ${vals.map(formatVal).join(", ")}`;
    return `${colLabel}: ${vals.length} nilai`;
  }
  return colLabel;
}
