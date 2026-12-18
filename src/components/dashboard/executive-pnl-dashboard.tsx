"use client";

import { useContext, useMemo, useState } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  Building2,
  ChevronRight,
  Coins,
  Layers,
  Receipt,
  Scale,
  TrendingUp,
  UtensilsCrossed,
  Waves,
} from "lucide-react";
import type {
  ExecutiveDivisionId,
  ExecutiveDivisionSummary,
  ExecutiveOutletLine,
  ExecutivePnlMonthlyPoint,
  ExecutivePnlPayload,
} from "@/lib/dashboard/executive-pnl";
import { EXECUTIVE_OUTLET_SPECS } from "@/lib/dashboard/executive-pnl";
import { formatPct, formatRp, formatRpShort } from "@/lib/format-currency";
import { formatDateID } from "@/lib/format-date";
import { cn } from "@/lib/utils";
import { DataTable } from "@/components/ui/data-table";
import { IconTile, PageHeader, SkeuoCard, StatusPill } from "@/components/skeuo/ui";

const INK = "#3a4047";
const LIGHT = "#a9afb6";
const UP = "#14532d";
const DOWN = "#c62f1d";
const ROOM_COLOR = "#1e3a5f";
const FNB_COLOR = "#14532d";
const OTHERS_COLOR = "#9a5b13";
const OTHER_INCOME_COLOR = "#0f766e";
const OVERHEAD_COLOR = "#5b6472";
const UNALLOCATED_COGS_COLOR = "#7c2d12";

const dayAxisLabel = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const formatRangeID = (from: string, to: string) =>
  from === to ? formatDateID(from) : `${formatDateID(from)} s.d. ${formatDateID(to)}`;

function monthPeriodRange(monthIso: string, dataThrough?: string | null): { startDate: string; endDate: string } | null {
  if (!/^\d{4}-\d{2}$/.test(monthIso)) return null;
  const year = Number(monthIso.slice(0, 4));
  const mon = Number(monthIso.slice(5, 7));
  if (!Number.isInteger(year) || !Number.isInteger(mon) || mon < 1 || mon > 12) return null;
  const lastDom = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const startDate = `${monthIso}-01`;
  const monthEnd = `${monthIso}-${String(lastDom).padStart(2, "0")}`;
  const endDate =
    dataThrough && /^\d{4}-\d{2}-\d{2}$/.test(dataThrough) && dataThrough >= startDate && dataThrough <= monthEnd
      ? dataThrough
      : monthEnd;
  return { startDate, endDate };
}

const EXEC_TABS = [
  { id: "overview", label: "Ringkasan" },
  { id: "revenue", label: "Revenue" },
  { id: "profit", label: "Profit" },
  { id: "cost", label: "Cost" },
] as const;

type ExecTabId = (typeof EXEC_TABS)[number]["id"];
type RevenueDivisionScope = "all" | ExecutiveDivisionId | "other_income";
type ProfitScopeId = "net_profit" | "dept_profit" | ExecutiveDivisionId;
type CostScopeId = "all" | ExecutiveDivisionId | "undistributed" | "unallocated_cogs" | "non_operating";
type PnlJumpTarget =
  | "all"
  | ExecutiveDivisionId
  | "other_income"
  | "undistributed"
  | "unallocated_cogs"
  | "non_operating"
  | "net_profit"
  | "dept_profit";

const EXEC_TITLES: Record<ExecTabId, string> = {
  overview: "Dashboard",
  revenue: "Revenue",
  profit: "Profit",
  cost: "Cost",
};

export interface ExecutivePnlDashboardProps {
  pnl: ExecutivePnlPayload;
  subtitle: React.ReactNode;
  headerActions: React.ReactNode;
  filter: React.ReactNode;
  notices?: React.ReactNode;
  onSelectPeriod?: (startDate: string, endDate: string) => void;
  initialTab?: ExecTabId;
}

function pctChange(now: number, before: number | undefined | null): number | null {
  if (before === undefined || before === null || Math.abs(before) < 0.01) return null;
  return ((now - before) / Math.abs(before)) * 100;
}

function DeltaBadge({ pct, invertColor = false, solid = false }: { pct: number | null; invertColor?: boolean; solid?: boolean }) {
  if (pct === null || !Number.isFinite(pct)) {
    return solid ? (
      <span className="whitespace-nowrap rounded-full bg-cream-200 px-3 py-0.5 text-sm font-semibold text-navy-600">
        tanpa pembanding
      </span>
    ) : (
      <span className="text-sm text-navy-500">—</span>
    );
  }
  const dir = Math.abs(pct) < 0.05 ? "sama" : pct > 0 ? "naik" : "turun";
  const good = invertColor ? dir === "turun" : dir === "naik";
  const bad = invertColor ? dir === "naik" : dir === "turun";
  const tone =
    dir === "sama"
      ? "bg-cream-200 text-navy-700"
      : good
        ? solid
          ? "bg-naik text-white"
          : "bg-emerald-50 text-naik"
        : bad
          ? solid
            ? "bg-turun text-white"
            : "bg-red-50 text-turun"
          : "bg-cream-200 text-navy-700";

  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-3 py-0.5 text-sm font-semibold tabular-nums", tone)}>
      {dir === "naik" ? "▲" : dir === "turun" ? "▼" : ""}
      {dir === "sama" ? "sama" : `${dir} ${formatPct(Math.abs(pct))}`}
    </span>
  );
}

function SourceTagPill({ tag }: { tag: "Final GL" | "Jurnal GL" | "Stock-Out Live" | "Belanja F&B Live" }) {
  const cls =
    tag === "Final GL"
      ? "bg-emerald-50 text-naik"
      : tag === "Jurnal GL"
        ? "bg-cream-200 text-navy-800"
        : tag === "Stock-Out Live"
          ? "bg-amber-50 text-amber-800"
          : "bg-sky-50 text-sky-900";
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap", cls)}>{tag}</span>;
}

type PnlBasisMode = "live" | "gl";

function DataStatusBanner({
  pnl,
  basis,
  onBasisChange,
}: {
  pnl: ExecutivePnlPayload;
  basis: PnlBasisMode;
  onBasisChange: (next: PnlBasisMode) => void;
}) {
  const showBasisToggle = pnl.glView !== null && pnl.hasProvisionalAdjustments;
  const isGlView = basis === "gl" && showBasisToggle;
  const isPureGlMixed = pnl.period.mode === "mixed" && !pnl.hasProvisionalAdjustments;
  const isGlAuthoritative =
    pnl.period.mode === "closed_gl" || pnl.period.mode === "gl_with_inv" || isPureGlMixed || isGlView;
  const tone = isGlAuthoritative ? "green" : "blue";
  const badgeText =
    pnl.period.mode === "closed_gl"
      ? "Final GL VHP"
      : pnl.period.mode === "gl_with_inv" || isPureGlMixed
        ? "Jurnal GL VHP"
        : isGlView
          ? "Buku Besar VHP (GL)"
          : "Live harian";
  return (
    <div className="skeuo-inset flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={tone}>
          <span className="text-xs">{badgeText}</span>
        </StatusPill>
        <span className="font-medium text-navy-800">
          {isGlView && pnl.period.mode !== "gl_with_inv" && pnl.period.mode !== "closed_gl" && !isPureGlMixed
            ? "Menampilkan angka murni Buku Besar VHP (GL fs=7..10) tanpa provisi pra-jurnal"
            : pnl.period.statusLabel}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {showBasisToggle && (
          <div className="flex items-center gap-1 rounded-full border border-cream-300 bg-white/80 p-0.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => onBasisChange("live")}
              aria-pressed={basis === "live"}
              className={cn(
                "rounded-full px-2.5 py-1 transition-colors",
                basis === "live" ? "skeuo-pill-dark" : "text-navy-700 hover:text-navy-900",
              )}
            >
              Operasional Live
            </button>
            <button
              type="button"
              onClick={() => onBasisChange("gl")}
              aria-pressed={basis === "gl"}
              className={cn(
                "rounded-full px-2.5 py-1 transition-colors",
                basis === "gl" ? "skeuo-pill-dark" : "text-navy-700 hover:text-navy-900",
              )}
            >
              Buku Besar VHP (GL)
            </button>
          </div>
        )}
        <span className="text-xs tabular-nums text-navy-600">
          {pnl.period.accountingCloseDate
            ? `Tutup buku GL terakhir: ${formatDateID(pnl.period.accountingCloseDate)}`
            : "Pembaruan otomatis harian VHP Cloud"}
        </span>
      </div>
    </div>
  );
}

export function ExecutivePnlDashboard(props: ExecutivePnlDashboardProps) {
  const appRouter = useContext(AppRouterContext);
  const [tab, setTab] = useState<ExecTabId>(props.initialTab ?? "overview");
  const [basis, setBasis] = useState<PnlBasisMode>("live");
  const [selectedDivision, setSelectedDivision] = useState<RevenueDivisionScope>("all");
  const [selectedOutlet, setSelectedOutlet] = useState<string>("all");
  const [profitScope, setProfitScope] = useState<ProfitScopeId>("net_profit");
  const [costScope, setCostScope] = useState<CostScopeId>("all");

  const activePnl: ExecutivePnlPayload = useMemo(() => {
    if (basis === "gl" && props.pnl.glView && props.pnl.hasProvisionalAdjustments) {
      return {
        ...props.pnl,
        totals: props.pnl.glView.totals,
        previous: props.pnl.glView.previous,
        divisions: props.pnl.glView.divisions,
        undistributed: props.pnl.glView.undistributed,
        monthlySeries: props.pnl.glView.monthlySeries,
        dailySeries: props.pnl.glView.dailySeries,
        costBreakdownRows: props.pnl.glView.costBreakdownRows,
      };
    }
    return props.pnl;
  }, [basis, props.pnl]);

  const selectPeriod = (startDate: string, endDate: string) => {
    if (props.onSelectPeriod) {
      props.onSelectPeriod(startDate, endDate);
      return;
    }
    const href = `/?${new URLSearchParams({ mode: "range", startDate, endDate })}`;
    if (appRouter && typeof appRouter.push === "function") {
      appRouter.push(href, { scroll: false });
    }
  };

  const jumpToTab = (nextTab: ExecTabId, target: PnlJumpTarget = "all", outlet = "all") => {
    if (nextTab === "revenue") {
      setSelectedDivision(
        target === "room" || target === "fnb" || target === "others" || target === "other_income" ? target : "all",
      );
      setSelectedOutlet(outlet);
    } else if (nextTab === "profit") {
      setProfitScope(
        target === "room" ||
          target === "fnb" ||
          target === "others" ||
          target === "net_profit" ||
          target === "dept_profit"
          ? target
          : "net_profit",
      );
    } else if (nextTab === "cost") {
      setCostScope(
        target === "room" ||
          target === "fnb" ||
          target === "others" ||
          target === "undistributed" ||
          target === "unallocated_cogs" ||
          target === "non_operating"
          ? target
          : "all",
      );
    }
    setTab(nextTab);
    if (typeof window !== "undefined") window.scrollTo({ top: 0 });
  };

  const tabButton = (t: (typeof EXEC_TABS)[number], className: string, on: string, off: string) => (
    <button
      key={t.id}
      type="button"
      onClick={() => setTab(t.id)}
      aria-pressed={tab === t.id}
      className={cn(className, tab === t.id ? on : off)}
    >
      {t.label}
    </button>
  );

  return (
    <div className="gap-6 lg:grid lg:grid-cols-[11.5rem_minmax(0,1fr)]">
      <aside className="hidden print:hidden lg:block">
        <div className="sticky top-6">
          <nav aria-label="Bagian dashboard P&L" className="flex flex-col gap-1">
            {EXEC_TABS.map((t) =>
              tabButton(t, "min-h-11 rounded-2xl px-4 text-left text-base font-semibold", "skeuo-pill-light", "text-navy-700 hover:bg-white/50"),
            )}
          </nav>
          <div id="needs-slot" className="mt-6" />
        </div>
      </aside>

      <div className="min-w-0 space-y-4">
        <PageHeader title={EXEC_TITLES[tab]} subtitle={props.subtitle} actions={props.headerActions} />
        {props.filter}
        <DataStatusBanner pnl={props.pnl} basis={basis} onBasisChange={setBasis} />
        {props.notices}

        {tab === "overview" && <PnlOverviewTab pnl={activePnl} basis={basis} onJump={jumpToTab} />}
        {tab === "revenue" && (
          <PnlRevenueTab
            pnl={activePnl}
            selectedDivision={selectedDivision}
            selectedOutlet={selectedOutlet}
            onDivisionChange={(d) => {
              setSelectedDivision(d);
              setSelectedOutlet("all");
            }}
            onOutletChange={setSelectedOutlet}
            onSelectPeriod={selectPeriod}
          />
        )}
        {tab === "profit" && (
          <PnlProfitTab
            pnl={activePnl}
            scope={profitScope}
            onScopeChange={setProfitScope}
            onJump={jumpToTab}
            onSelectPeriod={selectPeriod}
          />
        )}
        {tab === "cost" && (
          <PnlCostTab
            pnl={activePnl}
            costScope={costScope}
            onCostScopeChange={setCostScope}
            onSelectPeriod={selectPeriod}
          />
        )}
      </div>

      <nav
        aria-label="Bagian dashboard P&L"
        className="skeuo-pill-dark fixed bottom-4 left-1/2 z-40 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-0.5 overflow-x-auto rounded-full p-1.5 print:hidden sm:gap-1 lg:hidden"
      >
        {EXEC_TABS.map((t) =>
          tabButton(t, "min-h-11 shrink-0 rounded-full px-3 text-[13px] font-semibold sm:px-4 sm:text-sm", "skeuo-pill-light", "text-navy-100 hover:bg-white/10"),
        )}
      </nav>
    </div>
  );
}

