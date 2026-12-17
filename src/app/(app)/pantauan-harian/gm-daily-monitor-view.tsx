"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BedDouble,
  Building2,
  Check,
  CheckCircle2,
  ChefHat,
  ClipboardList,
  Clock,
  Copy,
  ExternalLink,
  FileSpreadsheet,
  MessageSquare,
  Package,
  ShoppingCart,
  Star,
  Wrench,
  XCircle,
} from "lucide-react";
import { PageHeader, PillLink } from "@/components/skeuo/ui";
import {
  formatTanggal,
  MY_MATERIAL_REQUESTS_HREF,
  MY_WORK_ORDERS_HREF,
} from "@/lib/engineering/model";
import { formatDateID, formatDateTimeWIB } from "@/lib/format-date";
import type { GmDailyMonitorData } from "@/lib/gm/daily-monitor";
import { cn } from "@/lib/utils";

type ActionTabId = "pak-trian" | "purchasing" | "departments";
type FocusCardId = "cogs" | "dml" | "stock" | "wo";

const MAX_DISPLAY_MISSING_MENUS = 25;
const MAX_DISPLAY_OBSOLETE = 25;
const MAX_DISPLAY_STOCK_DIFF = 25;
const MAX_DISPLAY_OUTSIDE_DML = 20;
const MAX_DISPLAY_MRS = 10;

function fmtNum(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  return value.toLocaleString("id-ID", { maximumFractionDigits: 2 });
}

