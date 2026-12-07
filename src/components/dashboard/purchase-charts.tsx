"use client";

import { useMemo, useState } from "react";
import type { FullWeeklyMeetingData } from "@/lib/actions/weekly-meeting";
import { groupPurchases, type PurchaseGroup } from "@/lib/dashboard/purchase-groups";
import { purchaseMonthlySeries, purchaseWeeklySeries, type PurchaseCharts } from "@/lib/dashboard/purchase-trend";
import { formatPct, formatRp, formatRpShort } from "@/lib/format-currency";
import { rangeText } from "@/lib/format-date";
import { cn } from "@/lib/utils";
import { SkeuoCard } from "@/components/skeuo/ui";
import { DataTable } from "@/components/ui/data-table";
import { PartHead } from "./revenue-charts";

// Palet Look A: tinta tanpa pembanding, hijau gelap saat belanja turun (hemat), merah saat naik, abu-abu belum lengkap.
const INK = "#3a4047";
const LIGHT = "#a9afb6";
const DOWN_SAVE = "#14532d";
const UP_SPEND = "#c62f1d";

// Palet warna sub-kelompok menyamai kategori laporan auditor (tanpa gradasi dekoratif).
const SUB_COLORS = ["#1F3864", "#2E75B6", "#1F4E79", "#3a4047", "#565d65", "#8EA9DB", "#9DC3E6", "#6f777f", "#C55A11", "#A6A6A6"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const monthShort = (m: string) => MONTHS[Number(m.slice(5, 7)) - 1] ?? m;
const monthYearSuffix = (m: string) => ` ${m.slice(2, 4)}`;
const monthName = (m: string) => `${monthShort(m)}${monthYearSuffix(m)}`;
const dayMonth = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1] ?? ""}`;
const formatQty = (n: number | null) => (n === null ? "-" : n.toLocaleString("id-ID", { maximumFractionDigits: 2 }));

/** Warna batang belanja terhadap periode sebelumnya: hijau gelap saat turun (hemat), merah saat naik. */
export function purchaseChangeColor(changePct: number | null, complete: boolean): string {
  if (!complete) return LIGHT;
  if (changePct === null || changePct === 0) return INK;
  return changePct < 0 ? DOWN_SAVE : UP_SPEND;
}

/** Teks ringkas selisih perubahan belanja terhadap bulan atau minggu sebelumnya. */
export function purchaseChangeText(changePct: number | null, what: string): string {
  if (changePct === null) return "";
  if (changePct === 0) return ` · sama dengan ${what} sebelumnya`;
  return ` · ${changePct > 0 ? "naik" : "turun"} ${formatPct(Math.abs(changePct))} dari ${what} sebelumnya`;
}

interface Bar {
  key: string;
  label: string;
  /** Awalan label (mis. "Jan") dan akhiran (mis. " 26") yang disembunyikan di layar sempit agar 11-12 bulan muat tanpa tumpang tindih. */
  labelPrefix?: string;
  labelSuffix?: string;
  value: number;
  color: string;
  detail: string;
  /** Bulan tempat batang berada; pada mode padat (> 16 batang) hanya batang pertama tiap bulan yang diberi label. */
  group?: string;
  groupPrefix?: string;
  groupSuffix?: string;
}

function computeDenseMarks(bars: Bar[]): { showDesktop: boolean; showMobile: boolean }[] {
  const out: { showDesktop: boolean; showMobile: boolean }[] = [];
  let groupIdx = -1;
  let lastShownGroupPos = -99;
  for (let i = 0; i < bars.length; i += 1) {
    const b = bars[i];
    const isStart = Boolean(b.group && b.group !== bars[i - 1]?.group);
    if (!isStart) {
      out.push({ showDesktop: false, showMobile: false });
      continue;
    }
    groupIdx += 1;
    const enoughGap = i - lastShownGroupPos >= 2;
    const nearEnd = bars.length - i <= 2 && bars.length > 20;
    const showDesktop = enoughGap && !nearEnd;
    if (showDesktop) lastShownGroupPos = i;
    out.push({
      showDesktop,
      showMobile: showDesktop && groupIdx % 3 === 0 && bars.length - i >= 5,
    });
  }
  return out;
}

function ColumnChart({ bars, label }: { bars: Bar[]; label: string }) {
  const [active, setActive] = useState<string | null>(null);
  const max = Math.max(0, ...bars.map((b) => b.value));
  const shown = bars.find((b) => b.key === active) ?? bars.at(-1);
  // Banyak batang (Semua minggu): sembunyikan angka di atas batang dan beri satu label per bulan agar tidak bertumpuk.
  const dense = bars.length > 16;

  if (bars.length === 0) {
    return <p className="py-6 text-center text-base text-navy-600">Belum ada data.</p>;
  }

  const denseMarks = dense ? computeDenseMarks(bars) : [];

  return (
    <figure aria-label={label}>
      <p className="min-h-7 text-base font-semibold text-navy-900" aria-live="polite">
        {shown?.detail ?? ""}
      </p>
      <div className={cn("mt-2 flex h-72 items-end justify-center border-b border-cream-300", dense ? "gap-0.5" : "gap-1 sm:gap-1.5")} role="list">
        {bars.map((b) => (
          <button
            key={b.key}
            type="button"
            role="listitem"
            aria-label={b.detail}
            onMouseEnter={() => setActive(b.key)}
            onFocus={() => setActive(b.key)}
            onClick={() => setActive(b.key)}
            className="flex h-full min-w-0 max-w-24 flex-1 flex-col items-center justify-end focus:outline-none"
          >
            {!dense && (
              <span className="mb-1 hidden whitespace-nowrap text-xs font-semibold tabular-nums text-navy-700 sm:block sm:text-sm">
                {formatRpShort(b.value)}
              </span>
            )}
            <span
              className={cn("w-full max-w-16 rounded-t-md", active === b.key && "ring-2 ring-navy-900 ring-offset-2")}
              style={{ height: `${max > 0 ? (Math.max(b.value, 0) / max) * 85 : 0}%`, minHeight: 3, background: b.color }}
            />
          </button>
        ))}
      </div>
      <div className={cn("mt-1.5 flex justify-center overflow-hidden", dense ? "gap-0.5" : "gap-1 sm:gap-1.5")}>
        {bars.map((b, i) => {
          if (dense) {
            const mark = denseMarks[i];
            return (
              <span
                key={b.key}
                className="min-w-0 max-w-24 flex-1 overflow-visible whitespace-nowrap text-left text-xs font-medium text-navy-700 sm:text-sm"
              >
                {mark.showDesktop ? (
                  <span className={cn(!mark.showMobile && "hidden sm:inline")}>
                    {b.groupPrefix ?? b.group}
                    {b.groupSuffix && <span className="hidden sm:inline">{b.groupSuffix}</span>}
                  </span>
                ) : (
                  ""
                )}
              </span>
            );
          }

          if (b.labelPrefix) {
            return (
              <span key={b.key} className="min-w-0 max-w-24 flex-1 truncate text-center text-xs font-medium text-navy-700 sm:text-sm">
                {b.labelPrefix}
                {b.labelSuffix && <span className="hidden sm:inline">{b.labelSuffix}</span>}
              </span>
            );
          }

          const showOnMobile = bars.length <= 7 || i === 0 || i === bars.length - 1 || (i % 3 === 0 && bars.length - 1 - i >= 2);
          return (
            <span
              key={b.key}
              className={cn(
                "flex min-w-0 max-w-24 flex-1 text-xs font-medium text-navy-700 sm:justify-center sm:text-sm",
                i === 0 ? "justify-start" : i === bars.length - 1 ? "justify-end" : "justify-center",
              )}
            >
              <span className={cn(!showOnMobile && "hidden sm:inline", "whitespace-nowrap sm:truncate")}>{b.label}</span>
            </span>
          );
        })}
      </div>
      {dense && <p className="mt-1 text-sm text-navy-600">Arahkan kursor ke batang untuk melihat tanggal dan angkanya.</p>}
    </figure>
  );
}

function Legend({ first }: { first: string }) {
  const items = [
    { color: INK, text: first },
    { color: DOWN_SAVE, text: "turun (hemat)" },
    { color: UP_SPEND, text: "naik dari sebelumnya" },
    { color: LIGHT, text: "belum lengkap" },
  ];
  return (
    <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-navy-700">
      {items.map((item) => (
        <span key={item.text} className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm" style={{ background: item.color }} />
          {item.text}
        </span>
      ))}
    </p>
  );
}

function DivisionPills({ names, selected, onPick }: { names: string[]; selected: string; onPick: (n: string) => void }) {
  return (
    <div className="skeuo-inset flex flex-wrap gap-1 p-1">
      {["Semua", ...names].map((n) => (
        <button
          key={n}
          type="button"
          onClick={() => onPick(n)}
          aria-pressed={n === selected}
          className={cn("rounded-full px-3 py-1.5 text-sm font-semibold", n === selected ? "skeuo-pill-dark" : "text-navy-500 hover:text-navy-800")}
        >
          {n}
        </button>
      ))}
    </div>
  );
}

/** Tren belanja per bulan dan per minggu (Senin-Minggu) untuk semua divisi atau satu divisi VHP. */
export function PurchaseTrend({ charts }: { charts: PurchaseCharts }) {
  const [picked, setPicked] = useState("Semua");
  const [allWeeks, setAllWeeks] = useState(false);
  const selected = picked === "Semua" || charts.divisions.includes(picked) ? picked : "Semua";
  const division = selected === "Semua" ? null : selected;

  const months = useMemo(() => purchaseMonthlySeries(charts, division), [charts, division]);
  const weeks = useMemo(() => purchaseWeeklySeries(charts, division), [charts, division]);
  const lastMonth = charts.lastDay?.slice(0, 7);

  const monthBars: Bar[] = months.map((m, i) => {
    const daysInMonth = new Date(Date.UTC(Number(m.month.slice(0, 4)), Number(m.month.slice(5, 7)), 0)).getUTCDate();
    const partial = m.month === lastMonth && charts.lastDay !== null && Number(charts.lastDay.slice(8, 10)) < daysInMonth;
    const prev = i > 0 ? months[i - 1].purchase : null;
    const changePct = prev ? ((m.purchase - prev) / Math.abs(prev)) * 100 : null;
    return {
      key: m.month,
      label: monthName(m.month),
      labelPrefix: monthShort(m.month),
      labelSuffix: monthYearSuffix(m.month),
      value: m.purchase,
      color: purchaseChangeColor(changePct, !partial),
      detail: `${monthName(m.month)}${partial ? ` (s.d. ${dayMonth(charts.lastDay!)}, belum lengkap)` : ""}: ${formatRp(m.purchase)}${partial ? "" : purchaseChangeText(changePct, "bulan")}`,
    };
  });

  const weekBars: Bar[] = (allWeeks ? weeks : weeks.slice(-13)).map((w) => {
    const last = charts.lastDay && charts.lastDay < w.end ? charts.lastDay : w.end;
    const daysIn = Math.round((Date.parse(last) - Date.parse(w.start)) / 86_400_000) + 1;
    const ym = w.start.slice(0, 7);
    return {
      key: w.start,
      label: dayMonth(w.start),
      group: monthName(ym),
      groupPrefix: monthShort(ym),
      groupSuffix: monthYearSuffix(ym),
      value: w.purchase,
      color: purchaseChangeColor(w.changePct, w.complete),
      detail: `${dayMonth(w.start)}–${dayMonth(w.end)}: ${formatRp(w.purchase)}${
        w.complete ? purchaseChangeText(w.changePct, "minggu") : ` · baru ${daysIn} dari 7 hari ada data (s.d. ${dayMonth(last)}), belum bisa dibandingkan`
      }`,
    };
  });

  return (
    <SkeuoCard>
      <h2 className="text-xl font-semibold text-navy-900">Tren purchase</h2>
      <p className="text-base text-navy-600">Pembelian seperti di laporan pembelian VHP. Arahkan kursor ke batang untuk melihat angkanya.</p>
      <div className="mt-3">
        <DivisionPills names={charts.divisions} selected={selected} onPick={setPicked} />
      </div>
      <div className="mt-5 space-y-8">
        <div>
          <h3 className="text-lg font-semibold text-navy-900">Per bulan</h3>
          <ColumnChart bars={monthBars} label="Purchase per bulan" />
          <Legend first="bulan pertama (tanpa pembanding)" />
        </div>
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-semibold text-navy-900">Per minggu (Senin–Minggu)</h3>
            {weeks.length > 13 && (
              <button type="button" onClick={() => setAllWeeks((v) => !v)} className="text-base font-semibold text-navy-700 underline underline-offset-2">
                {allWeeks ? "13 minggu terakhir" : "Semua minggu"}
              </button>
            )}
          </div>
          <ColumnChart bars={weekBars} label="Purchase per minggu" />
          <Legend first="minggu pertama (tanpa pembanding)" />
        </div>
      </div>
    </SkeuoCard>
  );
}

/* ---------- Kartu "Detail per divisi": menyamai Detail per outlet pada tab Revenue ---------- */

function PurchaseSubGroupBars({ group }: { group: PurchaseGroup }) {
  const rows = group.subs;
  const max = Math.max(0, ...rows.map((r) => Math.abs(r.total)));
  if (rows.length === 0) return <p className="py-4 text-center text-base text-navy-600">Belum ada data.</p>;
  return (
    <ul className="mt-3 space-y-3">
      {rows.map((r, idx) => (
        <li key={r.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[13rem_1fr_14rem]">
          <span className="min-w-0 truncate text-base font-semibold text-navy-900 sm:whitespace-normal">{r.name}</span>
          <div className="order-3 col-span-2 h-5 w-full sm:order-2 sm:col-span-1 sm:h-6">
            <span
              className="block h-full rounded-md"
              style={{
                width: `${max > 0 ? (Math.max(r.total, 0) / max) * 100 : 0}%`,
                minWidth: 3,
                background: SUB_COLORS[idx % SUB_COLORS.length],
              }}
            />
          </div>
          <span className="order-2 whitespace-nowrap text-right text-sm font-semibold tabular-nums text-navy-900 sm:order-3 sm:text-base">
            {formatRp(r.total)}
            {r.total > 0 && group.total > 0 && <span className="text-navy-500"> · {formatPct((r.total / group.total) * 100)}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

type DivisionPart = "ringkasan" | "barang" | "supplier";

const DIVISION_PARTS: [DivisionPart, string][] = [
  ["ringkasan", "Ringkasan"],
  ["barang", "Barang dibeli"],
  ["supplier", "Supplier"],
];

/** Rincian belanja per divisi VHP: Ringkasan + grafik batang sub-kelompok, Barang dibeli, dan Supplier. */
export function PurchaseDivisionDetail({
  data,
  purchaseCharts,
}: {
  data: FullWeeklyMeetingData;
  purchaseCharts: PurchaseCharts | null;
}) {
  const groups = useMemo<PurchaseGroup[]>(() => {
    if (data.purchaseGroups !== undefined) return data.purchaseGroups;
    return data.purchaseItems.length > 0 ? groupPurchases(data.purchaseItems) : [];
  }, [data.purchaseGroups, data.purchaseItems]);

  const names = useMemo(() => groups.map((g) => g.main), [groups]);
  const [picked, setPicked] = useState("");
  const [part, setPart] = useState<DivisionPart>("ringkasan");
  const division = names.includes(picked) ? picked : (names[0] ?? "");
  const group = groups.find((g) => g.main === division) ?? null;

  const { period_start: from, period_end: to } = data.meeting;
  const range = rangeText(from, to);

  const totalPurchase = useMemo(() => {
    const summed = groups.reduce((s, g) => s + g.total, 0);
    return summed > 0 ? summed : data.meeting.total_purchase;
  }, [groups, data.meeting.total_purchase]);

  const itemRows = useMemo(
    () =>
      group
        ? group.subs.flatMap((sub) =>
            sub.items.map((it) => ({
              ...it,
              sub: sub.name,
            })),
          )
        : [],
    [group],
  );

  const supplierRows = useMemo(
    () => (division ? (purchaseCharts?.suppliersByDivision[division] ?? []) : []),
    [purchaseCharts, division],
  );

  const hasPurchaseGap = (data.range?.purchaseNotes?.length ?? 0) > 0;
  if (groups.length === 0 || !group) {
    return (
      <SkeuoCard>
        <h2 className="text-xl font-semibold text-navy-900">Detail per divisi</h2>
        <p className="text-base text-navy-600">Pilih divisi belanja, lalu pilih bagian yang ingin dilihat.</p>
        <p className="mt-4 py-4 text-center text-base text-navy-600">
          {hasPurchaseGap
            ? "Belum ada baris RCV To GL pada periode ini (bukan berarti tidak ada pembelian; diposting bulanan oleh Accounting di VHP)."
            : "Belum ada data pembelian pada periode ini."}
        </p>
      </SkeuoCard>
    );
  }

  const share = totalPurchase > 0 ? (group.total / totalPurchase) * 100 : null;
  const hasRevenue = data.range?.revenueSource !== "none" && data.meeting.total_revenue > 0;
  const ratioToRevenue = hasRevenue ? (group.total / data.meeting.total_revenue) * 100 : null;
  const supplierTotal = group.total > 0 ? group.total : supplierRows.reduce((s, sp) => s + sp.purchase_amount, 0);

  return (
    <SkeuoCard>
      <div>
        <h2 className="text-xl font-semibold text-navy-900">Detail per divisi</h2>
        <p className="text-base text-navy-600">Pilih divisi belanja, lalu pilih bagian yang ingin dilihat.</p>
      </div>
      <div className="skeuo-inset mt-3 flex flex-wrap gap-1 p-1">
        {names.map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => setPicked(n)}
            aria-pressed={n === division}
            className={cn("rounded-full px-4 py-2 text-base font-semibold", n === division ? "skeuo-pill-dark" : "text-navy-500 hover:text-navy-800")}
          >
            {n}
          </button>
        ))}
      </div>
      <div role="tablist" aria-label={`Bagian ${division}`} className="mt-4 flex flex-wrap gap-2 border-b border-cream-200 pb-3">
        {DIVISION_PARTS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={part === id}
            onClick={() => setPart(id)}
            className={cn("rounded-full px-4 py-2 text-base font-semibold", part === id ? "skeuo-pill-dark" : "skeuo-pill-light text-navy-700")}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="mt-4">
        {part === "ringkasan" && (
          <div className="space-y-8">
            <div>
              <PartHead title={`Purchase ${division}`} range={range} />
              <div className={cn("mt-3 grid grid-cols-2 gap-2", ratioToRevenue !== null ? "sm:max-w-2xl sm:grid-cols-3" : "sm:max-w-xl")}>
                <div className={cn("skeuo-inset min-w-0 rounded-xl px-3 py-2", ratioToRevenue !== null && "col-span-2 sm:col-span-1")}>
                  <p className="text-lg font-bold tabular-nums text-navy-900 sm:text-xl">{formatRp(group.total)}</p>
                  <p className="text-sm text-navy-600">Nilai pembelian</p>
                </div>
                <div className="skeuo-inset min-w-0 rounded-xl px-3 py-2">
                  <p className="text-lg font-bold tabular-nums text-navy-900 sm:text-xl">{share !== null ? formatPct(share) : "-"}</p>
                  <p className="text-sm text-navy-600">Bagian dari total belanja</p>
                </div>
                {ratioToRevenue !== null && (
                  <div className="skeuo-inset min-w-0 rounded-xl px-3 py-2">
                    <p className="text-lg font-bold tabular-nums text-navy-900 sm:text-xl">{formatPct(ratioToRevenue)}</p>
                    <p className="text-sm text-navy-600">Rasio terhadap revenue</p>
                  </div>
                )}
              </div>
            </div>
            <div>
              <PartHead title="Purchase per kelompok" range={range} note="Rincian sub-kelompok barang VHP di dalam divisi terpilih." />
              <PurchaseSubGroupBars group={group} />
            </div>
          </div>
        )}

        {part === "barang" && (
          <div>
            <PartHead
              title={`Barang dibeli (${division})`}
              range={range}
              note={
                itemRows.some((it) => it.qty_is_doc_count)
                  ? "Data pembelian dari VHP Cloud (RCV To GL) tidak memuat kuantitas fisik per satuan; nilai rupiah, divisi, dan supplier akurat."
                  : undefined
              }
            />
            <DataTable
              key={`items-${division}`}
              className="mt-3"
              rows={itemRows}
              rowKey={(it) => `${it.ingredient_code}|${it.description}|${it.sub}`}
              rank
              empty="Tidak ada pembelian pada periode ini."
              initialSort={{ key: "value", dir: "desc" }}
              columns={[
                { key: "name", header: "Barang", sort: (it) => it.description, render: (it) => <span className="font-semibold text-navy-900">{it.description}</span> },
                { key: "sub", header: "Kelompok", sort: (it) => it.sub, render: (it) => <span className="text-navy-600">{it.sub}</span> },
                {
                  key: "qty",
                  header: "Jumlah",
                  align: "right",
                  sort: (it) => (it.qty_is_doc_count ? null : it.total_qty),
                  render: (it) => (it.qty_is_doc_count ? "-" : `${formatQty(it.total_qty)} ${it.unit}`.trim()),
                },
                { key: "value", header: "Nilai", align: "right", sort: (it) => it.total_amount, render: (it) => <span className="font-semibold text-red-900">{formatRp(it.total_amount)}</span> },
                {
                  key: "share",
                  header: "% dari divisi",
                  align: "right",
                  sort: (it) => it.total_amount,
                  render: (it) => (group.total > 0 ? formatPct((it.total_amount / group.total) * 100) : "-"),
                },
              ]}
            />
          </div>
        )}

        {part === "supplier" && (
          <div>
            <PartHead title={`Supplier (${division})`} range={range} />
            <DataTable
              key={`sup-${division}`}
              className="mt-3"
              rows={supplierRows}
              rowKey={(sp) => sp.supplier_name}
              rank
              empty="Belum ada data supplier untuk divisi ini pada periode ini."
              initialSort={{ key: "value", dir: "desc" }}
              columns={[
                { key: "name", header: "Supplier", sort: (sp) => sp.supplier_name, render: (sp) => <span className="font-semibold text-navy-900">{sp.supplier_name}</span> },
                { key: "lines", header: "Penerimaan", align: "right", sort: (sp) => sp.line_count, render: (sp) => sp.line_count.toLocaleString("id-ID") },
                { key: "value", header: "Nilai", align: "right", sort: (sp) => sp.purchase_amount, render: (sp) => <span className="font-semibold text-red-900">{formatRp(sp.purchase_amount)}</span> },
                {
                  key: "share",
                  header: "% dari divisi",
                  align: "right",
                  sort: (sp) => sp.purchase_amount,
                  render: (sp) => (supplierTotal > 0 ? formatPct((sp.purchase_amount / supplierTotal) * 100) : "-"),
                },
              ]}
            />
          </div>
        )}
      </div>
    </SkeuoCard>
  );
}