/* =========================== SHARED CHART PRIMITIVES =========================== */

interface SingleBar {
  key: string;
  label: string;
  value: number;
  color: string;
  detail: string;
  range?: { startDate: string; endDate: string };
}

export function formatRevenueOutletSubtitle(
  pnl: ExecutivePnlPayload,
  selectedDivision: RevenueDivisionScope,
  outletCount: number,
): string {
  if (selectedDivision === "all") {
    return `Subtotal ${outletCount} outlet (${formatRp(pnl.totals.departmentalRevenue)}) + Other Income 46090099 (${formatRp(pnl.totals.otherIncome)}) = Total Operating Revenue (${formatRp(pnl.totals.operatingRevenue)}), cocok 100% dengan grafik bulanan.`;
  }
  if (selectedDivision === "other_income") {
    return `Pendapatan non-departemen (Akun 46090099 & pendapatan lain) sebesar ${formatRp(pnl.totals.otherIncome)}${pnl.totals.otherIncomeSharePct !== null ? ` (${formatPct(pnl.totals.otherIncomeSharePct)} dari Total Operating Revenue)` : ""}.`;
  }
  const div = pnl.divisions.find((d) => d.id === selectedDivision);
  if (!div) {
    return `Menampilkan ${outletCount} outlet pada periode terpilih.`;
  }
  return `Menampilkan ${outletCount} outlet divisi ${div.name} dengan subtotal ${formatRp(div.revenue)} (${formatPct(div.revenueSharePct)} dari Revenue Departemen · ${formatPct(div.operatingRevenueSharePct)} dari Total Operating Revenue).`;
}

/** Grafik batang vertikal (non-negatif) konsisten dengan gaya Skeuomorphic RevenueTrend/PurchaseTrend. */
function SkeuoBarChart({
  bars,
  label,
  legend,
  onBarClick,
}: {
  bars: SingleBar[];
  label: string;
  legend?: { color: string; text: string }[];
  onBarClick?: (bar: SingleBar) => void;
}) {
  const [active, setActive] = useState<string | null>(null);
  const max = Math.max(0, ...bars.map((b) => Math.max(0, b.value)));
  const shown = bars.find((b) => b.key === active) ?? bars.at(-1);
  const dense = bars.length > 15;
  const scrollable = bars.length > 6;

  return (
    <figure aria-label={label}>
      <p className="min-h-7 text-base font-semibold text-navy-900" aria-live="polite">
        {shown?.detail ?? "Belum ada data."}
      </p>
      <div className="overflow-x-auto pb-1">
        <div className={cn(scrollable ? "min-w-[540px]" : "min-w-0")}>
          <div className={cn("mt-2 flex h-64 items-end justify-center border-b border-cream-300", dense ? "gap-0.5" : "gap-1.5")} role="list">
            {bars.map((b) => {
              const clickable = Boolean(onBarClick && b.range);
              return (
                <div key={b.key} role="listitem" className="flex h-full min-w-0 max-w-20 flex-1">
                  <button
                    type="button"
                    aria-label={clickable ? `${b.detail}. Klik untuk buka periode ini.` : b.detail}
                    title={clickable ? `${b.detail} · Klik untuk buka periode ini` : b.detail}
                    onMouseEnter={() => setActive(b.key)}
                    onFocus={() => setActive(b.key)}
                    onClick={clickable ? () => onBarClick?.(b) : undefined}
                    className={cn(
                      "flex h-full w-full flex-col items-center justify-end focus:outline-none",
                      clickable && "cursor-pointer",
                    )}
                  >
                    {!dense && (
                      <span className="mb-1 whitespace-nowrap text-xs font-semibold tabular-nums text-navy-700">
                        {formatRpShort(b.value)}
                      </span>
                    )}
                    <span
                      className={cn(
                        "w-full max-w-14 rounded-t-md transition-all",
                        clickable && "hover:brightness-110",
                        active === b.key && "ring-2 ring-navy-900 ring-offset-2",
                      )}
                      style={{ height: `${max > 0 ? (Math.max(0, b.value) / max) * 84 : 0}%`, minHeight: b.value > 0 ? 3 : 0, background: b.color }}
                    />
                  </button>
                </div>
              );
            })}
          </div>
          <div className={cn("mt-1.5 flex justify-center", dense ? "gap-0.5" : "gap-1.5")}>
            {bars.map((b) => (
              <span key={b.key} className="min-w-0 max-w-20 flex-1 truncate text-center text-xs font-medium text-navy-700 sm:text-sm">
                {b.label}
              </span>
            ))}
          </div>
        </div>
      </div>
      {legend && (
        <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-navy-700">
          {legend.map((i) => (
            <span key={i.text} className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm" style={{ background: i.color }} />
              {i.text}
            </span>
          ))}
        </p>
      )}
    </figure>
  );
}