function copyTextFallback(text: string): boolean {
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

export function GmDailyMonitorView({ data }: { data: GmDailyMonitorData }) {
  const [activeTab, setActiveTab] = useState<ActionTabId>("pak-trian");
  const [focusedCard, setFocusedCard] = useState<FocusCardId>("cogs");
  const [dmlOutletFilter, setDmlOutletFilter] = useState<string>("all");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actionListRef = useRef<HTMLElement | null>(null);
  const woSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const unpurchasedOutlets = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of data.purchasing.unpurchasedItems) {
      for (const outlet of item.outlets) {
        counts.set(outlet, (counts.get(outlet) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([outlet, count]) => ({ outlet, count }))
      .sort((a, b) => b.count - a.count || a.outlet.localeCompare(b.outlet, "id"));
  }, [data.purchasing.unpurchasedItems]);

  const effectiveDmlOutlet =
    dmlOutletFilter === "all" || unpurchasedOutlets.some((o) => o.outlet === dmlOutletFilter)
      ? dmlOutletFilter
      : "all";

  const filteredUnpurchased = useMemo(() => {
    if (effectiveDmlOutlet === "all") return data.purchasing.unpurchasedItems;
    return data.purchasing.unpurchasedItems.filter((it) => it.outlets.includes(effectiveDmlOutlet));
  }, [data.purchasing.unpurchasedItems, effectiveDmlOutlet]);

  const activeWaText = useMemo(() => {
    if (activeTab === "pak-trian") return data.waTexts.pakTrian;
    if (activeTab === "purchasing") {
      if (effectiveDmlOutlet !== "all" && data.waTexts.purchasingByOutlet[effectiveDmlOutlet]) {
        return data.waTexts.purchasingByOutlet[effectiveDmlOutlet];
      }
      return data.waTexts.purchasing;
    }
    return data.waTexts.departments;
  }, [activeTab, data.waTexts, effectiveDmlOutlet]);

  const activeWaKey = activeTab === "purchasing" ? `purchasing:${effectiveDmlOutlet}` : activeTab;

  const jumpToTab = (tab: ActionTabId, card: FocusCardId, scrollTarget: "top" | "wo" = "top") => {
    setActiveTab(tab);
    setFocusedCard(card);
    const reducedMotion =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const node = scrollTarget === "wo" ? (woSectionRef.current ?? actionListRef.current) : actionListRef.current;
        node?.scrollIntoView({ behavior, block: "start" });
      });
    });
  };

  const handleCopyWa = async () => {
    setCopyError(null);
    let ok = false;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(activeWaText);
        ok = true;
      } else {
        ok = copyTextFallback(activeWaText);
      }
    } catch {
      ok = copyTextFallback(activeWaText);
    }

    if (ok) {
      setCopiedKey(activeWaKey);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey(null), 2500);
    } else {
      setCopyError("Gagal menyalin teks secara otomatis. Coba ulangi klik tombol salin.");
    }
  };

  const pakTrianBadgeCount = data.pakTrian.totalCogsIssues + data.pakTrian.vhpDiffCount;
  const purchasingBadgeCount = data.purchasing.unpurchasedCount + data.purchasing.outsideDmlCount;
  const departmentsBadgeCount =
    data.departments.totalNegativeItems +
    data.departments.staleManualInputCount +
    data.departments.woAttentionCount;

  const vhpBadgeStyles =
    data.vhpSync.badgeTone === "ok"
      ? {
          pill: "bg-emerald-100 text-emerald-900",
          Icon: CheckCircle2,
        }
      : data.vhpSync.badgeTone === "late"
        ? {
            pill: "bg-amber-100 text-amber-950",
            Icon: Clock,
          }
        : {
            pill: "bg-ember-100 text-ember-700",
            Icon: XCircle,
          };
  const VhpStatusIcon = vhpBadgeStyles.Icon;

  return (
    <div className="w-full space-y-5">
      <PageHeader
        title="Pantauan Harian"
        subtitle={`${formatTanggal(data.todayIso, "long")} (WIB) · Ringkasan hal yang perlu ditindaklanjuti hari ini di seluruh departemen.`}
      />

      {data.warnings.length > 0 && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          <p className="font-semibold">Sebagian sumber pantauan belum berhasil dimuat:</p>
          <ul className="mt-1 list-disc pl-5">
            {data.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Blok 1 — Strip Status Data Hari Ini */}
      <section
        aria-label="Status data hari ini"
        className="skeuo-card flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 md:px-5"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold",
              vhpBadgeStyles.pill,
            )}
          >
            <VhpStatusIcon className="h-4 w-4 shrink-0" aria-hidden />
            {`Tarik Data VHP: ${data.vhpSync.badgeLabel}`}
          </span>
          <span className="text-sm text-navy-700">
            {data.vhpSync.lastSyncedAt
              ? `Terakhir masuk ${formatDateTimeWIB(data.vhpSync.lastSyncedAt)}`
              : "Belum tersambung"}
            {data.vhpSync.latestAuditDate
              ? ` · Data sampai ${formatTanggal(data.vhpSync.latestAuditDate, "short")}`
              : ""}
          </span>
        </div>

        <div className="flex items-center gap-2 text-sm font-semibold text-navy-800">
          <BedDouble className="h-4 w-4 shrink-0 text-navy-600" aria-hidden />
          {data.vhpSync.occupancy ? (
            <span className="tabular-nums">
              {`Kamar terisi: ${data.vhpSync.occupancy.inHouse} dari ${data.vhpSync.occupancy.sleepingRooms} kamar`}
              {data.vhpSync.occupancy.occupancyPct !== null
                ? ` (${data.vhpSync.occupancy.occupancyPct}%)`
                : ""}
              {data.vhpSync.occupancy.reservedFuture > 0
                ? ` · ${data.vhpSync.occupancy.reservedFuture} reservasi mendatang`
                : ""}
            </span>
          ) : (
            <span className="text-navy-500">Kamar terisi: Belum ada data</span>
          )}
        </div>
      </section>

      {/* Blok 2 — 4 Kartu Fokus Tindak Lanjut */}
      <section aria-label="Fokus tindak lanjut hari ini" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <FocusSummaryCard
          title="COGS & Resep Belum Lengkap"
          icon={ChefHat}
          value={data.pakTrian.totalCogsIssues.toLocaleString("id-ID")}
          valueSuffix="temuan"
          detail={`${data.pakTrian.missingRecipeCount} menu tanpa resep · ${data.pakTrian.obsoleteIngredientCount} kode lama · ${data.pakTrian.tempCodeCount} kode sementara`}
          tone={data.pakTrian.totalCogsIssues > 0 ? "warn" : "ok"}
          active={focusedCard === "cogs"}
          onClick={() => jumpToTab("pak-trian", "cogs")}
        />

        <FocusSummaryCard
          title="DML Belum Dibeli"
          icon={ShoppingCart}
          value={
            data.purchasing.hasActiveSheet
              ? `${data.purchasing.unpurchasedCount.toLocaleString("id-ID")}`
              : "Belum ada data"
          }
          valueSuffix={data.purchasing.hasActiveSheet ? "barang belum dibeli" : undefined}
          detail={
            data.purchasing.hasActiveSheet
              ? `Realisasi ${data.purchasing.fulfillmentRatePct ?? 0}% · ${data.purchasing.outsideDmlCount} di luar DML · DML ${formatTanggal(data.purchasing.listDate, "short")}`
              : "Belum ada lembar DML aktif"
          }
          tone={
            !data.purchasing.hasActiveSheet
              ? "neutral"
              : data.purchasing.unpurchasedCount > 0
                ? "warn"
                : "ok"
          }
          active={focusedCard === "dml"}
          onClick={() => jumpToTab("purchasing", "dml")}
        />

        <FocusSummaryCard
          title="Stok Minus & Selisih VHP"
          icon={Package}
          value={data.departments.totalNegativeItems.toLocaleString("id-ID")}
          valueSuffix="barang minus"
          detail={`di ${data.departments.affectedDepartmentCount} departemen · ${data.pakTrian.vhpDiffCount} selisih transfer VHP`}
          tone={
            data.departments.totalNegativeItems > 0 || data.pakTrian.vhpDiffCount > 0 ? "danger" : "ok"
          }
          active={focusedCard === "stock"}
          onClick={() =>
            jumpToTab(
              data.departments.totalNegativeItems > 0 || data.pakTrian.vhpDiffCount === 0
                ? "departments"
                : "pak-trian",
              "stock",
            )
          }
        />

        <FocusSummaryCard
          title="WO & MR Perlu Perhatian"
          icon={Wrench}
          value={data.departments.woAttentionCount.toLocaleString("id-ID")}
          valueSuffix="WO"
          detail={`${data.departments.woOverdueCount} terlambat · ${data.departments.woUrgentCount} urgent · ${data.departments.recentMrCount} MR terbaru`}
          tone={
            data.departments.woOverdueCount > 0 || data.departments.woUrgentCount > 0
              ? "danger"
              : data.departments.woAttentionCount > 0
                ? "warn"
                : "ok"
          }
          active={focusedCard === "wo"}
          onClick={() => jumpToTab("departments", "wo", "wo")}
        />
      </section>

      {/* Blok 3 — Daftar Siap Tindak Lanjut per Penanggung Jawab */}
      <section
        id="daftar-tindak-lanjut"
        ref={actionListRef}
        aria-label="Daftar tindak lanjut per penanggung jawab"
        className="skeuo-card scroll-mt-4 p-4 md:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cream-300 pb-4">
          <div
            role="tablist"
            aria-label="Penanggung jawab tindak lanjut"
            className="flex flex-wrap gap-2"
          >
            <TabButton
              id="tab-pak-trian"
              panelId="panel-pak-trian"
              active={activeTab === "pak-trian"}
              label="Ke Pak Trian (VHP)"
              count={pakTrianBadgeCount}
              onClick={() => {
                setActiveTab("pak-trian");
                setFocusedCard("cogs");
              }}
            />
            <TabButton
              id="tab-purchasing"
              panelId="panel-purchasing"
              active={activeTab === "purchasing"}
              label="Ke Pembelian & Gudang"
              count={purchasingBadgeCount}
              onClick={() => {
                setActiveTab("purchasing");
                setFocusedCard("dml");
              }}
            />
            <TabButton
              id="tab-departments"
              panelId="panel-departments"
              active={activeTab === "departments"}
              label="Ke Kepala Departemen & Engineering"
              count={departmentsBadgeCount}
              onClick={() => {
                setActiveTab("departments");
                setFocusedCard("stock");
              }}
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyWa}
              className="skeuo-pill-dark inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold hover:brightness-110"
            >
              {copiedKey === activeWaKey ? (
                <>
                  <Check className="h-4 w-4 text-lemon" aria-hidden />
                  <span>Tersalin untuk WA</span>
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" aria-hidden />
                  <span>
                    {activeTab === "purchasing" && effectiveDmlOutlet !== "all"
                      ? `Salin untuk WA (${effectiveDmlOutlet})`
                      : "Salin untuk WA"}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>

        <span className="sr-only" aria-live="polite">
          {copiedKey === activeWaKey ? "Daftar tindak lanjut berhasil disalin untuk WhatsApp." : ""}
        </span>
        {copyError && (
          <p role="alert" className="mt-3 rounded-xl bg-ember-50 px-3.5 py-2 text-sm font-medium text-ember-700">
            {copyError}
          </p>
        )}

        {/* TAB 1: KE PAK TRIAN (VHP) */}
        {activeTab === "pak-trian" && (
          <div id="panel-pak-trian" role="tabpanel" aria-labelledby="tab-pak-trian" className="mt-5 space-y-6">
            {/* 1A: Menu Belum Ada Resep */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-bold text-navy-900">
                    {`Menu Belum Ada Resep (${data.pakTrian.missingRecipeCount})`}
                  </h2>
                  <p className="text-sm text-navy-600">
                    Menu yang sudah terjual bulan ini di kasir tetapi resepnya belum terdaftar atau masih kosong di VHP.
                  </p>
                </div>
                <Link
                  href="/data-sheets?tab=check-cogs"
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3.5 text-sm font-semibold text-navy-800 hover:bg-cream-100"
                >
                  Lihat di Check COGS
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>

              {data.pakTrian.missingMenus.length === 0 ? (
                <CalmEmpty text="Semua menu yang terjual bulan ini sudah memiliki resep di VHP." />
              ) : (
                <>
                  {/* Ponsel */}
                  <ul className="space-y-2.5 sm:hidden">
                    {data.pakTrian.missingMenus.slice(0, MAX_DISPLAY_MISSING_MENUS).map((m) => (
                      <li
                        key={`${m.deptNo}:${m.artNo}`}
                        className="rounded-xl border border-cream-200 bg-white p-3.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-bold text-navy-600">{m.outletName}</span>
                          <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-950">
                            {`${fmtNum(m.qtySold)} porsi`}
                          </span>
                        </div>
                        <p className="mt-1 text-sm font-semibold text-navy-900">{m.itemName}</p>
                        <p className="mt-1 text-xs text-navy-600">
                          {`No. menu #${m.artNo} · ${m.reasonLabel}`}
                        </p>
                      </li>
                    ))}
                  </ul>
                  {/* Desktop */}
                  <div className="hidden overflow-x-auto rounded-xl border border-cream-200 bg-white sm:block">
                    <table className="table-compact w-full text-left text-sm">
                      <thead>
                        <tr>
                          <th>Outlet</th>
                          <th>Nama Menu</th>
                          <th className="text-right">Terjual</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.pakTrian.missingMenus.slice(0, MAX_DISPLAY_MISSING_MENUS).map((m) => (
                          <tr key={`${m.deptNo}:${m.artNo}`}>
                            <td className="font-semibold text-navy-900">{m.outletName}</td>
                            <td>
                              <span className="font-semibold text-navy-900">{m.itemName}</span>
                              <span className="ml-2 text-xs tabular-nums text-navy-500">{`#${m.artNo}`}</span>
                              {m.subgroupName && (
                                <span className="block text-xs text-navy-500">{m.subgroupName}</span>
                              )}
                            </td>
                            <td className="text-right font-bold tabular-nums text-amber-900">
                              {`${fmtNum(m.qtySold)} porsi`}
                            </td>
                            <td>
                              <span
                                className={cn(
                                  "inline-block rounded-full px-2.5 py-0.5 text-xs font-bold",
                                  m.reason === "missing_recipe"
                                    ? "bg-amber-100 text-amber-950"
                                    : "bg-ember-100 text-ember-700",
                                )}
                              >
                                {m.reasonLabel}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {data.pakTrian.missingMenus.length > MAX_DISPLAY_MISSING_MENUS && (
                    <p className="text-sm text-navy-600">
                      {`Menampilkan ${MAX_DISPLAY_MISSING_MENUS} dari ${data.pakTrian.missingMenus.length} menu. `}
                      <Link
                        href="/data-sheets?tab=check-cogs"
                        className="font-semibold text-navy-900 underline underline-offset-4"
                      >
                        Lihat semua di Check COGS
                      </Link>
                    </p>
                  )}
                </>
              )}
            </div>

            {/* 1B: Bahan Resep Kode Lama */}
            <div className="space-y-3 border-t border-cream-200 pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-bold text-navy-900">
                    {`Bahan Resep Kode Lama (${data.pakTrian.obsoleteIngredientCount})`}
                  </h2>
                  <p className="text-sm text-navy-600">
                    Bahan terpakai di resep penjualan tetapi stoknya 0 di seluruh gudang VHP. Prioritaskan kode Minuman dan kode nonaktif (xxx).
                  </p>
                </div>
                <Link
                  href="/data-sheets?tab=check-cogs"
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3.5 text-sm font-semibold text-navy-800 hover:bg-cream-100"
                >
                  Lihat semua di Check COGS
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>

              {data.pakTrian.obsoleteIngredients.length === 0 ? (
                <CalmEmpty text="Tidak ada bahan resep berkode lama pada bulan ini." />
              ) : (
                <>
                  <ul className="space-y-2.5 sm:hidden">
                    {data.pakTrian.obsoleteIngredients.slice(0, MAX_DISPLAY_OBSOLETE).map((item) => (
                      <li key={item.id} className="rounded-xl border border-cream-200 bg-white p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-bold tabular-nums text-navy-600">{item.itemCode}</span>
                          <ObsoleteKindPill kind={item.priorityKind} label={item.priorityLabel} />
                        </div>
                        <p className="mt-1 text-sm font-semibold text-navy-900">{item.itemName}</p>
                        {item.outlets.length > 0 && (
                          <p className="mt-0.5 text-xs text-navy-600">{`Outlet: ${item.outlets.join(", ")}`}</p>
                        )}
                        {item.menuNames.length > 0 && (
                          <p className="mt-0.5 text-xs text-navy-500">{`Menu: ${item.menuNames.join(", ")}`}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                  <div className="hidden overflow-x-auto rounded-xl border border-cream-200 bg-white sm:block">
                    <table className="table-compact w-full text-left text-sm">
                      <thead>
                        <tr>
                          <th>Kode</th>
                          <th>Nama Bahan</th>
                          <th>Prioritas</th>
                          <th>Outlet &amp; Menu</th>
                          <th className="text-right">Terpakai</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.pakTrian.obsoleteIngredients.slice(0, MAX_DISPLAY_OBSOLETE).map((item) => (
                          <tr key={item.id}>
                            <td className="font-semibold tabular-nums text-navy-700">{item.itemCode}</td>
                            <td className="font-semibold text-navy-900">{item.itemName}</td>
                            <td>
                              <ObsoleteKindPill kind={item.priorityKind} label={item.priorityLabel} />
                            </td>
                            <td className="text-xs text-navy-700">
                              <span>{item.outlets.length > 0 ? item.outlets.join(", ") : "-"}</span>
                              {item.menuNames.length > 0 && (
                                <span className="block text-navy-500">{item.menuNames.join(", ")}</span>
                              )}
                            </td>
                            <td className="text-right font-semibold tabular-nums text-navy-800">
                              {item.qtyUsed !== null
                                ? `${fmtNum(item.qtyUsed)}${item.unit ? ` ${item.unit}` : ""}`
                                : "-"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {data.pakTrian.obsoleteIngredientCount > MAX_DISPLAY_OBSOLETE && (
                    <p className="text-sm text-navy-600">
                      {`Menampilkan ${MAX_DISPLAY_OBSOLETE} teratas dari ${data.pakTrian.obsoleteIngredientCount} bahan. `}
                      <Link
                        href="/data-sheets?tab=check-cogs"
                        className="font-semibold text-navy-900 underline underline-offset-4"
                      >
                        Lihat semua di Check COGS
                      </Link>
                    </p>
                  )}
                </>
              )}

              {data.pakTrian.tempCodeCount > 0 && (
                <div className="rounded-xl border border-cream-300 bg-cream-100/80 px-4 py-3 text-sm text-navy-800">
                  <span className="font-semibold">
                    {`Barang berkode sementara: ${data.pakTrian.tempCodeCount} barang `}
                  </span>
                  belum dipadankan ke nomor artikel resmi Master Barang VHP.{" "}
                  <Link
                    href="/data-sheets?tab=check-cogs"
                    className="font-semibold text-navy-900 underline underline-offset-4"
                  >
                    Buka daftar di Check COGS
                  </Link>
                </div>
              )}
            </div>

            {/* 1C: Selisih Transfer/Stok VHP + Outgoing tgl 1-8 */}
            <div className="space-y-3 border-t border-cream-200 pt-5">
              <div>
                <h2 className="text-lg font-bold text-navy-900">
                  {`Selisih Transfer & Stok VHP (${data.pakTrian.vhpDiffCount})`}
                </h2>
                <p className="text-sm text-navy-600">
                  Perbedaan catatan transfer atau stok antara aplikasi Daily Inventory dengan data VHP, termasuk Outgoing manual bulan berjalan yang belum diinput di VHP.
                </p>
              </div>

              {data.pakTrian.vhpDiffCount === 0 ? (
                <CalmEmpty text="Tidak ada selisih transfer atau stok VHP yang perlu ditindaklanjuti." />
              ) : (
                <div className="space-y-4">
                  {data.pakTrian.outgoingDiscrepancies.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-sm font-bold text-navy-800">
                        {`Outgoing Manual Belum Masuk VHP (${data.pakTrian.outgoingDiscrepancies.length})`}
                      </h3>
                      <div className="overflow-x-auto rounded-xl border border-cream-200 bg-white">
                        <table className="table-compact w-full text-left text-sm">
                          <thead>
                            <tr>
                              <th>Tanggal</th>
                              <th>Penginput</th>
                              <th>Dari → Ke</th>
                              <th>Barang</th>
                              <th className="text-right">Qty Manual</th>
                              <th>Keterangan</th>
                            </tr>
                          </thead>
                          <tbody>
                            {data.pakTrian.outgoingDiscrepancies.slice(0, MAX_DISPLAY_STOCK_DIFF).map((row) => (
                              <tr key={row.key}>
                                <td className="whitespace-nowrap tabular-nums">{formatDateID(row.transferDate)}</td>
                                <td className="whitespace-nowrap font-bold text-navy-900">{row.actorLabel}</td>
                                <td className="font-semibold text-navy-900">
                                  {`${row.fromStoreLabel} → ${row.toStoreLabel}`}
                                </td>
                                <td>
                                  <span className="font-semibold text-navy-900">{row.itemName}</span>
                                  <span className="ml-1.5 text-xs tabular-nums text-navy-500">{row.itemCode}</span>
                                </td>
                                <td className="text-right tabular-nums">
                                  {`${fmtNum(row.manualQty)}${row.unit ? ` ${row.unit}` : ""}`}
                                </td>
                                <td className="text-xs font-semibold text-amber-900">
                                  {row.kind === "qty_mismatch"
                                    ? `${row.kindLabel} (VHP ${fmtNum(row.vhpQty)}${row.unit ? ` ${row.unit}` : ""})`
                                    : row.kindLabel}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {data.pakTrian.vhpStockDifferences.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-sm font-bold text-navy-800">
                        {`Selisih Audit Stok & Transfer (${data.pakTrian.vhpStockDifferences.length})`}
                      </h3>
                      <div className="overflow-x-auto rounded-xl border border-cream-200 bg-white">
                        <table className="table-compact w-full text-left text-sm">
                          <thead>
                            <tr>
                              <th>Departemen</th>
                              <th>Barang</th>
                              <th>Jenis Selisih</th>
                              <th className="text-right">Aplikasi</th>
                              <th className="text-right">VHP</th>
                              <th className="text-right">Selisih</th>
                            </tr>
                          </thead>
                          <tbody>
                            {data.pakTrian.vhpStockDifferences.slice(0, MAX_DISPLAY_STOCK_DIFF).map((row) => (
                              <tr key={row.id}>
                                <td className="font-semibold text-navy-900">
                                  <Link
                                    href={`/data-sheets?tab=${row.store}`}
                                    className="underline decoration-cream-400 underline-offset-4 hover:text-navy-700"
                                  >
                                    {row.storeLabel}
                                  </Link>
                                </td>
                                <td>
                                  <span className="font-semibold text-navy-900">
                                    {row.itemName ?? row.itemCode ?? "-"}
                                  </span>
                                  {row.itemCode && row.itemName && (
                                    <span className="ml-1.5 text-xs tabular-nums text-navy-500">{row.itemCode}</span>
                                  )}
                                </td>
                                <td>
                                  <span
                                    className={cn(
                                      "inline-block rounded-full px-2.5 py-0.5 text-xs font-bold",
                                      row.severity === "error"
                                        ? "bg-ember-100 text-ember-700"
                                        : "bg-amber-100 text-amber-950",
                                    )}
                                  >
                                    {row.categoryLabel}
                                  </span>
                                </td>
                                <td className="text-right tabular-nums">{fmtNum(row.appQty)}</td>
                                <td className="text-right tabular-nums">{fmtNum(row.vhpQty)}</td>
                                <td className="text-right font-bold tabular-nums text-ember-700">
                                  {row.deltaQty !== null && row.deltaQty > 0
                                    ? `+${fmtNum(row.deltaQty)}`
                                    : fmtNum(row.deltaQty)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {data.pakTrian.vhpStockDifferences.length > MAX_DISPLAY_STOCK_DIFF && (
                        <p className="text-sm text-navy-600">
                          {`Menampilkan ${MAX_DISPLAY_STOCK_DIFF} teratas dari ${data.pakTrian.vhpStockDifferences.length} selisih stok.`}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: KE PEMBELIAN & GUDANG */}
        {activeTab === "purchasing" && (
          <div id="panel-purchasing" role="tabpanel" aria-labelledby="tab-purchasing" className="mt-5 space-y-6">
            {!data.purchasing.hasActiveSheet ? (
              <div className="space-y-3">
                <CalmEmpty text="Belum ada lembar DML aktif sejak 13 Desember 2026 untuk dipantau." />
                <Link
                  href="/data-sheets?tab=dml"
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-4 text-sm font-semibold text-navy-800 hover:bg-cream-100"
                >
                  Buka halaman DML
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>
            ) : (
              <>
                {/* 2A: Progres DML Terbaru per Outlet */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-lg font-bold text-navy-900">
                        {`Progres DML ${formatTanggal(data.purchasing.listDate, "long")} per Outlet`}
                      </h2>
                      <p className="text-sm text-navy-600">
                        {data.purchasing.windowStart && data.purchasing.windowEnd
                          ? `Dicocokkan dengan pembelian VHP ${formatDateID(data.purchasing.windowStart)} s.d. ${formatDateID(data.purchasing.windowEnd)}.`
                          : "Ringkasan realisasi permintaan barang tiap outlet."}
                      </p>
                    </div>
                    <Link
                      href="/data-sheets?tab=dml"
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3.5 text-sm font-semibold text-navy-800 hover:bg-cream-100"
                    >
                      Buka DML lengkap
                      <ArrowRight className="h-4 w-4" aria-hidden />
                    </Link>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-cream-200 bg-white">
                    <table className="table-compact w-full text-left text-sm">
                      <thead>
                        <tr>
                          <th>Outlet</th>
                          <th className="text-right">Diminta</th>
                          <th className="text-right">Sudah Dibeli</th>
                          <th className="text-right">Belum Dibeli</th>
                          <th className="w-40">Realisasi</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.purchasing.outlets.map((row) => {
                          const pct = row.fulfillmentPct ?? 0;
                          return (
                            <tr key={row.outlet}>
                              <td className="font-semibold text-navy-900">
                                {row.unpurchasedCount > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => setDmlOutletFilter(row.outlet)}
                                    className="text-left underline decoration-cream-400 underline-offset-4 hover:text-navy-700"
                                  >
                                    {row.outlet}
                                  </button>
                                ) : (
                                  row.outlet
                                )}
                              </td>
                              <td className="text-right tabular-nums">{row.requestedCount}</td>
                              <td className="text-right font-semibold tabular-nums text-emerald-800">
                                {row.purchasedCount}
                              </td>
                              <td
                                className={cn(
                                  "text-right font-bold tabular-nums",
                                  row.unpurchasedCount > 0 ? "text-amber-900" : "text-navy-500",
                                )}
                              >
                                {row.unpurchasedCount}
                              </td>
                              <td>
                                <div className="flex items-center gap-2">
                                  <div className="skeuo-track h-2 flex-1 overflow-hidden">
                                    <div
                                      className="h-full rounded-full bg-emerald-800"
                                      style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                                    />
                                  </div>
                                  <span className="w-12 text-right text-xs font-bold tabular-nums text-navy-800">
                                    {row.fulfillmentPct !== null ? `${row.fulfillmentPct}%` : "-"}
                                  </span>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* 2B: Daftar Barang Belum Dibeli (dengan filter outlet) */}
                <div className="space-y-3 border-t border-cream-200 pt-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-lg font-bold text-navy-900">
                      {`Barang Belum Dibeli (${filteredUnpurchased.length})`}
                    </h2>
                    {unpurchasedOutlets.length > 1 && (
                      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Saring barang belum dibeli per outlet">
                        <button
                          type="button"
                          onClick={() => setDmlOutletFilter("all")}
                          aria-pressed={effectiveDmlOutlet === "all"}
                          className={cn(
                            "min-h-9 rounded-full px-3 text-xs font-bold",
                            effectiveDmlOutlet === "all"
                              ? "bg-navy-900 text-white"
                              : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                          )}
                        >
                          {`Semua (${data.purchasing.unpurchasedCount})`}
                        </button>
                        {unpurchasedOutlets.map((o) => (
                          <button
                            key={o.outlet}
                            type="button"
                            onClick={() => setDmlOutletFilter(o.outlet)}
                            aria-pressed={effectiveDmlOutlet === o.outlet}
                            className={cn(
                              "min-h-9 rounded-full px-3 text-xs font-bold",
                              effectiveDmlOutlet === o.outlet
                                ? "bg-navy-900 text-white"
                                : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                            )}
                          >
                            {`${o.outlet} (${o.count})`}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {filteredUnpurchased.length === 0 ? (
                    <CalmEmpty text="Semua barang DML pada saringan ini sudah dibeli." />
                  ) : (
                    <>
                      <ul className="space-y-2.5 sm:hidden">
                        {filteredUnpurchased.map((item) => (
                          <li key={item.key} className="rounded-xl border border-cream-200 bg-white p-3.5">
                            <div className="flex items-start justify-between gap-2">
                              <span className="font-semibold text-navy-900">{item.itemName}</span>
                              <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold tabular-nums text-amber-950">
                                {item.qtyRequested !== null
                                  ? `${fmtNum(item.qtyRequested)}${item.unit ? ` ${item.unit}` : ""}`
                                  : "-"}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-navy-600">{`Outlet: ${item.outlets.join(", ")}`}</p>
                            {(item.channels.length > 0 || item.notes.length > 0) && (
                              <p className="mt-0.5 text-xs text-navy-500">
                                {[...item.channels, ...item.notes].join(" · ")}
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                      <div className="hidden overflow-x-auto rounded-xl border border-cream-200 bg-white sm:block">
                        <table className="table-compact w-full text-left text-sm">
                          <thead>
                            <tr>
                              <th>Nama Barang</th>
                              <th>Outlet Peminta</th>
                              <th className="text-right">Jumlah Diminta</th>
                              <th>Jalur / Catatan</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredUnpurchased.map((item) => (
                              <tr key={item.key}>
                                <td>
                                  <span className="font-semibold text-navy-900">{item.itemName}</span>
                                  {item.itemCode && (
                                    <span className="ml-1.5 text-xs tabular-nums text-navy-500">
                                      {item.itemCode}
                                    </span>
                                  )}
                                </td>
                                <td className="text-navy-800">{item.outlets.join(", ")}</td>
                                <td className="text-right font-bold tabular-nums text-amber-900">
                                  {item.qtyRequested !== null
                                    ? `${fmtNum(item.qtyRequested)}${item.unit ? ` ${item.unit}` : ""}`
                                    : "-"}
                                </td>
                                <td className="text-xs text-navy-600">
                                  {[...item.channels, ...item.notes].join(" · ") || "-"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>

                {/* 2C: Daftar Barang Dibeli di Luar DML */}
                <div className="space-y-3 border-t border-cream-200 pt-5">
                  <div>
                    <h2 className="text-lg font-bold text-navy-900">
                      {`Dibeli di Luar DML (${data.purchasing.outsideDmlCount})`}
                    </h2>
                    <p className="text-sm text-navy-600">
                      Barang yang masuk pembelian VHP pada jendela tanggal ini tetapi tidak tercantum di lembar DML.
                    </p>
                  </div>

                  {data.purchasing.outsideItems.length === 0 ? (
                    <CalmEmpty text="Tidak ada pembelian di luar daftar DML pada periode ini." />
                  ) : (
                    <>
                      <div className="overflow-x-auto rounded-xl border border-cream-200 bg-white">
                        <table className="table-compact w-full text-left text-sm">
                          <thead>
                            <tr>
                              <th>Kode</th>
                              <th>Nama Barang</th>
                              <th className="text-right">Jumlah Dibeli</th>
                              <th>Tanggal</th>
                              <th>Pemasok</th>
                            </tr>
                          </thead>
                          <tbody>
                            {data.purchasing.outsideItems.slice(0, MAX_DISPLAY_OUTSIDE_DML).map((item) => (
                              <tr key={item.artNo}>
                                <td className="font-semibold tabular-nums text-navy-600">{item.artNo}</td>
                                <td className="font-semibold text-navy-900">{item.description}</td>
                                <td className="text-right font-bold tabular-nums text-navy-900">
                                  {`${fmtNum(item.vhpQty)}${item.unit ? ` ${item.unit}` : ""}`}
                                </td>
                                <td className="whitespace-nowrap text-xs tabular-nums text-navy-700">
                                  {item.dates.map((d) => formatDateID(d)).join(", ")}
                                </td>
                                <td className="text-xs text-navy-700">
                                  {item.suppliers.length > 0 ? item.suppliers.join(", ") : "-"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {data.purchasing.outsideDmlCount > MAX_DISPLAY_OUTSIDE_DML && (
                        <p className="text-sm text-navy-600">
                          {`Menampilkan ${MAX_DISPLAY_OUTSIDE_DML} dari ${data.purchasing.outsideDmlCount} barang. `}
                          <Link
                            href="/data-sheets?tab=dml"
                            className="font-semibold text-navy-900 underline underline-offset-4"
                          >
                            Lihat semua di halaman DML
                          </Link>
                        </p>
                      )}
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 3: KE KEPALA DEPARTEMEN & ENGINEERING */}
        {activeTab === "departments" && (
          <div id="panel-departments" role="tabpanel" aria-labelledby="tab-departments" className="mt-5 space-y-6">
            {/* Bagian A: Stok Minus per Departemen */}
            <div className="space-y-3">
              <div>
                <h2 className="text-lg font-bold text-navy-900">
                  {`Stok Minus per Departemen (${data.departments.totalNegativeItems} barang)`}
                </h2>
                <p className="text-sm text-navy-600">
                  Klik nama departemen untuk langsung membuka daftar stok bulan berjalan.
                </p>
              </div>

              {data.departments.negativeStockDepartments.length === 0 ? (
                <CalmEmpty text="Tidak ada barang berstok minus di seluruh departemen bulan ini." />
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {data.departments.negativeStockDepartments.map((dept) => (
                    <div
                      key={dept.store}
                      className="rounded-xl border border-cream-200 bg-white p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Link
                          href={dept.href}
                          className="inline-flex items-center gap-1.5 text-base font-bold text-navy-900 underline decoration-cream-400 underline-offset-4 hover:text-navy-700"
                        >
                          <Building2 className="h-4 w-4 shrink-0 text-navy-600" aria-hidden />
                          <span>{dept.storeLabel}</span>
                          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-navy-500" aria-hidden />
                        </Link>
                        <span className="rounded-full bg-ember-100 px-2.5 py-0.5 text-xs font-bold tabular-nums text-ember-700">
                          {`${dept.itemCount} barang minus`}
                        </span>
                      </div>
                      <ul className="mt-2.5 space-y-1 text-sm text-navy-700">
                        {dept.items.slice(0, 4).map((item) => (
                          <li key={item.itemCode} className="flex items-baseline justify-between gap-2">
                            <span className="truncate">{item.itemName}</span>
                            <span className="shrink-0 font-bold tabular-nums text-ember-700">
                              {`${fmtNum(item.stockAkhir)}${item.unit ? ` ${item.unit}` : ""}`}
                            </span>
                          </li>
                        ))}
                      </ul>
                      {dept.itemCount > 4 && (
                        <p className="mt-2 text-xs text-navy-500">
                          {`...dan ${dept.itemCount - 4} barang lainnya di ${dept.storeLabel}`}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Bagian B: Kepatuhan Input Harian Departemen (4 Departemen Input Manual) */}
            <div className="space-y-3 border-t border-cream-200 pt-5">
              <div>
                <h2 className="text-lg font-bold text-navy-900">
                  Kepatuhan Input Harian Departemen
                </h2>
                <p className="text-sm text-navy-600">
                  Khusus 4 departemen yang masih mencatat pemakaian harian secara manual (Engineering, Housekeeping, Kitchen, dan Spa).
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {data.departments.manualInputCompliance.map((row) => (
                  <Link
                    key={row.store}
                    href={row.href}
                    className={cn(
                      "block rounded-xl border p-4 transition hover:brightness-[0.99]",
                      row.status === "stale"
                        ? "border-amber-300 bg-amber-50/70"
                        : "border-emerald-200 bg-emerald-50/50",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-base font-bold text-navy-900">{row.storeLabel}</span>
                      <ArrowRight className="h-4 w-4 shrink-0 text-navy-500" aria-hidden />
                    </div>
                    <p
                      className={cn(
                        "mt-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-bold",
                        row.status === "stale"
                          ? "bg-amber-200/80 text-amber-950"
                          : "bg-emerald-100 text-emerald-900",
                      )}
                    >
                      {row.statusLabel}
                    </p>
                    <p className="mt-2 text-xs text-navy-600">
                      {row.lastInputDate
                        ? `Terakhir input: ${formatTanggal(row.lastInputDate, "short")} (${row.entryCount7d} catatan 7 hari)`
                        : "Belum ada catatan manual dalam 7 hari terakhir"}
                    </p>
                  </Link>
                ))}
              </div>
            </div>

            {/* Bagian C: WO Urgent, Terlambat, & Menunggu Diterima + MR Terbaru */}
            <div ref={woSectionRef} className="space-y-5 border-t border-cream-200 pt-5">
              {/* WO */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-bold text-navy-900">
                      {`WO Urgent, Terlambat, & Menunggu Diterima (${data.departments.woAttentionCount})`}
                    </h2>
                    <p className="text-sm text-navy-600">
                      {`${data.departments.woOverdueCount} terlambat · ${data.departments.woUrgentCount} urgent · ${data.departments.woUnreceivedCount} belum diterima Engineering (dari ${data.departments.woOpenTotalCount} pekerjaan aktif).`}
                    </p>
                  </div>
                  <Link
                    href={MY_WORK_ORDERS_HREF}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3.5 text-sm font-semibold text-navy-800 hover:bg-cream-100"
                  >
                    Buka Riwayat WO
                    <ArrowRight className="h-4 w-4" aria-hidden />
                  </Link>
                </div>

                {data.departments.attentionWorkOrders.length === 0 ? (
                  <CalmEmpty text="Tidak ada Work Order yang terlambat, urgent, atau menunggu diterima." />
                ) : (
                  <>
                    <ul className="space-y-2.5 sm:hidden">
                      {data.departments.attentionWorkOrders.map((wo) => (
                        <li key={wo.id}>
                          <Link
                            href={wo.href}
                            className="block rounded-xl border border-cream-200 bg-white p-3.5 hover:bg-cream-50"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-bold tabular-nums text-navy-700">{wo.number}</span>
                              {wo.isUrgent && (
                                <span className="rounded bg-ember-100 px-1.5 py-0.5 text-[11px] font-bold text-ember-700">
                                  URGENT
                                </span>
                              )}
                              {wo.isOverdue && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-950">
                                  Terlambat
                                </span>
                              )}
                              {wo.isUnreceived && (
                                <span className="rounded bg-cream-200 px-1.5 py-0.5 text-[11px] font-bold text-navy-800">
                                  Belum diterima
                                </span>
                              )}
                            </div>
                            <p className="mt-1 text-sm font-semibold text-navy-900">{wo.title}</p>
                            <p className="text-xs text-navy-600">{`${wo.departmentLabel} · ${wo.location}`}</p>
                            <p className="mt-1 text-xs font-semibold text-navy-700">
                              {`${wo.statusLabel} · Batas: ${wo.dueLabel}`}
                            </p>
                          </Link>
                        </li>
                      ))}
                    </ul>

                    <div className="hidden overflow-x-auto rounded-xl border border-cream-200 bg-white sm:block">
                      <table className="table-compact w-full text-left text-sm">
                        <thead>
                          <tr>
                            <th>No. WO</th>
                            <th>Departemen</th>
                            <th>Masalah &amp; Lokasi</th>
                            <th>Tahap</th>
                            <th>Batas Selesai</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.departments.attentionWorkOrders.map((wo) => (
                            <tr key={wo.id}>
                              <td className="whitespace-nowrap font-semibold tabular-nums text-navy-900">
                                <Link
                                  href={wo.href}
                                  className="underline decoration-cream-400 underline-offset-4 hover:text-navy-700"
                                >
                                  {wo.number}
                                </Link>
                              </td>
                              <td className="font-medium text-navy-800">{wo.departmentLabel}</td>
                              <td>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {wo.isUrgent && (
                                    <span className="rounded bg-ember-100 px-1.5 py-0.5 text-[11px] font-bold text-ember-700">
                                      URGENT
                                    </span>
                                  )}
                                  {wo.isOverdue && (
                                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-950">
                                      Terlambat
                                    </span>
                                  )}
                                  {wo.isUnreceived && (
                                    <span className="rounded bg-cream-200 px-1.5 py-0.5 text-[11px] font-bold text-navy-800">
                                      Belum diterima
                                    </span>
                                  )}
                                  <Link
                                    href={wo.href}
                                    className="font-semibold text-navy-900 hover:underline underline-offset-4"
                                  >
                                    {wo.title}
                                  </Link>
                                </div>
                                <span className="block text-xs text-navy-500">{wo.location}</span>
                              </td>
                              <td className="text-navy-800">{wo.statusLabel}</td>
                              <td
                                className={cn(
                                  "whitespace-nowrap tabular-nums",
                                  wo.isOverdue ? "font-bold text-ember-700" : "text-navy-700",
                                )}
                              >
                                {wo.dueLabel}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>

              {/* MR Terbaru */}
              <div className="space-y-3 border-t border-cream-200 pt-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-bold text-navy-900">
                      {`Material Request (MR) Terbaru (${data.departments.recentMrCount})`}
                    </h2>
                    <p className="text-sm text-navy-600">
                      Ringkasan MR mandiri departemen maupun MR yang terhubung ke pekerjaan Engineering.
                    </p>
                  </div>
                  <Link
                    href={MY_MATERIAL_REQUESTS_HREF}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3.5 text-sm font-semibold text-navy-800 hover:bg-cream-100"
                  >
                    Buka Riwayat MR
                    <ArrowRight className="h-4 w-4" aria-hidden />
                  </Link>
                </div>

                {data.departments.recentMaterialRequests.length === 0 ? (
                  <CalmEmpty text="Belum ada Material Request terbaru." />
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-cream-200 bg-white">
                    <table className="table-compact w-full text-left text-sm">
                      <thead>
                        <tr>
                          <th>No. MR</th>
                          <th>Tanggal</th>
                          <th>Departemen</th>
                          <th>Peminta</th>
                          <th>Jenis</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.departments.recentMaterialRequests.slice(0, MAX_DISPLAY_MRS).map((mr) => (
                          <tr key={mr.id}>
                            <td className="whitespace-nowrap font-semibold tabular-nums text-navy-900">
                              <Link
                                href={mr.href}
                                className="underline decoration-cream-400 underline-offset-4 hover:text-navy-700"
                              >
                                {mr.number}
                              </Link>
                            </td>
                            <td className="whitespace-nowrap tabular-nums">{formatTanggal(mr.mrDate, "short")}</td>
                            <td className="font-medium text-navy-800">{mr.departmentLabel}</td>
                            <td className="text-navy-700">{mr.requestedBy}</td>
                            <td className="text-xs text-navy-600">
                              {mr.isStandalone ? "MR Mandiri" : "Terkait WO"}
                            </td>
                            <td>
                              <span
                                className={cn(
                                  "inline-block rounded-full px-2.5 py-0.5 text-xs font-bold",
                                  mr.status === "barang_datang"
                                    ? "bg-emerald-100 text-emerald-900"
                                    : mr.status === "acc"
                                      ? "bg-cream-200 text-navy-800"
                                      : "bg-amber-100 text-amber-950",
                                )}
                              >
                                {mr.statusLabel}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Blok 4 — Keluhan Tamu Terbaru (Semua 6 Outlet) */}
      <section aria-label="Keluhan tamu terbaru" className="skeuo-card p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-navy-900">
              Keluhan Tamu Terbaru (Semua 6 Outlet)
            </h2>
            <p className="mt-0.5 text-sm text-navy-600">
              {`Ulasan bintang 1 sampai 3 dalam ${data.guestComplaints.windowDays} hari terakhir lintas Resort, Sunset Grill, Dragon Beach Club, D'Bistro, D'Bar, dan D'Spa.`}
            </p>
          </div>
          <Link
            href="/marketing?bagian=insight-pasar&lihat=kata-tamu"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-4 text-sm font-semibold text-navy-800 hover:bg-cream-100"
          >
            <MessageSquare className="h-4 w-4" aria-hidden />
            Buka Kata Tamu
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </div>

        <div className="mt-4">
          {!data.guestComplaints.available ? (
            <div
              role="status"
              className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-950"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden />
              <span>{data.guestComplaints.errorMessage ?? "Data keluhan tamu belum tersambung saat ini."}</span>
            </div>
          ) : data.guestComplaints.items.length === 0 ? (
            <CalmEmpty text="Belum ada keluhan baru dalam 30 hari terakhir." />
          ) : (
            <ul className="grid gap-3 md:grid-cols-2">
              {data.guestComplaints.items.map((review) => (
                <li
                  key={review.id}
                  className="flex flex-col justify-between rounded-xl border border-cream-200 bg-white p-4"
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-cream-200 px-2.5 py-0.5 text-xs font-bold text-navy-900">
                          {review.outletName}
                        </span>
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold tabular-nums",
                            review.rating <= 2
                              ? "bg-ember-100 text-ember-700"
                              : "bg-amber-100 text-amber-950",
                          )}
                        >
                          <Star className="h-3 w-3 fill-current" aria-hidden />
                          {`${review.rating}/5`}
                        </span>
                      </div>
                      <span className="text-xs tabular-nums text-navy-500">
                        {`${formatTanggal(review.reviewDate, "short")} · ${review.source}`}
                      </span>
                    </div>
                    <p className="mt-2.5 text-sm leading-relaxed text-navy-800">{review.excerpt}</p>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-cream-100 pt-2.5">
                    <div className="flex flex-wrap gap-1.5">
                      {review.themes.slice(0, 3).map((theme) => (
                        <span
                          key={theme}
                          className="rounded-md bg-cream-100 px-2 py-0.5 text-xs font-medium text-navy-700"
                        >
                          {theme}
                        </span>
                      ))}
                    </div>
                    {review.sourceUrl && (
                      <a
                        href={review.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-navy-700 hover:text-navy-900 hover:underline"
                      >
                        Sumber asli
                        <ExternalLink className="h-3 w-3" aria-hidden />
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Blok 5 — Akses Cepat */}
      <section aria-label="Akses cepat" className="skeuo-card p-4 md:p-5">
        <h2 className="text-base font-bold text-navy-900">Akses Cepat</h2>
        <div className="mt-3 flex flex-wrap gap-2.5">
          <PillLink href={MY_WORK_ORDERS_HREF} tone="light" icon={Wrench}>
            Riwayat WO
          </PillLink>
          <PillLink href={MY_MATERIAL_REQUESTS_HREF} tone="light" icon={ClipboardList}>
            Riwayat MR
          </PillLink>
          <PillLink href="/data-sheets?tab=dml" tone="light" icon={ShoppingCart}>
            DML
          </PillLink>
          <PillLink href="/data-sheets?tab=check-cogs" tone="light" icon={ChefHat}>
            Check COGS
          </PillLink>
          <PillLink href="/data-sheets" tone="light" icon={FileSpreadsheet}>
            Stok Departemen
          </PillLink>
        </div>
      </section>
    </div>
  );
}

function FocusSummaryCard({
  title,
  icon: Icon,
  value,
  valueSuffix,
  detail,
  tone,
  active,
  onClick,
}: {
  title: string;
  icon: typeof ChefHat;
  value: string;
  valueSuffix?: string;
  detail: string;
  tone: "ok" | "warn" | "danger" | "neutral";
  active: boolean;
  onClick: () => void;
}) {
  const toneClass =
    tone === "danger"
      ? "bg-ember-50 text-ember-700"
      : tone === "warn"
        ? "bg-amber-100 text-amber-950"
        : tone === "ok"
          ? "bg-emerald-50 text-emerald-800"
          : "bg-cream-200 text-navy-700";

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "skeuo-card flex flex-col justify-between p-4 text-left transition hover:brightness-[0.99]",
        active && "ring-2 ring-navy-900",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm font-bold text-navy-700">{title}</span>
        <span
          className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-full",
            toneClass,
          )}
        >
          <Icon className="h-4 w-4" aria-hidden />
        </span>
      </div>
      <div className="mt-3 flex items-baseline gap-1.5">
        <span className="text-3xl font-bold tracking-tight tabular-nums text-navy-900">{value}</span>
        {valueSuffix && <span className="text-sm font-semibold text-navy-600">{valueSuffix}</span>}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-navy-600">{detail}</p>
    </button>
  );
}

function TabButton({
  id,
  panelId,
  active,
  label,
  count,
  onClick,
}: {
  id: string;
  panelId: string;
  active: boolean;
  label: string;
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      id={id}
      type="button"
      role="tab"
      aria-selected={active}
      aria-controls={panelId}
      onClick={onClick}
      className={cn(
        "inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold transition",
        active
          ? "skeuo-pill-dark"
          : "border border-cream-300 bg-white text-navy-800 hover:bg-cream-100",
      )}
    >
      <span>{label}</span>
      <span
        className={cn(
          "rounded-full px-2 py-0.5 text-xs font-bold tabular-nums",
          active
            ? "bg-lemon text-navy-950"
            : count > 0
              ? "bg-amber-100 text-amber-950"
              : "bg-cream-200 text-navy-600",
        )}
      >
        {count}
      </span>
    </button>
  );
}

function ObsoleteKindPill({
  kind,
  label,
}: {
  kind: "minuman" | "nonaktif_xxx" | "belum_di_stok";
  label: string;
}) {
  const cls =
    kind === "minuman"
      ? "bg-ember-100 text-ember-700"
      : kind === "nonaktif_xxx"
        ? "bg-amber-100 text-amber-950"
        : "bg-cream-200 text-navy-700";
  return <span className={cn("inline-block rounded-full px-2.5 py-0.5 text-xs font-bold", cls)}>{label}</span>;
}

function CalmEmpty({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3 text-sm font-medium text-emerald-900">
      <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
      <span>{text}</span>
    </div>
  );
}