/** Grafik batang bi-directional (positif di atas nol = hijau, negatif di bawah nol = merah) untuk tren Profit & Laba Bersih. */
function SignedBarChart({
  bars,
  label,
  onBarClick,
}: {
  bars: SingleBar[];
  label: string;
  onBarClick?: (bar: SingleBar) => void;
}) {
  const [active, setActive] = useState<string | null>(null);
  const maxAbs = Math.max(1, ...bars.map((b) => Math.abs(b.value)));
  const shown = bars.find((b) => b.key === active) ?? bars.at(-1);
  const scrollable = bars.length > 6;

  return (
    <figure aria-label={label}>
      <p className="min-h-7 text-base font-semibold text-navy-900" aria-live="polite">
        {shown?.detail ?? "Belum ada data."}
      </p>
      <div className="overflow-x-auto pb-1">
        <div className={cn(scrollable ? "min-w-[540px]" : "min-w-0")}>
          <div className="relative mt-3 flex h-64 items-stretch justify-center gap-1.5" role="list">
            {/* Garis nol di tengah */}
            <div aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 border-t-2 border-navy-300" />
            {bars.map((b) => {
              const pos = b.value >= 0;
              const hPct = (Math.abs(b.value) / maxAbs) * 80;
              const isActive = active === b.key;
              const clickable = Boolean(onBarClick && b.range);
              return (
                <div key={b.key} role="listitem" className="flex h-full min-w-0 max-w-20 flex-1">
                  <button
                    type="button"
                    aria-label={clickable ? `${b.detail}. Klik untuk buka periode ini.` : b.detail}
                    title={clickable ? `${b.detail} · Klik untuk buka periode ini` : b.detail}
                    onMouseEnter={() => setActive(b.key)}
                    onFocus={() => setActive(b.key)}
                    onClick={clickable ? () => onBarClick?.(b) : undefined}
                    className={cn(
                      "flex h-full w-full flex-col focus:outline-none",
                      clickable && "cursor-pointer",
                    )}
                  >
                    <span className="flex h-1/2 w-full flex-col items-center justify-end pb-0.5">
                      {pos && (
                        <>
                          <span className="mb-1 whitespace-nowrap text-[11px] font-semibold tabular-nums text-naik sm:text-xs">
                            {formatRpShort(b.value)}
                          </span>
                          <span
                            className={cn("w-full max-w-12 rounded-t-md", isActive && "ring-2 ring-navy-900 ring-offset-1")}
                            style={{ height: `${hPct}%`, minHeight: b.value > 0 ? 3 : 0, background: b.color }}
                          />
                        </>
                      )}
                    </span>
                    <span className="flex h-1/2 w-full flex-col items-center justify-start pt-0.5">
                      {!pos && (
                        <>
                          <span
                            className={cn("w-full max-w-12 rounded-b-md", isActive && "ring-2 ring-navy-900 ring-offset-1")}
                            style={{ height: `${hPct}%`, minHeight: 3, background: b.color }}
                          />
                          <span className="mt-1 whitespace-nowrap text-[11px] font-semibold tabular-nums text-turun sm:text-xs">
                            {formatRpShort(b.value)}
                          </span>
                        </>
                      )}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
          <div className="mt-1.5 flex justify-center gap-1.5">
            {bars.map((b) => (
              <span key={b.key} className="min-w-0 max-w-20 flex-1 truncate text-center text-xs font-medium text-navy-700 sm:text-sm">
                {b.label}
              </span>
            ))}
          </div>
        </div>
      </div>
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-navy-700">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm" style={{ background: UP }} />
          profit (surplus)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm" style={{ background: DOWN }} />
          rugi (defisit)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm" style={{ background: LIGHT }} />
          belum tutup buku GL
        </span>
      </p>
    </figure>
  );
}

const round2 = (n: number) => Math.round(n * 100) / 100;

interface PieSliceItem {
  key: string;
  name: string;
  color: string;
  value: number;
  sharePct: number;
  revenue: number;
  cost: number;
  profit: number;
  marginPct: number | null;
  jumpTab: ExecTabId;
  jumpTarget: PnlJumpTarget;
  divisionId?: ExecutiveDivisionId;
}

/** Pie chart skeuomorfik P&L interaktif dengan switch Porsi Laba / Rugi, Revenue, dan Cost serta klik navigasi ke tab rincian. */
export function PnlDivisionPieChart({
  divisions,
  otherIncome = 0,
  undistributedCost = 0,
  unallocatedCogs = 0,
  nonOperatingCost = 0,
  netProfit,
  onJump,
  defaultMode = "profit",
}: {
  divisions: ExecutiveDivisionSummary[];
  otherIncome?: number;
  undistributedCost?: number;
  unallocatedCogs?: number;
  nonOperatingCost?: number;
  netProfit?: number;
  onJump?: (tab: ExecTabId, target?: PnlJumpTarget) => void;
  defaultMode?: "profit" | "revenue" | "cost";
}) {
  const [mode, setMode] = useState<"profit" | "revenue" | "cost">(defaultMode);
  const [activeKey, setActiveKey] = useState<string>("fnb");

  const { slices, isAllLoss } = useMemo(() => {
    const colorOf = (id: ExecutiveDivisionId) =>
      id === "room" ? ROOM_COLOR : id === "fnb" ? FNB_COLOR : OTHERS_COLOR;

    if (mode === "profit") {
      const hasOtherIncome = Math.abs(otherIncome) >= 1;
      const posSum =
        divisions.reduce((s, d) => s + Math.max(0, d.profit), 0) +
        (otherIncome >= 1 ? otherIncome : 0);
      const allNegativeFallback =
        posSum <= 0 &&
        (divisions.some((d) => d.profit < 0) || otherIncome < -0.5);
      const denom = allNegativeFallback
        ? divisions.reduce((s, d) => s + (d.profit < 0 ? Math.abs(d.profit) : 0), 0) +
          (otherIncome < -0.5 ? Math.abs(otherIncome) : 0)
        : posSum;

      const base: PieSliceItem[] = divisions.map((d) => {
        const val = allNegativeFallback
          ? d.profit < 0
            ? Math.abs(d.profit)
            : 0
          : Math.max(0, d.profit);
        return {
          key: d.id,
          name: d.name,
          color: colorOf(d.id),
          value: val,
          sharePct: denom > 0 ? (val / denom) * 100 : 0,
          revenue: d.revenue,
          cost: d.totalCost,
          profit: d.profit,
          marginPct: d.marginPct,
          jumpTab: "profit" as const,
          jumpTarget: d.id,
          divisionId: d.id,
        };
      });
      if (hasOtherIncome) {
        const oiVal = allNegativeFallback
          ? otherIncome < -0.5
            ? Math.abs(otherIncome)
            : 0
          : Math.max(0, otherIncome);
        base.push({
          key: "other_income",
          name: "Other Income",
          color: OTHER_INCOME_COLOR,
          value: oiVal,
          sharePct: denom > 0 ? (oiVal / denom) * 100 : 0,
          revenue: otherIncome,
          cost: 0,
          profit: otherIncome,
          marginPct: null,
          jumpTab: "revenue",
          jumpTarget: "other_income",
        });
      }
      return { slices: base, isAllLoss: allNegativeFallback };
    }

    if (mode === "revenue") {
      const hasOtherIncome = Math.abs(otherIncome) >= 1;
      const oiPos = otherIncome >= 1 ? otherIncome : 0;
      const totalRev = divisions.reduce((s, d) => s + Math.max(0, d.revenue), 0) + oiPos;
      const base: PieSliceItem[] = divisions.map((d) => {
        const val = Math.max(0, d.revenue);
        return {
          key: d.id,
          name: d.name,
          color: colorOf(d.id),
          value: val,
          sharePct: totalRev > 0 ? (val / totalRev) * 100 : 0,
          revenue: d.revenue,
          cost: d.totalCost,
          profit: d.profit,
          marginPct: d.marginPct,
          jumpTab: "revenue" as const,
          jumpTarget: d.id,
          divisionId: d.id,
        };
      });
      if (hasOtherIncome) {
        base.push({
          key: "other_income",
          name: "Other Income",
          color: OTHER_INCOME_COLOR,
          value: oiPos,
          sharePct: totalRev > 0 ? (oiPos / totalRev) * 100 : 0,
          revenue: otherIncome,
          cost: 0,
          profit: otherIncome,
          marginPct: null,
          jumpTab: "revenue",
          jumpTarget: "other_income",
        });
      }
      return { slices: base, isAllLoss: false };
    }

    const oh = Math.max(0, undistributedCost);
    const unalloc = unallocatedCogs >= 1 ? unallocatedCogs : 0;
    const totalCost = divisions.reduce((s, d) => s + Math.max(0, d.totalCost), 0) + oh + unalloc;
    const base: PieSliceItem[] = divisions.map((d) => {
      const val = Math.max(0, d.totalCost);
      return {
        key: d.id,
        name: d.name,
        color: colorOf(d.id),
        value: val,
        sharePct: totalCost > 0 ? (val / totalCost) * 100 : 0,
        revenue: d.revenue,
        cost: d.totalCost,
        profit: d.profit,
        marginPct: d.marginPct,
        jumpTab: "cost" as const,
        jumpTarget: d.id,
        divisionId: d.id,
      };
    });
    if (oh > 0) {
      base.push({
        key: "undistributed",
        name: "Overhead Resor",
        color: OVERHEAD_COLOR,
        value: oh,
        sharePct: totalCost > 0 ? (oh / totalCost) * 100 : 0,
        revenue: 0,
        cost: oh,
        profit: -oh,
        marginPct: null,
        jumpTab: "cost",
        jumpTarget: "undistributed",
      });
    }
    if (unalloc > 0) {
      base.push({
        key: "unallocated_cogs",
        name: "HPP Umum / Lainnya",
        color: UNALLOCATED_COGS_COLOR,
        value: unalloc,
        sharePct: totalCost > 0 ? (unalloc / totalCost) * 100 : 0,
        revenue: 0,
        cost: unalloc,
        profit: -unalloc,
        marginPct: null,
        jumpTab: "cost",
        jumpTarget: "unallocated_cogs",
      });
    }
    return { slices: base, isAllLoss: false };
  }, [divisions, mode, otherIncome, undistributedCost, unallocatedCogs]);

  const computedNetProfit =
    netProfit ??
    round2(
      divisions.reduce((s, d) => s + d.profit, 0) -
        Math.max(0, unallocatedCogs) +
        otherIncome -
        undistributedCost -
        nonOperatingCost,
    );
  const bridgeParts: string[] = [];
  if (Math.abs(undistributedCost) >= 1) {
    bridgeParts.push(`${undistributedCost >= 0 ? "−" : "+"}Overhead ${formatRpShort(Math.abs(undistributedCost))}`);
  }
  if (unallocatedCogs >= 1) {
    bridgeParts.push(`−HPP Umum ${formatRpShort(unallocatedCogs)}`);
  }
  if (Math.abs(nonOperatingCost) >= 1) {
    bridgeParts.push(`${nonOperatingCost >= 0 ? "−" : "+"}Non-Op ${formatRpShort(Math.abs(nonOperatingCost))}`);
  }
  const bridgeJumpTarget: PnlJumpTarget =
    Math.abs(undistributedCost) >= 1
      ? "undistributed"
      : unallocatedCogs >= 1
        ? "unallocated_cogs"
        : "non_operating";
  const modeLabel = mode === "profit" ? "Laba / Rugi" : mode === "revenue" ? "Revenue" : "Cost";

  const active = slices.find((s) => s.key === activeKey) ?? slices[0];
  const totalValue = slices.reduce((s, it) => s + it.value, 0);

  const cx = 120;
  const cy = 120;
  const radius = 94;
  const renderedGeometry = useMemo(() => {
    const positiveSlices = slices.filter((s) => s.value > 0 && totalValue > 0);
    return positiveSlices.reduce<
      Array<{
        slice: PieSliceItem;
        ratio: number;
        pathD: string;
        lx: number;
        ly: number;
        popX: number;
        popY: number;
      }>
    >((acc, s) => {
      const ratio = s.value / totalValue;
      const sweep = ratio * 360;
      const startDeg = -90 + acc.reduce((sum, item) => sum + item.ratio * 360, 0);
      const endDeg = startDeg + sweep;
      const midDeg = startDeg + sweep / 2;
      const startRad = (startDeg * Math.PI) / 180;
      const endRad = (endDeg * Math.PI) / 180;
      const midRad = (midDeg * Math.PI) / 180;
      const x1 = round2(cx + radius * Math.cos(startRad));
      const y1 = round2(cy + radius * Math.sin(startRad));
      const x2 = round2(cx + radius * Math.cos(endRad));
      const y2 = round2(cy + radius * Math.sin(endRad));
      const largeArc = sweep > 180 ? 1 : 0;
      const pathD = `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`;
      const lx = round2(cx + radius * 0.62 * Math.cos(midRad));
      const ly = round2(cy + radius * 0.62 * Math.sin(midRad));
      const popX = round2(5 * Math.cos(midRad));
      const popY = round2(5 * Math.sin(midRad));
      return [...acc, { slice: s, ratio, pathD, lx, ly, popX, popY }];
    }, []);
  }, [slices, totalValue]);

  const divisionCards = slices.slice(0, 3);
  const extraSlices = slices.slice(3);

  const handleJump = (slice: PieSliceItem) => {
    setActiveKey(slice.key);
    onJump?.(slice.jumpTab, slice.jumpTarget);
  };

  return (
    <figure aria-label="Proporsi P&L per divisi dalam grafik pie interaktif">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="skeuo-inset inline-flex flex-wrap gap-1 p-1" role="group" aria-label="Mode pie chart P&L">
          <button
            type="button"
            onClick={() => {
              setMode("profit");
              if (activeKey === "undistributed" || activeKey === "unallocated_cogs") setActiveKey("fnb");
            }}
            aria-pressed={mode === "profit"}
            className={cn(
              "rounded-full px-3 py-1 text-xs font-semibold transition-colors",
              mode === "profit" ? "skeuo-pill-dark" : "text-navy-700 hover:text-navy-900",
            )}
          >
            Porsi Laba / Rugi
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("revenue");
              if (activeKey === "undistributed" || activeKey === "unallocated_cogs") setActiveKey("fnb");
            }}
            aria-pressed={mode === "revenue"}
            className={cn(
              "rounded-full px-3 py-1 text-xs font-semibold transition-colors",
              mode === "revenue" ? "skeuo-pill-dark" : "text-navy-700 hover:text-navy-900",
            )}
          >
            Porsi Revenue
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("cost");
              if (activeKey === "other_income") setActiveKey("fnb");
            }}
            aria-pressed={mode === "cost"}
            className={cn(
              "rounded-full px-3 py-1 text-xs font-semibold transition-colors",
              mode === "cost" ? "skeuo-pill-dark" : "text-navy-700 hover:text-navy-900",
            )}
          >
            Porsi Cost
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
          {active.divisionId ? (
            <>
              <button
                type="button"
                onClick={() => onJump?.("revenue", active.divisionId)}
                className="inline-flex items-center gap-0.5 rounded-full bg-cream-200/80 px-2.5 py-1 text-navy-800 transition-colors hover:bg-cream-300"
              >
                Rincian Revenue <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onJump?.("profit", active.divisionId)}
                className="inline-flex items-center gap-0.5 rounded-full bg-cream-200/80 px-2.5 py-1 text-navy-800 transition-colors hover:bg-cream-300"
              >
                Profit <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onJump?.("cost", active.divisionId)}
                className="inline-flex items-center gap-0.5 rounded-full bg-cream-200/80 px-2.5 py-1 text-navy-800 transition-colors hover:bg-cream-300"
              >
                Cost <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </>
          ) : active.key === "other_income" ? (
            <button
              type="button"
              onClick={() => onJump?.("revenue", "other_income")}
              className="inline-flex items-center gap-0.5 rounded-full bg-cream-200/80 px-2.5 py-1 text-navy-800 transition-colors hover:bg-cream-300"
            >
              Rincian Other Income <ChevronRight className="h-3.5 w-3.5" />
            </button>
          ) : active.key === "unallocated_cogs" ? (
            <button
              type="button"
              onClick={() => onJump?.("cost", "unallocated_cogs")}
              className="inline-flex items-center gap-0.5 rounded-full bg-cream-200/80 px-2.5 py-1 text-navy-800 transition-colors hover:bg-cream-300"
            >
              Rincian HPP Umum <ChevronRight className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onJump?.("cost", "undistributed")}
              className="inline-flex items-center gap-0.5 rounded-full bg-cream-200/80 px-2.5 py-1 text-navy-800 transition-colors hover:bg-cream-300"
            >
              Rincian Overhead <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Ringkasan aktif di atas chart */}
      <p className="mt-2.5 text-sm font-semibold text-navy-900 sm:text-base" aria-live="polite">
        {active.divisionId ? (
          mode === "profit" ? (
            <>
              {active.name} (
              {active.profit < 0
                ? isAllLoss
                  ? `${formatPct(active.sharePct)} porsi rugi`
                  : "Rugi"
                : `${formatPct(active.sharePct)} porsi profit`}
              ): Profit{" "}
              <span className={active.profit >= 0 ? "text-naik" : "text-turun"}>{formatRpShort(active.profit)}</span> ·
              Revenue {formatRpShort(active.revenue)} · Cost{" "}
              <span className="text-turun">{formatRpShort(active.cost)}</span>
              {active.marginPct !== null && (
                <span className="ml-1 text-xs font-medium text-navy-600">(Margin {formatPct(active.marginPct)})</span>
              )}
            </>
          ) : (
            <>
              {active.name} ({formatPct(active.sharePct)}): Revenue {formatRpShort(active.revenue)} · Cost{" "}
              <span className="text-turun">{formatRpShort(active.cost)}</span> · Profit{" "}
              <span className={active.profit >= 0 ? "text-naik" : "text-turun"}>{formatRpShort(active.profit)}</span>
              {active.marginPct !== null && (
                <span className="ml-1 text-xs font-medium text-navy-600">(Margin {formatPct(active.marginPct)})</span>
              )}
            </>
          )
        ) : active.key === "other_income" ? (
          <>
            {active.name} ({formatPct(active.sharePct)} dari {mode === "profit" ? "Kontribusi Profit" : "Operating Revenue"}):{" "}
            <span className={active.revenue >= 0 ? "text-naik" : "text-turun"}>{formatRp(active.revenue)}</span>
          </>
        ) : (
          <>
            {active.name} ({formatPct(active.sharePct)} dari Cost Operasional):{" "}
            <span className="text-turun">{formatRp(active.cost)}</span>
          </>
        )}
      </p>

      <div className="mt-4 grid items-center gap-5 border-b border-cream-300 pb-4 md:grid-cols-[232px_minmax(0,1fr)]">
        {/* Wadah SVG Pie Chart bergaya Skeuomorphic */}
        <div className="skeuo-inset mx-auto flex h-[228px] w-[228px] shrink-0 items-center justify-center rounded-full p-2.5">
          <svg
            viewBox="0 0 240 240"
            className="h-full w-full overflow-visible drop-shadow-[0_6px_12px_rgba(24,38,63,0.14)]"
            role="group"
            aria-label={`Pie chart ${modeLabel} per divisi`}
          >
            <defs>
              <radialGradient id="pnl-pie-sheen" cx="35%" cy="30%" r="70%">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.22" />
                <stop offset="65%" stopColor="#ffffff" stopOpacity="0.03" />
                <stop offset="100%" stopColor="#0f172a" stopOpacity="0.14" />
              </radialGradient>
            </defs>
            {renderedGeometry.length === 0 ? (
              <g>
                <circle cx={cx} cy={cy} r={radius} fill="#efe7d6" stroke="#d8ccb6" strokeWidth={2} />
                <text x={cx} y={cy + 4} textAnchor="middle" fill="#4f5a69" fontSize="12" fontWeight="600">
                  Belum ada data
                </text>
              </g>
            ) : (
              renderedGeometry.map(({ slice, pathD, lx, ly, popX, popY }) => {
                const isActive = active.key === slice.key;
                const jumpLabel = slice.jumpTab === "profit" ? "Profit" : slice.jumpTab === "revenue" ? "Revenue" : "Cost";
                const sliceDisplayValue = mode === "profit" ? slice.profit : slice.value;
                const slicePctLabel =
                  mode === "profit" && isAllLoss ? `${formatPct(slice.sharePct)} rugi` : formatPct(slice.sharePct);
                const actionLabel = `${slice.name}: ${slicePctLabel} (${formatRp(sliceDisplayValue)}). Klik untuk buka rincian ${jumpLabel}.`;
                const onKey = (e: React.KeyboardEvent<SVGElement>) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleJump(slice);
                  }
                };
                return (
                  <g
                    key={slice.key}
                    transform={isActive ? `translate(${popX}, ${popY})` : undefined}
                    className="cursor-pointer transition-transform duration-150 focus:outline-none"
                    role="button"
                    tabIndex={0}
                    aria-label={actionLabel}
                    onMouseEnter={() => setActiveKey(slice.key)}
                    onFocus={() => setActiveKey(slice.key)}
                    onClick={() => handleJump(slice)}
                    onKeyDown={onKey}
                  >
                    {renderedGeometry.length === 1 ? (
                      <circle
                        cx={cx}
                        cy={cy}
                        r={radius}
                        fill={slice.color}
                        stroke="#faf6ee"
                        strokeWidth={2.5}
                        opacity={active && !isActive ? 0.85 : 1}
                      />
                    ) : (
                      <path
                        d={pathD}
                        fill={slice.color}
                        stroke="#faf6ee"
                        strokeWidth={2.5}
                        strokeLinejoin="round"
                        opacity={active && !isActive ? 0.85 : 1}
                      />
                    )}
                    {renderedGeometry.length === 1 ? (
                      <circle cx={cx} cy={cy} r={radius} fill="url(#pnl-pie-sheen)" className="pointer-events-none" />
                    ) : (
                      <path d={pathD} fill="url(#pnl-pie-sheen)" className="pointer-events-none" />
                    )}
                    {slice.sharePct >= 7 && (
                      <text
                        x={lx}
                        y={ly + 4}
                        textAnchor="middle"
                        fill="#ffffff"
                        fontSize="11.5"
                        fontWeight="700"
                        className="pointer-events-none select-none"
                      >
                        {formatPct(slice.sharePct)}
                      </text>
                    )}
                  </g>
                );
              })
            )}
          </svg>
        </div>

        {/* Kartu interaktif tiap irisan (klik langsung membuka tab rincian divisi/scope terkait) */}
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {divisionCards.map((slice) => {
              const isSelected = active.key === slice.key;
              const isLossInProfitMode = mode === "profit" && slice.profit < 0;
              const jumpTabLabel = slice.jumpTab === "profit" ? "Profit" : slice.jumpTab === "revenue" ? "Revenue" : "Cost";
              return (
                <button
                  key={slice.key}
                  type="button"
                  onMouseEnter={() => setActiveKey(slice.key)}
                  onFocus={() => setActiveKey(slice.key)}
                  onClick={() => handleJump(slice)}
                  aria-label={`Buka tab ${jumpTabLabel} divisi ${slice.name}`}
                  className={cn(
                    "cursor-pointer rounded-2xl border p-3 text-left transition-all focus:outline-none focus:ring-2 focus:ring-navy-700",
                    isSelected
                      ? "border-navy-300 bg-cream-200/80 shadow-sm"
                      : "border-cream-300/80 bg-white/60 hover:bg-cream-200/45",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm font-bold text-navy-900">
                      <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: slice.color }} />
                      {slice.name}
                    </span>
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-xs font-bold tabular-nums",
                        isLossInProfitMode ? "bg-red-50 text-turun" : "bg-white/90 text-navy-800",
                      )}
                    >
                      {isLossInProfitMode
                        ? isAllLoss
                          ? `${formatPct(slice.sharePct)} rugi`
                          : "Rugi"
                        : formatPct(slice.sharePct)}
                    </span>
                  </div>
                  <p
                    className={cn(
                      "mt-2 text-lg font-bold tabular-nums",
                      mode === "profit"
                        ? slice.profit >= 0
                          ? "text-naik"
                          : "text-turun"
                        : "text-navy-900",
                    )}
                  >
                    {formatRpShort(mode === "profit" ? slice.profit : mode === "revenue" ? slice.revenue : slice.cost)}
                  </p>
                  <div className="mt-1 space-y-0.5 text-[11px] tabular-nums text-navy-600">
                    <p>
                      {mode === "profit" ? (
                        <>
                          Rev {formatRpShort(slice.revenue)} · Cost{" "}
                          <span className="font-semibold text-turun">{formatRpShort(slice.cost)}</span>
                        </>
                      ) : (
                        <>
                          {mode === "revenue" ? `Cost ${formatRpShort(slice.cost)}` : `Rev ${formatRpShort(slice.revenue)}`}
                          {" · "}
                          <span className={slice.profit >= 0 ? "font-semibold text-naik" : "font-semibold text-turun"}>
                            Profit {formatRpShort(slice.profit)}
                          </span>
                        </>
                      )}
                    </p>
                    <p className="inline-flex items-center gap-0.5 font-semibold text-navy-700">
                      Buka {jumpTabLabel} <ChevronRight className="h-3 w-3" />
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {extraSlices.map((extra) => {
            const isOtherInc = extra.key === "other_income";
            const isUnallocCogs = extra.key === "unallocated_cogs";
            const ariaLabel = isOtherInc
              ? "Buka tab Revenue Other Income"
              : isUnallocCogs
                ? "Buka tab Cost HPP Umum / Lainnya"
                : "Buka tab Cost Overhead Resor";
            const titleLabel = isOtherInc
              ? `${extra.name} (Akun 46090099 & pendapatan lain)`
              : isUnallocCogs
                ? `${extra.name} (dept 80 / umum)`
                : `${extra.name} (A&G, HRD, S&M, Engineering)`;
            const displayAmount = isOtherInc ? extra.revenue : extra.cost;
            return (
              <button
                key={extra.key}
                type="button"
                onMouseEnter={() => setActiveKey(extra.key)}
                onFocus={() => setActiveKey(extra.key)}
                onClick={() => handleJump(extra)}
                aria-label={ariaLabel}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-left transition-all focus:outline-none focus:ring-2 focus:ring-navy-700",
                  active.key === extra.key
                    ? "border-navy-300 bg-cream-200/80 shadow-sm"
                    : "border-cream-300/80 bg-white/60 hover:bg-cream-200/45",
                )}
              >
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-navy-900">
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: extra.color }} />
                  {titleLabel}
                </span>
                <span className="inline-flex items-center gap-1.5 text-sm font-bold tabular-nums text-navy-900">
                  {formatRpShort(displayAmount)} ({formatPct(extra.sharePct)})
                  <ChevronRight className="h-4 w-4 text-navy-600" />
                </span>
              </button>
            );
          })}

          {mode === "profit" && bridgeParts.length > 0 && (
            <button
              type="button"
              onClick={() => onJump?.("cost", bridgeJumpTarget)}
              aria-label="Lihat pengurang Overhead dan Non-Op menuju Laba / Rugi Bersih"
              className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-2 rounded-2xl border border-cream-300/80 bg-cream-100/70 px-3.5 py-2 text-left text-xs transition-colors hover:bg-cream-200/70"
            >
              <span className="text-navy-700">
                Pengurang Resor:{" "}
                <strong className="tabular-nums text-turun">{bridgeParts.join(" · ")}</strong>
              </span>
              <span className={cn("font-bold tabular-nums", computedNetProfit >= 0 ? "text-naik" : "text-turun")}>
                = Laba/Rugi Bersih {formatRpShort(computedNetProfit)}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Pita proporsi interaktif yang dapat diklik per segmen */}
      <div className="mt-3">
        <div className="flex h-3.5 w-full overflow-hidden rounded-full bg-cream-200">
          {slices.map((s) => {
            const segShareLabel =
              mode === "profit" && s.profit < 0
                ? isAllLoss
                  ? `${formatPct(s.sharePct)} rugi`
                  : "Rugi"
                : formatPct(s.sharePct);
            const segValue = mode === "profit" ? s.profit : s.value;
            return (
              <button
                key={s.key}
                type="button"
                onMouseEnter={() => setActiveKey(s.key)}
                onClick={() => handleJump(s)}
                style={{ width: `${Math.max(0, s.sharePct)}%`, background: s.color }}
                title={`${s.name}: ${segShareLabel} (${formatRp(segValue)}) · Klik untuk rincian`}
                aria-label={`Segmen ${s.name}: ${segShareLabel}. Klik untuk rincian.`}
                className="h-full cursor-pointer transition-opacity hover:opacity-90 focus:outline-none"
              />
            );
          })}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-navy-700">
          {slices.map((s) => {
            const legendValue =
              mode === "profit" && s.profit < 0
                ? isAllLoss
                  ? `${formatPct(s.sharePct)} rugi`
                  : "Rugi"
                : formatPct(s.sharePct);
            return (
              <button
                key={s.key}
                type="button"
                onMouseEnter={() => setActiveKey(s.key)}
                onClick={() => handleJump(s)}
                className="inline-flex cursor-pointer items-center gap-1.5 tabular-nums hover:text-navy-950"
              >
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />
                {s.name}: {legendValue}
              </button>
            );
          })}
        </div>
      </div>
    </figure>
  );
}

/* =========================== TAB 1: RINGKASAN (P&L TREE) =========================== */

function DivisionIcon({ id }: { id: ExecutiveDivisionId }) {
  if (id === "room") return <IconTile icon={Building2} tone="blue" />;
  if (id === "fnb") return <IconTile icon={UtensilsCrossed} tone="green" />;
  return <IconTile icon={Waves} tone="amber" />;
}

function OutletRowCard({
  outlet,
  maxRev,
  onInspect,
}: {
  outlet: ExecutiveOutletLine;
  maxRev: number;
  onInspect: () => void;
}) {
  const revW = maxRev > 0 ? Math.min(100, (Math.max(0, outlet.revenue) / maxRev) * 100) : 0;
  const costW = maxRev > 0 ? Math.min(100, (Math.max(0, outlet.directCost) / maxRev) * 100) : 0;

  return (
    <div className="rounded-2xl border border-cream-300/80 bg-white/70 p-3.5 transition-colors hover:bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onInspect} className="text-left text-base font-semibold text-navy-900 hover:underline">
            {outlet.name}
          </button>
          {outlet.splitOutsideVhp && (
            <span className="rounded-full bg-cream-200 px-2 py-0.5 text-[11px] font-semibold text-navy-700">
              Dipisah di luar VHP
            </span>
          )}
          {outlet.addedBeyondSketch && (
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-naik">
              Dilengkapi
            </span>
          )}
        </div>
        <span className="text-xs font-semibold tabular-nums text-navy-600">
          {formatPct(outlet.revenueSharePct)} total · {formatPct(outlet.divisionSharePct)} divisi
        </span>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2 text-sm">
        <div className="rounded-xl bg-cream-100/80 px-2.5 py-2">
          <p className="text-xs text-navy-600">Revenue</p>
          <p className="mt-0.5 font-semibold tabular-nums text-navy-900">{formatRpShort(outlet.revenue)}</p>
        </div>
        <div className="rounded-xl bg-cream-100/80 px-2.5 py-2">
          <p className="text-xs text-navy-600">Profit{outlet.hasPooledCostInVhp ? " langsung" : ""}</p>
          <p className={cn("mt-0.5 font-semibold tabular-nums", outlet.profit >= 0 ? "text-naik" : "text-turun")}>
            {formatRpShort(outlet.profit)}
          </p>
        </div>
        <div className="rounded-xl bg-cream-100/80 px-2.5 py-2">
          <p className="text-xs text-navy-600">Cost{outlet.hasPooledCostInVhp ? " langsung" : ""}</p>
          <p className="mt-0.5 font-semibold tabular-nums text-turun">{formatRpShort(outlet.directCost)}</p>
        </div>
      </div>

      <button
        type="button"
        onClick={onInspect}
        aria-label={`Buka rincian grafik ${outlet.name}`}
        className="mt-2.5 block w-full cursor-pointer space-y-1 rounded-lg p-1 -m-1 text-left transition-colors hover:bg-cream-200/50 focus:outline-none focus:ring-2 focus:ring-navy-700"
      >
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-cream-200">
          <div className="h-full rounded-full" style={{ width: `${revW}%`, background: INK }} />
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-cream-200">
          <div className="h-full rounded-full" style={{ width: `${costW}%`, background: DOWN }} />
        </div>
      </button>

      {(outlet.costNote || outlet.storeTransferAmount > 0) && (
        <p className="mt-2 text-xs text-navy-600">
          {outlet.costNote}
          {outlet.storeTransferAmount > 0 && (
            <span className="ml-1 font-semibold text-navy-700">
              · Transfer gudang bulan ini: {formatRpShort(outlet.storeTransferAmount)}
            </span>
          )}
        </p>
      )}
    </div>
  );
}

function PnlOverviewTab({
  pnl,
  basis,
  onJump,
}: {
  pnl: ExecutivePnlPayload;
  basis: PnlBasisMode;
  onJump: (tab: ExecTabId, target?: PnlJumpTarget, outlet?: string) => void;
}) {
  const { totals, previous, divisions } = pnl;
  const revPct = pctChange(totals.operatingRevenue, previous?.operatingRevenue);
  const netPct = pctChange(totals.netProfit, previous?.netProfit);
  const costPct = pctChange(totals.totalOperatingCost, previous?.totalOperatingCost);
  const versus = previous ? formatRangeID(previous.start, previous.end) : null;
  const unallocatedCogs = Math.max(0, round2(totals.unallocatedCogs));
  const totalAllCost = round2(totals.totalOperatingCost + totals.nonOperatingCost);
  const showProvisionalBridge = basis === "live" && pnl.hasProvisionalAdjustments;
  const br = pnl.reconciliationBridge;

  return (
    <div className="space-y-4">
      {/* Hero P&L Overview */}
      <SkeuoCard className="p-5">
        <div className="grid gap-6 xl:grid-cols-[19.5rem_minmax(0,1fr)]">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-navy-900">Ringkasan P&amp;L</h2>
            <p className="text-sm text-navy-600">{formatRangeID(pnl.period.start, pnl.period.end)}</p>

            <button
              type="button"
              onClick={() => onJump("profit", "net_profit")}
              className="mt-3 block w-full cursor-pointer rounded-xl p-1.5 -mx-1.5 text-left transition-colors hover:bg-cream-200/60 focus:outline-none focus:ring-2 focus:ring-navy-700"
            >
              <p className="text-xs font-semibold uppercase tracking-wide text-navy-600">
                Laba / Rugi Bersih (P&amp;L)
              </p>
              <p
                className={cn(
                  "mt-0.5 whitespace-nowrap text-4xl font-light tabular-nums tracking-tight",
                  totals.netProfit >= 0 ? "text-naik" : "text-turun",
                )}
              >
                {formatRpShort(totals.netProfit)}
              </p>
              <p className="text-xs font-semibold tabular-nums text-navy-700">
                {formatRp(totals.netProfit)}
                {totals.netMarginPct !== null ? ` · Margin ${formatPct(totals.netMarginPct)}` : ""}
              </p>
              <p className="mt-0.5 text-[11px] tabular-nums text-navy-600">
                Revenue {formatRpShort(totals.operatingRevenue)} − Total Biaya {formatRpShort(totalAllCost)}
              </p>
              <div className="mt-2">
                <DeltaBadge pct={netPct} solid />
                {versus && previous && (
                  <p className="mt-1 text-xs text-navy-600">
                    dari {formatRpShort(previous.netProfit)} ({versus})
                  </p>
                )}
              </div>
            </button>

            <ul className="mt-4 text-sm">
              <li className="border-t border-cream-300">
                <button
                  type="button"
                  onClick={() => onJump("revenue")}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-1 py-2 text-left transition-colors hover:bg-cream-200/60"
                >
                  <span className="text-navy-600">Revenue Departemen</span>
                  <span className="font-semibold tabular-nums text-navy-900">{formatRpShort(totals.departmentalRevenue)}</span>
                </button>
              </li>
              <li className="border-t border-cream-300">
                <button
                  type="button"
                  onClick={() => onJump("cost", "all")}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-1 py-2 text-left transition-colors hover:bg-cream-200/60"
                >
                  <span className="text-navy-600">
                    (-) Cost Departemen
                    <span className="block text-[11px] text-navy-500">Room + F&amp;B + Others</span>
                  </span>
                  <span className="font-semibold tabular-nums text-turun">{formatRpShort(totals.totalDeptCost)}</span>
                </button>
              </li>
              <li className="border-t border-cream-300/70 bg-cream-100/50">
                <button
                  type="button"
                  onClick={() => onJump("profit", "dept_profit")}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-1.5 py-1.5 text-left text-xs transition-colors hover:bg-cream-200/60"
                >
                  <span className="text-navy-600">
                    Profit 3 Divisi
                    <span className="block text-[10px] text-navy-500">Rev Dept − Cost Dept</span>
                  </span>
                  <span className={cn("font-semibold tabular-nums", totals.departmentalProfit >= 0 ? "text-naik" : "text-turun")}>
                    {formatRpShort(totals.departmentalProfit)}
                    {totals.departmentalMarginPct !== null && (
                      <span className="ml-1 font-normal text-navy-600">({formatPct(totals.departmentalMarginPct)})</span>
                    )}
                  </span>
                </button>
              </li>
              {Math.abs(totals.otherIncome) >= 1 && (
                <li className="border-t border-cream-300">
                  <button
                    type="button"
                    onClick={() => onJump("revenue", "other_income")}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-1 py-2 text-left transition-colors hover:bg-cream-200/60"
                  >
                    <span className="text-navy-600">(+) Other Income</span>
                    <span className={cn("font-semibold tabular-nums", totals.otherIncome >= 0 ? "text-naik" : "text-turun")}>
                      {totals.otherIncome > 0 ? "+" : ""}
                      {formatRpShort(totals.otherIncome)}
                    </span>
                  </button>
                </li>
              )}
              {unallocatedCogs >= 1 && (
                <li className="border-t border-cream-300">
                  <button
                    type="button"
                    onClick={() => onJump("cost", "unallocated_cogs")}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-1 py-2 text-left transition-colors hover:bg-cream-200/60"
                  >
                    <span className="text-navy-600">(-) HPP Umum / Lainnya</span>
                    <span className="font-semibold tabular-nums text-turun">{formatRpShort(unallocatedCogs)}</span>
                  </button>
                </li>
              )}
              <li className="border-t border-cream-300">
                <button
                  type="button"
                  onClick={() => onJump("cost", "undistributed")}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-1 py-2 text-left transition-colors hover:bg-cream-200/60"
                >
                  <span className="text-navy-600">(-) Overhead Resor</span>
                  <span className="font-semibold tabular-nums text-turun">{formatRpShort(totals.undistributedCost)}</span>
                </button>
              </li>
              {Math.abs(totals.nonOperatingCost) >= 1 && (
                <li className="border-t border-cream-300">
                  <button
                    type="button"
                    onClick={() => onJump("cost", "non_operating")}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-1 py-2 text-left transition-colors hover:bg-cream-200/60"
                  >
                    <span className="text-navy-600">(-) Non-Op &amp; Penyusutan</span>
                    <span className="font-semibold tabular-nums text-turun">{formatRpShort(totals.nonOperatingCost)}</span>
                  </button>
                </li>
              )}
              <li className="border-t border-cream-300">
                <button
                  type="button"
                  onClick={() => onJump("profit", "net_profit")}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-1 py-2 text-left transition-colors hover:bg-cream-200/60"
                >
                  <span className="font-semibold text-navy-900">
                    Laba / Rugi Bersih
                    <span className="block text-[11px] font-normal text-navy-500">
                      {Math.abs(totals.nonOperatingCost) >= 1
                        ? "Revenue − Cost Ops − Non-Op"
                        : "Revenue − Cost Operasional"}
                    </span>
                  </span>
                  <span className={cn("font-bold tabular-nums", totals.netProfit >= 0 ? "text-naik" : "text-turun")}>
                    {formatRpShort(totals.netProfit)}
                  </span>
                </button>
              </li>
            </ul>
          </div>

          <PnlDivisionPieChart
            divisions={divisions}
            otherIncome={totals.otherIncome}
            undistributedCost={totals.undistributedCost}
            unallocatedCogs={unallocatedCogs}
            nonOperatingCost={totals.nonOperatingCost}
            netProfit={totals.netProfit}
            defaultMode="profit"
            onJump={onJump}
          />
        </div>
      </SkeuoCard>

      {/* 3 Pilar Kartu KPI cepat: Revenue / Laba Rugi Bersih / Cost Operasional */}
      <div className="grid gap-3 md:grid-cols-3">
        <button type="button" onClick={() => onJump("revenue")} className="cursor-pointer text-left">
          <SkeuoCard className="h-full transition-shadow hover:shadow-md">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <IconTile icon={Coins} tone="blue" />
                <span className="text-base font-semibold text-navy-900">Total Operating Revenue</span>
              </div>
              <DeltaBadge pct={revPct} />
            </div>
            <p className="mt-2.5 text-2xl font-semibold tabular-nums text-navy-900">{formatRpShort(totals.operatingRevenue)}</p>
            <p className="mt-1 text-xs tabular-nums text-navy-600">
              Room {formatPct(divisions[0].operatingRevenueSharePct)} · F&amp;B {formatPct(divisions[1].operatingRevenueSharePct)} · Others{" "}
              {formatPct(divisions[2].operatingRevenueSharePct)}
              {Math.abs(totals.otherIncome) >= 1 && totals.otherIncomeSharePct !== null
                ? ` · Other Inc ${formatPct(totals.otherIncomeSharePct)}`
                : ""}
            </p>
          </SkeuoCard>
        </button>

        <button type="button" onClick={() => onJump("profit", "net_profit")} className="cursor-pointer text-left">
          <SkeuoCard className="h-full transition-shadow hover:shadow-md">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <IconTile icon={TrendingUp} tone={totals.netProfit >= 0 ? "green" : "red"} />
                <span className="text-base font-semibold text-navy-900">Laba / Rugi Bersih</span>
              </div>
              <DeltaBadge pct={netPct} />
            </div>
            <p className={cn("mt-2.5 text-2xl font-semibold tabular-nums", totals.netProfit >= 0 ? "text-naik" : "text-turun")}>
              {formatRpShort(totals.netProfit)}
            </p>
            <p className="mt-1 text-xs tabular-nums text-navy-600">
              Revenue {formatRpShort(totals.operatingRevenue)} − Total Biaya {formatRpShort(totalAllCost)}
              {totals.netMarginPct !== null ? ` · Margin ${formatPct(totals.netMarginPct)}` : ""}
            </p>
          </SkeuoCard>
        </button>

        <button type="button" onClick={() => onJump("cost", "all")} className="cursor-pointer text-left">
          <SkeuoCard className="h-full transition-shadow hover:shadow-md">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <IconTile icon={Receipt} tone="ember" />
                <span className="text-base font-semibold text-navy-900">Total Cost Operasional</span>
              </div>
              <DeltaBadge pct={costPct} invertColor />
            </div>
            <p className="mt-2.5 text-2xl font-semibold tabular-nums text-navy-900">{formatRpShort(totals.totalOperatingCost)}</p>
            <p className="mt-1 text-xs tabular-nums text-navy-600">
              Room {formatRpShort(divisions[0].totalCost)} · F&amp;B {formatRpShort(divisions[1].totalCost)} · Others{" "}
              {formatRpShort(divisions[2].totalCost)} · Overhead {formatRpShort(totals.undistributedCost)}
              {unallocatedCogs >= 1 ? ` · HPP Umum ${formatRpShort(unallocatedCogs)}` : ""}
            </p>
          </SkeuoCard>
        </button>
      </div>

      {/* Hirarki P&L sesuai sketsa papan tulis: % Room, % F&B (6 outlet), % Others (4 outlet) */}
      <div className="space-y-4">
        {divisions.map((div) => {
          const maxOutletRev = Math.max(1, ...div.outlets.map((o) => Math.max(0, o.revenue)));
          const prevDiv = previous?.byDivision[div.id];
          const divRevDelta = pctChange(div.revenue, prevDiv?.revenue);
          return (
            <SkeuoCard key={div.id} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-cream-300 pb-4">
                <button
                  type="button"
                  onClick={() => onJump("revenue", div.id)}
                  className="flex cursor-pointer items-center gap-3 rounded-xl text-left transition-opacity hover:opacity-85 focus:outline-none focus:ring-2 focus:ring-navy-700"
                >
                  <DivisionIcon id={div.id} />
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="inline-flex items-center gap-1 text-xl font-bold text-navy-900">
                        {formatPct(div.revenueSharePct)} {div.name}
                        <ChevronRight className="h-4 w-4 text-navy-500" />
                      </h2>
                      <DeltaBadge pct={divRevDelta} />
                    </div>
                    <p className="text-sm text-navy-600">
                      {div.outlets.length} {div.outlets.length === 1 ? "unit operasional" : "outlet"} · Margin divisi{" "}
                      {div.marginPct === null ? "—" : formatPct(div.marginPct)}
                    </p>
                  </div>
                </button>

                <div className="grid grid-cols-3 gap-3 text-right text-sm sm:gap-5">
                  <button type="button" onClick={() => onJump("revenue", div.id)} className="cursor-pointer rounded-lg px-1.5 py-0.5 text-right transition-colors hover:bg-cream-200/60">
                    <p className="text-xs text-navy-600">Revenue</p>
                    <p className="font-bold tabular-nums text-navy-900">{formatRpShort(div.revenue)}</p>
                  </button>
                  <button type="button" onClick={() => onJump("profit", div.id)} className="cursor-pointer rounded-lg px-1.5 py-0.5 text-right transition-colors hover:bg-cream-200/60">
                    <p className="text-xs text-navy-600">Profit</p>
                    <p className={cn("font-bold tabular-nums", div.profit >= 0 ? "text-naik" : "text-turun")}>
                      {formatRpShort(div.profit)}
                    </p>
                  </button>
                  <button type="button" onClick={() => onJump("cost", div.id)} className="cursor-pointer rounded-lg px-1.5 py-0.5 text-right transition-colors hover:bg-cream-200/60">
                    <p className="text-xs text-navy-600">Cost</p>
                    <p className="font-bold tabular-nums text-turun">{formatRpShort(div.totalCost)}</p>
                  </button>
                </div>
              </div>

              <div className={cn("mt-4 grid gap-3", div.outlets.length === 1 ? "grid-cols-1" : "md:grid-cols-2")}>
                {div.outlets.map((outlet) => (
                  <OutletRowCard
                    key={outlet.id}
                    outlet={outlet}
                    maxRev={maxOutletRev}
                    onInspect={() => onJump("revenue", div.id, outlet.id)}
                  />
                ))}
              </div>

              {div.sharedCostItems.length > 0 && (
                <div className="skeuo-inset mt-4 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-navy-900">Biaya Bersama Divisi {div.name}</p>
                    <p className="text-sm font-bold tabular-nums text-turun">{formatRp(div.sharedCost)}</p>
                  </div>
                  <div className="mt-2 space-y-1.5">
                    {div.sharedCostItems.map((sh) => (
                      <div key={sh.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-cream-300/70 pt-1.5 text-sm">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-navy-800">{sh.label}</span>
                            <SourceTagPill tag={sh.sourceTag} />
                          </div>
                          <p className="text-xs text-navy-600">{sh.note}</p>
                        </div>
                        <span className="whitespace-nowrap font-semibold tabular-nums text-navy-900">{formatRp(sh.amount)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </SkeuoCard>
          );
        })}
      </div>

      {/* Transparansi Sumber Data & Rekonsiliasi Provisi */}
      <SkeuoCard className="p-4">
        <p className="text-sm font-semibold text-navy-900">Catatan Sumber Data dan Rekonsiliasi</p>
        {showProvisionalBridge && (
          <div className="skeuo-inset mt-3 p-3.5 text-xs text-navy-700">
            <p className="font-semibold text-navy-900">Rekonsiliasi ke Buku Besar VHP (GL Aktual Pra-Tutup Buku)</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <p className="text-navy-600">COGS Tercatat GL VHP</p>
                <p className="font-semibold tabular-nums text-navy-900">{formatRp(br.glCogs)}</p>
                <p className="text-[11px] text-navy-600">
                  + Stock-Out {formatRpShort(br.provisionalStockOutCogs)} + F&amp;B Live {formatRpShort(br.provisionalFnbLivePurchase)}
                </p>
              </div>
              <div>
                <p className="text-navy-600">OpEx + Overhead GL VHP</p>
                <p className="font-semibold tabular-nums text-navy-900">
                  {formatRp(br.glDeptOpex + br.glUndistributedCost)}
                </p>
                <p className="text-[11px] text-navy-600">
                  + Stock-Out Live {formatRpShort(br.provisionalStockOutDeptOpex + br.provisionalStockOutUndist)}
                </p>
              </div>
              <div>
                <p className="text-navy-600">Operating Revenue GL VHP</p>
                <p className="font-semibold tabular-nums text-navy-900">
                  {formatRp(br.glOperatingRevenue)}
                </p>
                {Math.abs(br.provisionalPreGlRevenue) >= 0.005 && (
                  <p className="text-[11px] text-navy-600">
                    + Revenue Pra-GL {formatRpShort(br.provisionalPreGlRevenue)}
                  </p>
                )}
              </div>
              <div>
                <p className="text-navy-600">Laba / Rugi Bersih GL VHP</p>
                <p className={cn("font-semibold tabular-nums", br.glNetProfit >= 0 ? "text-naik" : "text-turun")}>
                  {formatRp(br.glNetProfit)}
                </p>
              </div>
            </div>
          </div>
        )}
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-navy-700">
          {pnl.transparencyNotes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </SkeuoCard>
    </div>
  );
}

/* =========================== TAB 2: REVENUE =========================== */

function PnlRevenueTab({
  pnl,
  selectedDivision,
  selectedOutlet,
  onDivisionChange,
  onOutletChange,
  onSelectPeriod,
}: {
  pnl: ExecutivePnlPayload;
  selectedDivision: RevenueDivisionScope;
  selectedOutlet: string;
  onDivisionChange: (d: RevenueDivisionScope) => void;
  onOutletChange: (o: string) => void;
  onSelectPeriod?: (startDate: string, endDate: string) => void;
}) {
  const hasOtherIncome = useMemo(
    () =>
      Math.abs(pnl.totals.otherIncome) >= 0.005 ||
      pnl.monthlySeries.some((m) => Math.abs(m.otherIncome) >= 0.005) ||
      pnl.dailySeries.some((d) => Math.abs(d.otherIncome) >= 0.005),
    [pnl.dailySeries, pnl.monthlySeries, pnl.totals.otherIncome],
  );

  const availableOutlets = useMemo(() => {
    if (selectedDivision === "other_income") return [];
    return EXECUTIVE_OUTLET_SPECS.filter((o) => selectedDivision === "all" || o.division === selectedDivision);
  }, [selectedDivision]);

  const monthValue = (m: ExecutivePnlMonthlyPoint): number => {
    if (selectedDivision === "other_income") return m.otherIncome;
    if (selectedOutlet !== "all") return m.byOutlet[selectedOutlet]?.revenue ?? 0;
    if (selectedDivision !== "all") return m.byDivision[selectedDivision]?.revenue ?? 0;
    return m.operatingRevenue;
  };

  const monthBars: SingleBar[] = pnl.monthlySeries.map((m, i) => {
    const val = monthValue(m);
    const prevVal = i > 0 ? monthValue(pnl.monthlySeries[i - 1]) : null;
    const chg = pctChange(val, prevVal);
    const color = !m.complete ? LIGHT : chg === null ? INK : chg >= 0 ? UP : DOWN;
    const suffix = !m.complete && m.dataThrough ? ` (s.d. ${formatDateID(m.dataThrough)}, bulan berjalan)` : "";
    const chgStr = m.complete && chg !== null ? ` · ${chg >= 0 ? "naik" : "turun"} ${formatPct(Math.abs(chg))} dari bulan lalu` : "";
    return {
      key: m.month,
      label: m.label,
      value: val,
      color,
      detail: `${m.label}${suffix}: ${formatRp(val)}${chgStr}`,
      range: monthPeriodRange(m.month, m.dataThrough) ?? undefined,
    };
  });

  const pickDailyRev = (d: ExecutivePnlPayload["dailySeries"][number]): number => {
    if (selectedDivision === "room") return d.roomRevenue;
    if (selectedDivision === "fnb") return d.fnbRevenue;
    if (selectedDivision === "others") return d.othersRevenue;
    if (selectedDivision === "other_income") return d.otherIncome;
    return d.operatingRevenue;
  };

  const dailyBars: SingleBar[] = pnl.dailySeries.map((d, i) => {
    const val = pickDailyRev(d);
    const prevVal = i > 0 ? pickDailyRev(pnl.dailySeries[i - 1]) : null;
    const color = prevVal === null ? INK : val >= prevVal ? UP : DOWN;
    return {
      key: d.date,
      label: dayAxisLabel(d.date),
      value: val,
      color,
      detail: `${formatDateID(d.date)}: ${formatRp(val)}`,
      range: { startDate: d.date, endDate: d.date },
    };
  });

  const allOutlets = useMemo(
    () =>
      selectedDivision === "other_income"
        ? []
        : pnl.divisions
            .filter((d) => selectedDivision === "all" || d.id === selectedDivision)
            .flatMap((d) => d.outlets.map((o) => ({ ...o, divisionName: d.name })))
            .sort((a, b) => b.revenue - a.revenue),
    [pnl.divisions, selectedDivision],
  );

  const shareOf = (idx: number) =>
    hasOtherIncome ? pnl.divisions[idx].operatingRevenueSharePct : pnl.divisions[idx].revenueSharePct;

  const divisionPills: { id: RevenueDivisionScope; label: string }[] = [
    { id: "all", label: "Semua" },
    { id: "room", label: `Room (${formatPct(shareOf(0))})` },
    { id: "fnb", label: `F&B (${formatPct(shareOf(1))})` },
    { id: "others", label: `Others (${formatPct(shareOf(2))})` },
    ...(hasOtherIncome
      ? [
          {
            id: "other_income" as const,
            label: `Other Income (${formatPct(pnl.totals.otherIncomeSharePct ?? 0)})`,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      {/* Filter Divisi & Outlet */}
      <SkeuoCard className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-navy-700">Divisi:</span>
          <div className="skeuo-inset flex flex-wrap gap-1 p-1">
            {divisionPills.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onDivisionChange(item.id)}
                aria-pressed={selectedDivision === item.id}
                className={cn(
                  "rounded-full px-3 py-1.5 text-sm font-semibold",
                  selectedDivision === item.id ? "skeuo-pill-dark" : "text-navy-600 hover:text-navy-900",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {selectedDivision !== "other_income" && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-navy-700">Outlet:</span>
            <div className="skeuo-inset flex flex-wrap gap-1 p-1">
              <button
                type="button"
                onClick={() => onOutletChange("all")}
                aria-pressed={selectedOutlet === "all"}
                className={cn(
                  "rounded-full px-3 py-1 text-xs font-semibold sm:text-sm",
                  selectedOutlet === "all" ? "skeuo-pill-dark" : "text-navy-600 hover:text-navy-900",
                )}
              >
                Semua outlet
              </button>
              {availableOutlets.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => onOutletChange(o.id)}
                  aria-pressed={selectedOutlet === o.id}
                  className={cn(
                    "rounded-full px-3 py-1 text-xs font-semibold sm:text-sm",
                    selectedOutlet === o.id ? "skeuo-pill-dark" : "text-navy-600 hover:text-navy-900",
                  )}
                >
                  {o.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </SkeuoCard>

      {/* Tren Revenue Per Bulan */}
      <SkeuoCard className="p-5">
        <h2 className="text-lg font-semibold text-navy-900">Tren Revenue Bulanan (Nett)</h2>
        <p className="text-sm text-navy-600">
          {(() => {
            const closedN = pnl.monthlySeries.filter((m) => m.status === "closed_gl").length;
            const glInvN = pnl.monthlySeries.filter((m) => m.status === "gl_with_inv").length;
            const liveN = pnl.monthlySeries.filter((m) => m.status === "live_provisional").length;
            const parts = [`${closedN} bulan tutup buku GL`];
            if (glInvN > 0) parts.push(`${glInvN} bulan jurnal GL & HPP`);
            if (liveN > 0) parts.push(`${liveN} bulan berjalan live`);
            const sumNote = hasOtherIncome
              ? "Semua = Room + F&B + Others + Other Income (selisih Rp 0)."
              : "Semua = Room + F&B + Others (selisih Rp 0).";
            return `${sumNote} Menampilkan ${pnl.monthlySeries.length} bulan (${parts.join(", ")}). Setiap batang menampilkan satu bulan penuh; klik batang untuk membuka bulan tersebut.`;
          })()}
        </p>
        <div className="mt-3">
          <SkeuoBarChart
            bars={monthBars}
            label="Tren revenue bulanan"
            onBarClick={(b) => {
              if (b.range) onSelectPeriod?.(b.range.startDate, b.range.endDate);
            }}
            legend={[
              { color: INK, text: "bulan pertama" },
              { color: UP, text: "naik dari bulan lalu" },
              { color: DOWN, text: "turun" },
              { color: LIGHT, text: "bulan berjalan (belum lengkap)" },
            ]}
          />
        </div>
      </SkeuoCard>

      {/* Tren Revenue Harian pada periode aktif */}
      {dailyBars.length > 0 && selectedOutlet === "all" && (
        <SkeuoCard className="p-5">
          <h2 className="text-lg font-semibold text-navy-900">Revenue Harian pada Periode Terpilih</h2>
          <p className="text-sm text-navy-600">
            {formatRangeID(pnl.period.start, pnl.period.end)} ·{" "}
            {hasOtherIncome
              ? "Semua = Room + F&B + Others + Other Income (selisih Rp 0)."
              : "Semua = Room + F&B + Others (selisih Rp 0)."}{" "}
            Klik batang untuk buka hari tersebut.
          </p>
          <div className="mt-3">
            <SkeuoBarChart
              bars={dailyBars}
              label="Tren revenue harian"
              onBarClick={(b) => {
                if (b.range) onSelectPeriod?.(b.range.startDate, b.range.endDate);
              }}
            />
          </div>
        </SkeuoCard>
      )}

      {/* Tabel Peringkat Outlet */}
      <SkeuoCard className="p-5">
        <h2 className="text-lg font-semibold text-navy-900">Rincian Revenue per Outlet</h2>
        <p className="mb-3 text-sm text-navy-600">
          {formatRevenueOutletSubtitle(pnl, selectedDivision, allOutlets.length)}
        </p>
        {selectedDivision === "all" && (
          <div className="skeuo-inset mb-3 grid gap-2 p-3 text-xs sm:grid-cols-3">
            <div>
              <p className="text-navy-600">Subtotal {allOutlets.length} Outlet (Rev Dept)</p>
              <p className="mt-0.5 text-sm font-bold tabular-nums text-navy-900">
                {formatRp(pnl.totals.departmentalRevenue)}
              </p>
            </div>
            <div>
              <p className="text-navy-600">(+) Other Income (Akun 46090099)</p>
              <p className="mt-0.5 text-sm font-bold tabular-nums text-navy-900">
                {formatRp(pnl.totals.otherIncome)}
              </p>
            </div>
            <div>
              <p className="text-navy-600">Total Operating Revenue (Cocok Grafik Bulanan)</p>
              <p className="mt-0.5 text-sm font-bold tabular-nums text-naik">
                {formatRp(pnl.totals.operatingRevenue)}
              </p>
            </div>
          </div>
        )}
        <DataTable
          rows={allOutlets}
          rowKey={(o) => o.id}
          empty="Belum ada data revenue pada rentang ini."
          initialSort={{ key: "revenue", dir: "desc" }}
          columns={[
            {
              key: "name",
              header: "Outlet",
              sort: (o) => o.name,
              render: (o) => (
                <button
                  type="button"
                  onClick={() => onOutletChange(o.id)}
                  className="cursor-pointer rounded px-0.5 text-left hover:underline focus:outline-none focus:ring-2 focus:ring-navy-700"
                >
                  <span className="font-semibold text-navy-900">{o.name}</span>
                  <span className="ml-2 text-xs text-navy-500">{o.divisionName}</span>
                </button>
              ),
            },
            {
              key: "revenue",
              header: "Revenue Nett",
              align: "right",
              sort: (o) => o.revenue,
              render: (o) => <span className="font-semibold tabular-nums text-navy-900">{formatRp(o.revenue)}</span>,
            },
            {
              key: "share",
              header: "Porsi",
              align: "right",
              sort: (o) => o.revenueSharePct,
              render: (o) => <span className="tabular-nums text-navy-700">{formatPct(o.revenueSharePct)}</span>,
            },
            {
              key: "delta",
              header: "vs Periode Lalu",
              align: "right",
              sort: (o) => pctChange(o.revenue, pnl.previous?.byOutlet[o.id]?.revenue) ?? -9999,
              render: (o) => <DeltaBadge pct={pctChange(o.revenue, pnl.previous?.byOutlet[o.id]?.revenue)} />,
            },
          ]}
        />
      </SkeuoCard>
    </div>
  );
}

/* =========================== TAB 3: PROFIT =========================== */

function PnlProfitTab({
  pnl,
  scope,
  onScopeChange,
  onJump,
  onSelectPeriod,
}: {
  pnl: ExecutivePnlPayload;
  scope: ProfitScopeId;
  onScopeChange: (next: ProfitScopeId) => void;
  onJump: (tab: ExecTabId, target?: PnlJumpTarget, outlet?: string) => void;
  onSelectPeriod?: (startDate: string, endDate: string) => void;
}) {
  const { totals, previous, divisions } = pnl;

  const hasUnallocatedCogs = useMemo(
    () =>
      Math.abs(totals.unallocatedCogs) >= 0.005 ||
      pnl.monthlySeries.some((m) => Math.abs(m.unallocatedCogs) >= 0.005),
    [pnl.monthlySeries, totals.unallocatedCogs],
  );

  const pickVal = (m: ExecutivePnlMonthlyPoint): number => {
    if (scope === "net_profit") return m.netProfit;
    if (scope === "dept_profit") return m.departmentalProfit;
    return m.byDivision[scope]?.profit ?? 0;
  };

  const scopeDetail = (m: ExecutivePnlMonthlyPoint): string => {
    if (scope === "net_profit") {
      const opsCost = round2(m.totalDeptCost + m.undistributedCost);
      const nonOpPart = Math.abs(m.nonOperatingCost) >= 1 ? ` − Non-Op ${formatRpShort(m.nonOperatingCost)}` : "";
      return `Revenue ${formatRpShort(m.operatingRevenue)} − Cost Ops ${formatRpShort(opsCost)}${nonOpPart}`;
    }
    if (scope === "dept_profit") {
      return `Rev Dept ${formatRpShort(m.departmentalRevenue)} − Cost Dept ${formatRpShort(m.totalDeptCost)}`;
    }
    const divPt = m.byDivision[scope];
    return `Rev Div ${formatRpShort(divPt?.revenue ?? 0)} − Cost Div ${formatRpShort(divPt?.cost ?? 0)}`;
  };

  const profitBars: SingleBar[] = pnl.monthlySeries.map((m) => {
    const val = pickVal(m);
    const color = !m.isFinalGl ? LIGHT : val >= 0 ? UP : DOWN;
    const suffix =
      m.status === "gl_with_inv"
        ? " (jurnal GL & HPP, menunggu tutup buku)"
        : !m.isFinalGl && m.dataThrough
          ? ` (s.d. ${formatDateID(m.dataThrough)}, belum tutup buku GL)`
          : "";
    return {
      key: m.month,
      label: m.label,
      value: val,
      color,
      detail: `${m.label}${suffix}: ${formatRp(val)} (${scopeDetail(m)})`,
      range: monthPeriodRange(m.month, m.dataThrough) ?? undefined,
    };
  });

  const profitRows = useMemo(() => {
    const out: {
      id: string;
      divisionId: ExecutiveDivisionId;
      outletId?: string;
      name: string;
      group: string;
      revenue: number;
      cost: number;
      profit: number;
      marginPct: number | null;
      note: string;
    }[] = [];
    const targetDivs =
      scope === "room" || scope === "fnb" || scope === "others"
        ? pnl.divisions.filter((d) => d.id === scope)
        : pnl.divisions;
    for (const d of targetDivs) {
      out.push({
        id: `div_${d.id}`,
        divisionId: d.id,
        name: `Total Divisi ${d.name}`,
        group: "Divisi",
        revenue: d.revenue,
        cost: d.totalCost,
        profit: d.profit,
        marginPct: d.marginPct,
        note: d.sharedCost > 0 ? `Termasuk biaya bersama ${formatRpShort(d.sharedCost)}` : "Biaya langsung divisi",
      });
      for (const o of d.outlets) {
        out.push({
          id: o.id,
          divisionId: d.id,
          outletId: o.id,
          name: o.name,
          group: d.name,
          revenue: o.revenue,
          cost: o.directCost,
          profit: o.profit,
          marginPct: o.marginPct,
          note: o.hasPooledCostInVhp ? "Profit sebelum alokasi biaya bersama F&B" : "Langsung",
        });
      }
    }
    return out;
  }, [pnl.divisions, scope]);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <button type="button" onClick={() => onScopeChange("net_profit")} className="cursor-pointer text-left">
          <SkeuoCard className={cn("h-full transition-shadow hover:shadow-md", scope === "net_profit" && "ring-1 ring-navy-300")}>
            <div className="flex items-center gap-2">
              <IconTile icon={Layers} tone={totals.netProfit >= 0 ? "green" : "red"} />
              <p className="text-sm font-medium text-navy-700">Laba / Rugi Bersih</p>
            </div>
            <p className={cn("mt-2 text-2xl font-semibold tabular-nums", totals.netProfit >= 0 ? "text-naik" : "text-turun")}>
              {formatRpShort(totals.netProfit)}
            </p>
            <div className="mt-1">
              <DeltaBadge pct={pctChange(totals.netProfit, previous?.netProfit)} />
            </div>
            <p className="mt-1 text-xs tabular-nums text-navy-600">
              Revenue {formatRpShort(totals.operatingRevenue)} − Cost Ops {formatRpShort(totals.totalOperatingCost)}
              {Math.abs(totals.nonOperatingCost) >= 1 ? ` − Non-Op ${formatRpShort(totals.nonOperatingCost)}` : ""}
            </p>
          </SkeuoCard>
        </button>

        <button type="button" onClick={() => onScopeChange("net_profit")} className="cursor-pointer text-left">
          <SkeuoCard className={cn("h-full transition-shadow hover:shadow-md", scope === "net_profit" && "ring-1 ring-navy-300")}>
            <div className="flex items-center gap-2">
              <IconTile icon={Scale} tone="blue" />
              <p className="text-sm font-medium text-navy-700">Margin Bersih</p>
            </div>
            <p className="mt-2 text-2xl font-semibold tabular-nums text-navy-900">
              {totals.netMarginPct === null ? "—" : formatPct(totals.netMarginPct)}
            </p>
            <p className="mt-1 text-xs tabular-nums text-navy-600">
              dari Total Operating Revenue ({formatRpShort(totals.operatingRevenue)})
            </p>
          </SkeuoCard>
        </button>

        <button type="button" onClick={() => onScopeChange("dept_profit")} className="cursor-pointer text-left">
          <SkeuoCard className={cn("h-full transition-shadow hover:shadow-md", scope === "dept_profit" && "ring-1 ring-navy-300")}>
            <div className="flex items-center gap-2">
              <IconTile icon={TrendingUp} tone={totals.departmentalProfit >= 0 ? "green" : "red"} />
              <p className="text-sm font-medium text-navy-700">Profit 3 Divisi (Sebelum Overhead)</p>
            </div>
            <p className={cn("mt-2 text-2xl font-semibold tabular-nums", totals.departmentalProfit >= 0 ? "text-naik" : "text-turun")}>
              {formatRpShort(totals.departmentalProfit)}
            </p>
            <div className="mt-1">
              <DeltaBadge pct={pctChange(totals.departmentalProfit, previous?.departmentalProfit)} />
            </div>
            <p className="mt-1 text-xs tabular-nums text-navy-600">
              Room {formatRpShort(divisions[0].profit)} + F&amp;B {formatRpShort(divisions[1].profit)} + Others{" "}
              {formatRpShort(divisions[2].profit)}
              {Math.abs(totals.unallocatedCogs) >= 1 ? ` − HPP Umum ${formatRpShort(totals.unallocatedCogs)}` : ""}
            </p>
          </SkeuoCard>
        </button>
      </div>

      {/* Tren Profit Bulanan */}
      <SkeuoCard className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-navy-900">Tren Profit Bulanan</h2>
            <p className="text-sm text-navy-600">
              {hasUnallocatedCogs
                ? "Profit 3 Divisi = Room + F&B + Others − HPP Umum; Laba / Rugi Bersih = Profit 3 Divisi + Other Income − Overhead − Non-Op (selisih Rp 0). Setiap batang menampilkan satu bulan penuh."
                : "Profit 3 Divisi = Room + F&B + Others; Laba / Rugi Bersih = Profit 3 Divisi + Other Income − Overhead − Non-Op (selisih Rp 0). Setiap batang menampilkan satu bulan penuh."}
            </p>
          </div>
          <div className="skeuo-inset flex flex-wrap gap-1 p-1">
            {(
              [
                { id: "net_profit", label: "Laba / Rugi Bersih" },
                { id: "dept_profit", label: "Profit 3 Divisi" },
                { id: "room", label: "Room" },
                { id: "fnb", label: "F&B" },
                { id: "others", label: "Others" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onScopeChange(opt.id)}
                aria-pressed={scope === opt.id}
                className={cn(
                  "rounded-full px-3 py-1 text-xs font-semibold sm:text-sm",
                  scope === opt.id ? "skeuo-pill-dark" : "text-navy-600 hover:text-navy-900",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-4">
          <SignedBarChart
            bars={profitBars}
            label="Tren profit bulanan"
            onBarClick={(b) => {
              if (b.range) onSelectPeriod?.(b.range.startDate, b.range.endDate);
            }}
          />
        </div>
      </SkeuoCard>

      <SkeuoCard className="p-5">
        <h2 className="text-lg font-semibold text-navy-900">Matriks Profit per Divisi dan Outlet</h2>
        <p className="mb-3 text-sm text-navy-600">
          Baris Total Divisi sudah memperhitungkan biaya bersama (F&amp;B Kitchen, F&amp;B Service, dan Pool Bar dept 23).
        </p>
        <DataTable
          rows={profitRows}
          rowKey={(r) => r.id}
          empty="Belum ada data profit."
          initialSort={{ key: "profit", dir: "desc" }}
          columns={[
            {
              key: "name",
              header: "Divisi / Outlet",
              sort: (r) => r.name,
              render: (r) => (
                <button
                  type="button"
                  onClick={() => (r.outletId ? onJump("revenue", r.divisionId, r.outletId) : onScopeChange(r.divisionId))}
                  className="cursor-pointer rounded px-0.5 text-left hover:underline focus:outline-none focus:ring-2 focus:ring-navy-700"
                >
                  <span className={cn("text-navy-900", r.group === "Divisi" ? "font-bold" : "font-medium")}>{r.name}</span>
                  <p className="text-xs text-navy-500">{r.note}</p>
                </button>
              ),
            },
            {
              key: "revenue",
              header: "Revenue",
              align: "right",
              sort: (r) => r.revenue,
              render: (r) => <span className="tabular-nums text-navy-800">{formatRp(r.revenue)}</span>,
            },
            {
              key: "cost",
              header: "Cost",
              align: "right",
              sort: (r) => r.cost,
              render: (r) => <span className="tabular-nums text-turun">{formatRp(r.cost)}</span>,
            },
            {
              key: "profit",
              header: "Profit",
              align: "right",
              sort: (r) => r.profit,
              render: (r) => (
                <span className={cn("font-semibold tabular-nums", r.profit >= 0 ? "text-naik" : "text-turun")}>
                  {formatRp(r.profit)}
                </span>
              ),
            },
            {
              key: "margin",
              header: "Margin",
              align: "right",
              sort: (r) => r.marginPct ?? -9999,
              render: (r) => (
                <span className="tabular-nums text-navy-700">{r.marginPct === null ? "—" : formatPct(r.marginPct)}</span>
              ),
            },
          ]}
        />
      </SkeuoCard>
    </div>
  );
}

/* =========================== TAB 4: COST =========================== */

function PnlCostTab({
  pnl,
  costScope,
  onCostScopeChange,
  onSelectPeriod,
}: {
  pnl: ExecutivePnlPayload;
  costScope: CostScopeId;
  onCostScopeChange: (next: CostScopeId) => void;
  onSelectPeriod?: (startDate: string, endDate: string) => void;
}) {
  const { totals, previous, divisions } = pnl;

  const hasUnallocatedCogs = useMemo(
    () =>
      Math.abs(totals.unallocatedCogs) >= 0.005 ||
      pnl.monthlySeries.some((m) => Math.abs(m.unallocatedCogs) >= 0.005),
    [pnl.monthlySeries, totals.unallocatedCogs],
  );

  const pickMonthlyCost = (m: ExecutivePnlMonthlyPoint): number => {
    if (costScope === "all") return round2(m.totalDeptCost + m.undistributedCost);
    if (costScope === "undistributed") return m.undistributedCost;
    if (costScope === "unallocated_cogs") return m.unallocatedCogs;
    if (costScope === "non_operating") return m.nonOperatingCost;
    return m.byDivision[costScope]?.cost ?? 0;
  };

  const costBars: SingleBar[] = pnl.monthlySeries.map((m, i) => {
    const val = pickMonthlyCost(m);
    const prevVal = i > 0 ? pickMonthlyCost(pnl.monthlySeries[i - 1]) : null;
    const chg = pctChange(val, prevVal);
    // Untuk biaya: turun = hijau (hemat), naik = merah (membengkak), belum tutup buku GL = abu-abu terang.
    const color = !m.isFinalGl ? LIGHT : chg === null ? INK : chg <= 0 ? UP : DOWN;
    const suffix =
      m.status === "gl_with_inv"
        ? " (jurnal GL & HPP, menunggu tutup buku)"
        : !m.isFinalGl && m.dataThrough
          ? ` (s.d. ${formatDateID(m.dataThrough)}, belum tutup buku GL)`
          : "";
    const chgStr = m.isFinalGl && chg !== null ? ` · ${chg >= 0 ? "naik" : "turun"} ${formatPct(Math.abs(chg))} dari bulan lalu` : "";
    return {
      key: m.month,
      label: m.label,
      value: val,
      color,
      detail: `${m.label}${suffix}: ${formatRp(val)}${chgStr}`,
      range: monthPeriodRange(m.month, m.dataThrough) ?? undefined,
    };
  });

  const filteredRows = useMemo(
    () =>
      pnl.costBreakdownRows.filter((r) => {
        if (costScope === "all") return r.divisionId !== "non_operating";
        if (costScope === "undistributed") return r.category === "Overhead Resor";
        if (costScope === "unallocated_cogs") return r.id === "other_unallocated_cogs";
        return r.divisionId === costScope;
      }),
    [pnl.costBreakdownRows, costScope],
  );

  const storeTransfers = useMemo(
    () => pnl.divisions.flatMap((d) => d.outlets).filter((o) => o.storeTransferAmount > 0),
    [pnl.divisions],
  );

  const costFilterOptions: { id: CostScopeId; label: string }[] = [
    { id: "all", label: "Semua Operasional" },
    { id: "room", label: "Room" },
    { id: "fnb", label: "F&B" },
    { id: "others", label: "Others" },
    { id: "undistributed", label: "Overhead" },
    ...(hasUnallocatedCogs ? [{ id: "unallocated_cogs" as const, label: "HPP Umum" }] : []),
    { id: "non_operating", label: "Non-Op & Depr" },
  ];

  return (
    <div className="space-y-4">
      <div className={cn("grid gap-3 sm:grid-cols-2", hasUnallocatedCogs ? "lg:grid-cols-6" : "lg:grid-cols-5")}>
        <button type="button" onClick={() => onCostScopeChange("all")} className="cursor-pointer text-left">
          <SkeuoCard className={cn("h-full transition-shadow hover:shadow-md", costScope === "all" && "ring-1 ring-navy-300")}>
            <div className="flex items-center gap-2">
              <IconTile icon={Receipt} tone="ember" />
              <p className="text-sm font-medium text-navy-700">Total Cost Operasional</p>
            </div>
            <p className="mt-2 text-2xl font-semibold tabular-nums text-navy-900">{formatRpShort(totals.totalOperatingCost)}</p>
            <div className="mt-1">
              <DeltaBadge pct={pctChange(totals.totalOperatingCost, previous?.totalOperatingCost)} invertColor />
            </div>
            <p className="mt-1 text-xs tabular-nums text-navy-600">
              {hasUnallocatedCogs ? "Room + F&B + Others + Overhead + HPP Umum" : "Room + F&B + Others + Overhead"}
              {Math.abs(totals.nonOperatingCost) >= 1
                ? ` · + Non-Op & Depr ${formatRpShort(totals.nonOperatingCost)} (Total biaya GL: ${formatRpShort(round2(totals.totalOperatingCost + totals.nonOperatingCost))})`
                : ""}
            </p>
          </SkeuoCard>
        </button>

        <button type="button" onClick={() => onCostScopeChange("room")} className="cursor-pointer text-left">
          <SkeuoCard className={cn("h-full transition-shadow hover:shadow-md", costScope === "room" && "ring-1 ring-navy-300")}>
            <p className="text-sm font-medium text-navy-700">Cost Room</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums text-navy-900">{formatRpShort(divisions[0].totalCost)}</p>
            <div className="mt-1">
              <DeltaBadge pct={pctChange(divisions[0].totalCost, previous?.byDivision.room.cost)} invertColor />
            </div>
            <p className="mt-1 text-xs text-navy-600">Front Office &amp; Housekeeping</p>
          </SkeuoCard>
        </button>

        <button type="button" onClick={() => onCostScopeChange("fnb")} className="cursor-pointer text-left">
          <SkeuoCard className={cn("h-full transition-shadow hover:shadow-md", costScope === "fnb" && "ring-1 ring-navy-300")}>
            <p className="text-sm font-medium text-navy-700">Cost F&amp;B</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums text-turun">{formatRpShort(divisions[1].totalCost)}</p>
            <div className="mt-1">
              <DeltaBadge pct={pctChange(divisions[1].totalCost, previous?.byDivision.fnb.cost)} invertColor />
            </div>
            <p className="mt-1 text-xs text-navy-600">HPP bahan, Kitchen, Service, Bar &amp; Outlet</p>
          </SkeuoCard>
        </button>

        <button type="button" onClick={() => onCostScopeChange("others")} className="cursor-pointer text-left">
          <SkeuoCard className={cn("h-full transition-shadow hover:shadow-md", costScope === "others" && "ring-1 ring-navy-300")}>
            <p className="text-sm font-medium text-navy-700">Cost Others</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums text-navy-900">{formatRpShort(divisions[2].totalCost)}</p>
            <div className="mt-1">
              <DeltaBadge pct={pctChange(divisions[2].totalCost, previous?.byDivision.others.cost)} invertColor />
            </div>
            <p className="mt-1 text-xs text-navy-600">Spa, Watersport, S&amp;R, Laundry</p>
          </SkeuoCard>
        </button>

        <button type="button" onClick={() => onCostScopeChange("undistributed")} className="cursor-pointer text-left">
          <SkeuoCard className={cn("h-full transition-shadow hover:shadow-md", costScope === "undistributed" && "ring-1 ring-navy-300")}>
            <p className="text-sm font-medium text-navy-700">Overhead Resor</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums text-navy-900">{formatRpShort(totals.undistributedCost)}</p>
            <div className="mt-1">
              <DeltaBadge pct={pctChange(totals.undistributedCost, previous?.undistributedCost)} invertColor />
            </div>
            <p className="mt-1 text-xs text-navy-600">A&amp;G, HRD, S&amp;M, Engineering</p>
          </SkeuoCard>
        </button>

        {hasUnallocatedCogs && (
          <button type="button" onClick={() => onCostScopeChange("unallocated_cogs")} className="cursor-pointer text-left">
            <SkeuoCard className={cn("h-full transition-shadow hover:shadow-md", costScope === "unallocated_cogs" && "ring-1 ring-navy-300")}>
              <p className="text-sm font-medium text-navy-700">HPP Umum</p>
              <p className="mt-2 text-2xl font-semibold tabular-nums text-navy-900">
                {formatRpShort(totals.unallocatedCogs)}
              </p>
              <p className="mt-1 text-xs text-navy-600">COGS non-divisi (di luar Room, F&amp;B, Others)</p>
            </SkeuoCard>
          </button>
        )}
      </div>

      {/* Tren Cost Bulanan */}
      <SkeuoCard className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-navy-900">Tren Cost Bulanan</h2>
            <p className="text-sm text-navy-600">
              {hasUnallocatedCogs
                ? "Semua Operasional = Room + F&B + Others + Overhead + HPP Umum (selisih Rp 0; Non-Op & Depr di luar Operasional)."
                : "Semua Operasional = Room + F&B + Others + Overhead (selisih Rp 0; Non-Op & Depr di luar Operasional)."}{" "}
              Setiap batang menampilkan satu bulan penuh, sedangkan kartu di atas mengikuti rentang tanggal filter.
            </p>
          </div>
          <div className="skeuo-inset flex flex-wrap gap-1 p-1">
            {costFilterOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onCostScopeChange(opt.id)}
                aria-pressed={costScope === opt.id}
                className={cn(
                  "rounded-full px-3 py-1 text-xs font-semibold sm:text-sm",
                  costScope === opt.id ? "skeuo-pill-dark" : "text-navy-600 hover:text-navy-900",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-4">
          <SkeuoBarChart
            bars={costBars}
            label="Tren biaya bulanan"
            onBarClick={(b) => {
              if (b.range) onSelectPeriod?.(b.range.startDate, b.range.endDate);
            }}
            legend={[
              { color: INK, text: "bulan pertama" },
              { color: UP, text: "turun (hemat)" },
              { color: DOWN, text: "naik dari bulan lalu" },
              { color: LIGHT, text: "belum tutup buku GL" },
            ]}
          />
        </div>
      </SkeuoCard>

      {/* Rincian Overhead Resor (4 departemen tidak terdistribusi) */}
      <SkeuoCard className="p-5">
        <h2 className="text-lg font-semibold text-navy-900">Overhead Resor (Tidak Terdistribusi ke Outlet)</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {pnl.undistributed.map((u) => (
            <button
              key={u.id}
              type="button"
              onClick={() => onCostScopeChange("undistributed")}
              className="skeuo-inset cursor-pointer p-3.5 text-left transition-colors hover:bg-cream-200/70"
            >
              <p className="text-sm font-semibold text-navy-800">{u.name}</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-navy-900">{formatRpShort(u.amount)}</p>
              <p className="mt-0.5 text-xs tabular-nums text-navy-600">
                {formatRp(u.amount)} · {u.pctOfRevenue === null ? "—" : `${formatPct(u.pctOfRevenue)} rev`}
              </p>
            </button>
          ))}
        </div>
      </SkeuoCard>

      {/* Referensi Transfer Gudang per Outlet (d'Bar, DBC, Sunset Grill, dll) bila bulan terbuka */}
      {storeTransfers.length > 0 && (
        <SkeuoCard className="p-5">
          <h2 className="text-lg font-semibold text-navy-900">Referensi Transfer Gudang ke Outlet (Bulan Terbuka)</h2>
          <p className="text-sm text-navy-600">
            Menunjukkan distribusi fisik stok dari gudang utama ke gudang masing-masing outlet (terpisah untuk d&apos;Bar, Dragon Beach Club, dan Sunset Grill; tidak dihitung ganda terhadap HPP).
          </p>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {storeTransfers.map((o) => (
              <div key={o.id} className="rounded-xl border border-cream-300 bg-white/75 px-3.5 py-2.5">
                <p className="text-sm font-semibold text-navy-900">{o.name}</p>
                <p className="mt-0.5 text-lg font-bold tabular-nums text-navy-900">{formatRp(o.storeTransferAmount)}</p>
              </div>
            ))}
          </div>
        </SkeuoCard>
      )}

      {/* Tabel Rincian Biaya */}
      <SkeuoCard className="p-5">
        <h2 className="text-lg font-semibold text-navy-900">Rincian Biaya per Divisi dan Sumber Jurnal</h2>
        <p className="mb-3 text-sm text-navy-600">
          Setiap pos menandai sumber datanya agar Direksi dan GM mengetahui mana angka tutup buku GL dan mana angka live harian.
        </p>
        <DataTable
          rows={filteredRows}
          rowKey={(r) => r.id}
          empty="Belum ada pos biaya pada filter ini."
          initialSort={{ key: "amount", dir: "desc" }}
          columns={[
            {
              key: "outletOrDept",
              header: "Pos Biaya / Departemen",
              sort: (r) => r.outletOrDept,
              render: (r) => (
                <div>
                  <span className="font-semibold text-navy-900">{r.outletOrDept}</span>
                  <span className="ml-2 text-xs text-navy-500">{r.division}</span>
                  {r.note && <p className="text-xs text-navy-600">{r.note}</p>}
                </div>
              ),
            },
            {
              key: "category",
              header: "Kategori",
              sort: (r) => r.category,
              render: (r) => <span className="text-sm text-navy-700">{r.category}</span>,
            },
            {
              key: "source",
              header: "Sumber",
              sort: (r) => r.sourceTag,
              render: (r) => <SourceTagPill tag={r.sourceTag} />,
            },
            {
              key: "amount",
              header: "Nominal",
              align: "right",
              sort: (r) => r.amount,
              render: (r) => <span className="font-semibold tabular-nums text-navy-900">{formatRp(r.amount)}</span>,
            },
            {
              key: "pct",
              header: "% Rev",
              align: "right",
              sort: (r) => r.pctOfRevenue ?? -9999,
              render: (r) => (
                <span className="tabular-nums text-navy-700">{r.pctOfRevenue === null ? "—" : formatPct(r.pctOfRevenue)}</span>
              ),
            },
          ]}
        />
      </SkeuoCard>
    </div>
  );
}
