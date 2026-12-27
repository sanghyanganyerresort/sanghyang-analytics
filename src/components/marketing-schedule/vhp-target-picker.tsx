"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  BedDouble,
  Check,
  Database,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { formatDateID } from "@/lib/format-date";
import {
  SCHEDULE_OUTLET_MAP,
  VHP_TARGET_KIND_LABELS,
  type ScheduleOutletKey,
  type ScheduleVhpTarget,
  type VhpCampaignCatalog,
  type VhpCatalogItem,
  type VhpTargetKind,
} from "@/lib/marketing-schedule/types";
import {
  filterVhpCatalogItems,
  toScheduleVhpTarget,
} from "@/lib/marketing-schedule/vhp-catalog-core";
import { cn } from "@/lib/utils";

const MAX_VHP_TARGETS = 30;
const INITIAL_VISIBLE_LIMIT = 60;
const LOAD_MORE_STEP = 60;

type ResortQuickFilter = "all" | "room_category" | "package_rate" | "service_rs";

const TARGET_KIND_SHORT_LABELS: Readonly<Record<VhpTargetKind, string>> = {
  room_category: "Kamar",
  room_package: "Paket",
  rate_code: "Rate",
  pos_menu: "Menu",
  fo_service: "FO",
};

const RESORT_QUICK_FILTERS: ReadonlyArray<{ key: ResortQuickFilter; label: string }> = [
  { key: "all", label: "Semua" },
  { key: "room_category", label: "Jenis Kamar" },
  { key: "package_rate", label: "Paket & Rate" },
  { key: "service_rs", label: "Layanan & RS" },
];

function formatCatalogPrice(price: number | null | undefined): string | null {
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return null;
  return `Rp ${Math.round(price).toLocaleString("id-ID")}`;
}

function buildSuggestedTitleFromTargets(targets: readonly ScheduleVhpTarget[]): string {
  if (targets.length === 0) return "";
  const first = targets[0];
  const prefix = first.targetKind === "room_category" ? "Promo Kamar" : "Promo";
  let raw: string;
  if (targets.length === 1) {
    raw = `${prefix} ${first.name}`;
  } else if (targets.length === 2) {
    raw = `${prefix} ${first.name} & ${targets[1].name}`;
  } else {
    raw = `${prefix} ${first.name} & ${targets.length - 1} Item Lainnya`;
  }
  return raw.slice(0, 200).trim();
}

function matchesResortQuickFilter(item: VhpCatalogItem, filter: ResortQuickFilter): boolean {
  if (filter === "all") return true;
  if (filter === "room_category") return item.targetKind === "room_category";
  if (filter === "package_rate") {
    return item.targetKind === "room_package" || item.targetKind === "rate_code";
  }
  return item.targetKind === "fo_service" || item.targetKind === "pos_menu";
}

function formatCatalogDateLabel(catalog: VhpCampaignCatalog): string | null {
  if (catalog.businessDate) return formatDateID(catalog.businessDate);
  if (catalog.syncedAt) return formatDateID(catalog.syncedAt);
  return null;
}

export interface VhpTargetPickerProps {
  outletKey: ScheduleOutletKey;
  value: readonly ScheduleVhpTarget[];
  onChange: (next: ScheduleVhpTarget[]) => void;
  catalog: VhpCampaignCatalog | null;
  loading: boolean;
  error: string | null;
  onReload?: () => Promise<void> | void;
  disabled?: boolean;
  onSuggestTitle?: (suggestedTitle: string) => void;
}

export function VhpTargetPicker({
  outletKey,
  value,
  onChange,
  catalog,
  loading,
  error,
  onReload,
  disabled = false,
  onSuggestTitle,
}: VhpTargetPickerProps) {
  const [trackedOutletKey, setTrackedOutletKey] = useState<ScheduleOutletKey>(outletKey);
  const [manualScopeAll, setManualScopeAll] = useState(false);
  const [resortKindFilter, setResortKindFilter] = useState<ResortQuickFilter>("all");
  const [subgroup, setSubgroup] = useState("all");
  const [search, setSearch] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_LIMIT);

  if (trackedOutletKey !== outletKey) {
    setTrackedOutletKey(outletKey);
    setManualScopeAll(false);
    setResortKindFilter("all");
    setSubgroup("all");
    setSearch("");
    setVisibleLimit(INITIAL_VISIBLE_LIMIT);
  }

  const outletMeta = SCHEDULE_OUTLET_MAP[outletKey];
  const scopeAll = outletKey === "all-outlets" || manualScopeAll;
  const showResortQuickChips = outletKey === "resort" && !scopeAll;
  const allCatalogItems = useMemo(() => catalog?.items ?? [], [catalog]);

  const selectedRefKeys = useMemo(() => new Set(value.map((t) => t.refKey)), [value]);
  const isAtLimit = value.length >= MAX_VHP_TARGETS;

  const outletScopedCount = useMemo(() => {
    if (allCatalogItems.length === 0) return 0;
    return filterVhpCatalogItems(allCatalogItems, {
      outletKey,
      includeAllOutlets: false,
    }).length;
  }, [allCatalogItems, outletKey]);

  const scopeAndKindItems = useMemo(() => {
    if (allCatalogItems.length === 0) return [];
    const base = filterVhpCatalogItems(allCatalogItems, {
      outletKey,
      includeAllOutlets: scopeAll,
      targetKind: showResortQuickChips && resortKindFilter === "room_category" ? "room_category" : "all",
    });
    if (!showResortQuickChips || resortKindFilter === "all" || resortKindFilter === "room_category") {
      return base;
    }
    return base.filter((item) => matchesResortQuickFilter(item, resortKindFilter));
  }, [allCatalogItems, outletKey, scopeAll, showResortQuickChips, resortKindFilter]);

  const subgroupOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of scopeAndKindItems) {
      if (item.subgroupName.trim()) set.add(item.subgroupName.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "id"));
  }, [scopeAndKindItems]);

  const effectiveSubgroup =
    subgroup !== "all" && subgroupOptions.includes(subgroup) ? subgroup : "all";

  const filteredItems = useMemo(() => {
    if (allCatalogItems.length === 0) return [];
    const matched = filterVhpCatalogItems(allCatalogItems, {
      outletKey,
      includeAllOutlets: scopeAll,
      targetKind: showResortQuickChips && resortKindFilter === "room_category" ? "room_category" : "all",
      subgroup: effectiveSubgroup,
      search,
    });
    if (!showResortQuickChips || resortKindFilter === "all" || resortKindFilter === "room_category") {
      return matched;
    }
    return matched.filter((item) => matchesResortQuickFilter(item, resortKindFilter));
  }, [
    allCatalogItems,
    outletKey,
    scopeAll,
    showResortQuickChips,
    resortKindFilter,
    effectiveSubgroup,
    search,
  ]);

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleLimit),
    [filteredItems, visibleLimit],
  );
  const remainingCount = Math.max(0, filteredItems.length - visibleItems.length);
  const catalogDateLabel = catalog ? formatCatalogDateLabel(catalog) : null;

  function handleToggleItem(item: VhpCatalogItem) {
    if (disabled) return;
    if (selectedRefKeys.has(item.refKey)) {
      onChange(value.filter((t) => t.refKey !== item.refKey));
      return;
    }
    if (value.length >= MAX_VHP_TARGETS) return;
    onChange([...value, toScheduleVhpTarget(item)]);
  }

  function handleRemoveTarget(refKey: string) {
    if (disabled) return;
    onChange(value.filter((t) => t.refKey !== refKey));
  }

  return (
    <div className="space-y-3 rounded-2xl border border-cream-300 bg-white p-3.5">
      {/* 1. Header & Status Koneksi VHP Read-Only */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-navy-800">
              <Database className="h-3.5 w-3.5 text-emerald-700" aria-hidden />
              <span>Target Menu / Jenis Kamar VHP</span>
            </span>
            <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
              VHP Cloud · Baca-Saja
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-navy-600">
            {catalog ? (
              catalogDateLabel ? (
                `Data VHP per ${catalogDateLabel} · tidak mengubah data VHP`
              ) : (
                "Katalog VHP Cloud terhubung · tidak mengubah data VHP"
              )
            ) : loading ? (
              "Memuat katalog menu dan jenis kamar dari VHP Cloud..."
            ) : (
              "Katalog VHP Cloud belum tersedia · tidak mengubah data VHP"
            )}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <span
            className={cn(
              "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold tabular-nums",
              isAtLimit
                ? "border border-amber-300 bg-amber-50 text-amber-900"
                : "bg-cream-200 text-navy-800",
            )}
          >
            {`Terpilih ${value.length}/${MAX_VHP_TARGETS}`}
          </span>
          {onReload && (
            <button
              type="button"
              disabled={loading || disabled}
              onClick={() => void onReload()}
              aria-label="Muat ulang katalog VHP"
              title="Muat ulang katalog VHP"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-cream-300 bg-cream-50 text-navy-700 hover:bg-cream-100 disabled:opacity-50"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden />
            </button>
          )}
        </div>
      </div>

      {/* Status Memuat / Galat Jujur (Zero Mock Data) */}
      {loading && !catalog && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-cream-200 bg-cream-50 px-3 py-2.5 text-xs font-medium text-navy-700"
        >
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-navy-600" aria-hidden />
          <span>Sedang mengambil daftar menu POS dan jenis kamar dari VHP Cloud...</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ember-400/50 bg-ember-50 px-3 py-2.5 text-xs text-ember-700"
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span className="font-medium">{error}</span>
          </div>
          {onReload && (
            <button
              type="button"
              disabled={loading || disabled}
              onClick={() => void onReload()}
              className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border border-ember-400/60 bg-white px-3 text-xs font-bold text-ember-700 hover:bg-ember-100 disabled:opacity-50"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden />
              <span>Muat Ulang Katalog VHP</span>
            </button>
          )}
        </div>
      )}

      {/* 2. Pilihan Terpilih (Chips Dapat Dihapus) */}
      {value.length > 0 && (
        <div className="space-y-2 rounded-xl border border-cream-200 bg-cream-50/80 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-navy-700">
              {`Item VHP Terpilih (${value.length})`}
            </span>
            {onSuggestTitle && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  const suggested = buildSuggestedTitleFromTargets(value);
                  if (suggested) onSuggestTitle(suggested);
                }}
                className="inline-flex min-h-8 items-center gap-1 rounded-full border border-navy-900/20 bg-white px-2.5 text-[11px] font-bold text-navy-900 hover:bg-cream-100 disabled:opacity-50"
              >
                <Sparkles className="h-3 w-3 text-teal-700" aria-hidden />
                <span>Isi judul dari pilihan VHP</span>
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {value.map((target) => {
              const priceLabel = formatCatalogPrice(target.unitPrice);
              return (
                <span
                  key={target.refKey}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-emerald-200 bg-white py-1 pl-2 pr-1 text-xs text-navy-900 shadow-[0_1px_1px_rgba(23,25,28,0.05)]"
                >
                  <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-emerald-900">
                    {target.code}
                  </span>
                  <span className="truncate font-semibold">{target.name}</span>
                  <span className="shrink-0 rounded bg-cream-200 px-1.5 py-0.5 text-[10px] font-semibold text-navy-700">
                    {TARGET_KIND_SHORT_LABELS[target.targetKind]}
                  </span>
                  {priceLabel && (
                    <span className="shrink-0 text-[11px] font-bold tabular-nums text-navy-700">
                      {priceLabel}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => handleRemoveTarget(target.refKey)}
                    aria-label={`Hapus target VHP ${target.name}`}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-navy-500 hover:bg-cream-200 hover:text-navy-900 disabled:opacity-40"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. Kontrol Pencarian & Filter VHP */}
      {catalog && (
        <div className="space-y-2.5">
          {/* Toggle Ruang Lingkup Outlet */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Ruang lingkup katalog VHP">
              {outletKey !== "all-outlets" && (
                <button
                  type="button"
                  disabled={disabled}
                  aria-pressed={!scopeAll}
                  onClick={() => {
                    setManualScopeAll(false);
                    setSubgroup("all");
                    setVisibleLimit(INITIAL_VISIBLE_LIMIT);
                  }}
                  className={cn(
                    "inline-flex min-h-9 items-center gap-1 rounded-full px-3 text-xs font-semibold transition-colors",
                    !scopeAll
                      ? "bg-navy-900 text-white"
                      : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                  )}
                >
                  <span>{`Outlet Ini (${outletMeta.shortLabel} · ${outletScopedCount.toLocaleString("id-ID")})`}</span>
                </button>
              )}
              <button
                type="button"
                disabled={disabled}
                aria-pressed={scopeAll}
                onClick={() => {
                  setManualScopeAll(true);
                  setSubgroup("all");
                  setVisibleLimit(INITIAL_VISIBLE_LIMIT);
                }}
                className={cn(
                  "inline-flex min-h-9 items-center gap-1 rounded-full px-3 text-xs font-semibold transition-colors",
                  scopeAll
                    ? "bg-navy-900 text-white"
                    : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                )}
              >
                <span>{`Semua Outlet VHP (${allCatalogItems.length.toLocaleString("id-ID")})`}</span>
              </button>
            </div>

            {allCatalogItems.length > 0 && (
              <span className="text-[11px] font-semibold tabular-nums text-navy-500">
                {`${filteredItems.length.toLocaleString("id-ID")} item cocok`}
              </span>
            )}
          </div>

          {/* Chip Cepat Jenis Target Khusus Outlet Kamar & Resort */}
          {showResortQuickChips && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter jenis target kamar dan resort VHP">
              {RESORT_QUICK_FILTERS.map((chip) => {
                const active = resortKindFilter === chip.key;
                return (
                  <button
                    key={chip.key}
                    type="button"
                    disabled={disabled}
                    aria-pressed={active}
                    onClick={() => {
                      setResortKindFilter(chip.key);
                      setSubgroup("all");
                      setVisibleLimit(INITIAL_VISIBLE_LIMIT);
                    }}
                    className={cn(
                      "inline-flex min-h-8 items-center rounded-full px-2.5 text-xs font-semibold transition-colors",
                      active
                        ? "border border-teal-300 bg-teal-50 text-teal-900"
                        : "border border-cream-300 bg-white text-navy-700 hover:bg-cream-100",
                    )}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          )}

          {/* Input Pencarian + Filter Subgrup */}
          <div className="grid gap-2 sm:grid-cols-12">
            <div className={cn("relative", subgroupOptions.length > 1 ? "sm:col-span-7" : "sm:col-span-12")}>
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-navy-400"
                aria-hidden
              />
              <input
                type="text"
                disabled={disabled}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setVisibleLimit(INITIAL_VISIBLE_LIMIT);
                }}
                aria-label="Cari katalog menu atau kamar VHP"
                placeholder="Cari nama menu, kode VHP, tipe kamar, atau subgrup..."
                className="h-10 w-full rounded-xl border border-cream-300 bg-white pl-9 pr-9 text-xs font-medium text-navy-900 focus:border-navy-800 focus:outline-none disabled:bg-cream-100"
              />
              {search.length > 0 && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setSearch("");
                    setVisibleLimit(INITIAL_VISIBLE_LIMIT);
                  }}
                  aria-label="Hapus pencarian katalog VHP"
                  className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-navy-500 hover:bg-cream-100 hover:text-navy-900"
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              )}
            </div>

            {subgroupOptions.length > 1 && (
              <div className="sm:col-span-5">
                <select
                  aria-label="Saring subgrup VHP"
                  disabled={disabled}
                  value={effectiveSubgroup}
                  onChange={(e) => {
                    setSubgroup(e.target.value);
                    setVisibleLimit(INITIAL_VISIBLE_LIMIT);
                  }}
                  className="h-10 w-full rounded-xl border border-cream-300 bg-white px-3 text-xs font-semibold text-navy-800 focus:border-navy-800 focus:outline-none disabled:bg-cream-100"
                >
                  <option value="all">Semua Subgrup VHP</option>
                  {subgroupOptions.map((sub) => (
                    <option key={sub} value={sub}>
                      {sub}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {isAtLimit && (
            <p
              role="status"
              className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900"
            >
              Batas maksimal 30 target menu atau jenis kamar VHP telah tercapai. Hapus salah satu pilihan di atas untuk mengganti.
            </p>
          )}

          {/* 4. Daftar Katalog VHP Multi-Pilih */}
          {allCatalogItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-cream-300 bg-cream-50 px-4 py-5 text-center text-xs text-navy-600">
              <p className="font-semibold text-navy-800">
                Belum ada daftar menu atau jenis kamar VHP yang tersinkron.
              </p>
              <p className="mt-1">
                Jadwal tetap dapat disimpan tanpa target VHP, atau muat ulang setelah sinkronisasi VHP selesai.
              </p>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-cream-300 bg-cream-50 px-4 py-5 text-center text-xs text-navy-600">
              <p className="font-semibold text-navy-800">
                Tidak ada item VHP yang cocok dengan filter saat ini.
              </p>
              <div className="mt-2.5 flex flex-wrap justify-center gap-2">
                {!scopeAll && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setManualScopeAll(true);
                      setSubgroup("all");
                      setVisibleLimit(INITIAL_VISIBLE_LIMIT);
                    }}
                    className="inline-flex min-h-8 items-center rounded-full border border-cream-300 bg-white px-3 text-xs font-semibold text-navy-800 hover:bg-cream-100"
                  >
                    Cari di Semua Outlet VHP
                  </button>
                )}
                {(search.trim().length > 0 || effectiveSubgroup !== "all" || resortKindFilter !== "all") && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setSearch("");
                      setSubgroup("all");
                      setResortKindFilter("all");
                      setVisibleLimit(INITIAL_VISIBLE_LIMIT);
                    }}
                    className="inline-flex min-h-8 items-center rounded-full border border-cream-300 bg-white px-3 text-xs font-semibold text-navy-800 hover:bg-cream-100"
                  >
                    Reset Filter Katalog
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-cream-300 bg-cream-50/40">
              <div
                role="listbox"
                aria-label="Daftar item katalog VHP"
                aria-multiselectable="true"
                className="max-h-60 divide-y divide-cream-200 overflow-y-auto bg-white"
              >
                {visibleItems.map((item) => {
                  const selected = selectedRefKeys.has(item.refKey);
                  const rowDisabled = disabled || (!selected && isAtLimit);
                  const priceLabel = formatCatalogPrice(item.unitPrice);
                  const roomCap = item.roomCapacity;
                  const metaDetail =
                    item.deptName && item.deptName !== item.subgroupName
                      ? `${item.subgroupName} · ${item.deptName}`
                      : item.subgroupName || item.deptName;

                  return (
                    <button
                      key={item.refKey}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      disabled={rowDisabled}
                      onClick={() => handleToggleItem(item)}
                      className={cn(
                        "flex min-h-11 w-full items-center justify-between gap-2.5 px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy-900",
                        selected
                          ? "bg-emerald-50/75 hover:bg-emerald-50"
                          : "hover:bg-cream-100/75",
                        rowDisabled && "cursor-not-allowed opacity-50",
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <span
                          aria-hidden
                          className={cn(
                            "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
                            selected
                              ? "border-navy-900 bg-navy-900 text-lemon"
                              : "border-cream-400 bg-white",
                          )}
                        >
                          {selected && <Check className="h-3 w-3" />}
                        </span>

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-bold text-navy-900">
                              {item.name}
                            </span>
                            <span className="shrink-0 rounded bg-cream-200 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-navy-700">
                              {item.code}
                            </span>
                            <span className="shrink-0 rounded border border-cream-300 bg-cream-50 px-1.5 py-0.5 text-[10px] font-semibold text-navy-600">
                              {TARGET_KIND_SHORT_LABELS[item.targetKind]}
                            </span>
                          </div>
                          {metaDetail && (
                            <p className="mt-0.5 truncate text-[11px] text-navy-600">
                              {metaDetail}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
                        {item.targetKind === "room_category" && roomCap && (
                          <>
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold tabular-nums text-navy-800">
                              <BedDouble className="h-3 w-3 text-teal-700" aria-hidden />
                              <span>
                                {roomCap.saleable != null
                                  ? `${roomCap.saleable} kamar aktif`
                                  : `${roomCap.maxRooms} kamar`}
                              </span>
                            </span>
                            {roomCap.ooo != null && roomCap.ooo > 0 && (
                              <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-amber-900">
                                {`${roomCap.ooo} OOO`}
                              </span>
                            )}
                          </>
                        )}

                        {item.targetKind === "pos_menu" && (
                          <>
                            {priceLabel && (
                              <span className="text-xs font-bold tabular-nums text-navy-900">
                                {priceLabel}
                              </span>
                            )}
                            {item.recentSoldQty > 0 && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                                <UtensilsCrossed className="h-2.5 w-2.5" aria-hidden />
                                <span>Aktif terjual</span>
                              </span>
                            )}
                          </>
                        )}

                        {item.targetKind !== "room_category" && item.targetKind !== "pos_menu" && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-navy-600">
                            <Tag className="h-2.5 w-2.5" aria-hidden />
                            <span>{TARGET_KIND_SHORT_LABELS[item.targetKind]}</span>
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {remainingCount > 0 && (
                <div className="border-t border-cream-200 bg-cream-50 px-3 py-2 text-center">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => setVisibleLimit((prev) => prev + LOAD_MORE_STEP)}
                    className="inline-flex min-h-9 items-center rounded-full border border-cream-300 bg-white px-3.5 text-xs font-semibold text-navy-800 hover:bg-cream-100 disabled:opacity-50"
                  >
                    {`Tampilkan lebih banyak (sisa ${remainingCount.toLocaleString("id-ID")} item)`}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export interface VhpTargetBadgesProps {
  targets: readonly ScheduleVhpTarget[];
  variant?: "compact" | "detailed";
  maxVisible?: number;
  className?: string;
}

/**
 * Tampilan ringkas baca-saja untuk daftar target menu POS / jenis kamar VHP
 * pada baris WBS Gantt, kartu mobile, maupun dialog detail jadwal.
 */
export function VhpTargetBadges({
  targets,
  variant = "compact",
  maxVisible = 1,
  className,
}: VhpTargetBadgesProps) {
  if (!targets || targets.length === 0) return null;

  const fullSummary = targets
    .map((t) => {
      const priceLabel = formatCatalogPrice(t.unitPrice);
      return priceLabel ? `${t.code} ${t.name} (${priceLabel})` : `${t.code} ${t.name}`;
    })
    .join(", ");

  if (variant === "detailed") {
    return (
      <div className={cn("space-y-1.5", className)}>
        {targets.map((target) => {
          const priceLabel = formatCatalogPrice(target.unitPrice);
          const metaLine = [
            VHP_TARGET_KIND_LABELS[target.targetKind],
            target.deptName,
            target.subgroupName && target.subgroupName !== target.deptName ? target.subgroupName : null,
          ]
            .filter(Boolean)
            .join(" · ");

          return (
            <div
              key={target.refKey}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cream-200 bg-white px-3 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-emerald-900">
                    {target.code}
                  </span>
                  <span className="font-bold text-navy-900">{target.name}</span>
                  <span className="shrink-0 rounded bg-cream-200 px-1.5 py-0.5 text-[10px] font-semibold text-navy-700">
                    {TARGET_KIND_SHORT_LABELS[target.targetKind]}
                  </span>
                </div>
                {metaLine && (
                  <p className="mt-0.5 text-[11px] text-navy-600">{metaLine}</p>
                )}
              </div>
              {priceLabel && (
                <span className="shrink-0 font-bold tabular-nums text-navy-900">
                  {priceLabel}
                </span>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  // Mode ringkas 1 pill untuk baris WBS tabel kiri Gantt
  if (maxVisible <= 1) {
    const first = targets[0];
    const extra = targets.length - 1;
    const label = extra > 0 ? `VHP: ${first.code} +${extra}` : `VHP: ${first.code}`;
    return (
      <span
        title={`Target VHP (${targets.length}): ${fullSummary}`}
        className={cn(
          "inline-flex max-w-[116px] shrink-0 items-center gap-1 truncate rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-emerald-800",
          className,
        )}
      >
        <span className="truncate">{label}</span>
      </span>
    );
  }

  // Mode multi-pill ringkas untuk kartu tampilan ponsel
  const shown = targets.slice(0, maxVisible);
  const extra = Math.max(0, targets.length - shown.length);

  return (
    <div
      title={`Target VHP (${targets.length}): ${fullSummary}`}
      className={cn("flex flex-wrap items-center gap-1", className)}
    >
      {shown.map((target) => (
        <span
          key={target.refKey}
          className="inline-flex max-w-full items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-900"
        >
          <span className="shrink-0 font-bold tabular-nums">{target.code}</span>
          <span className="truncate">{target.name}</span>
        </span>
      ))}
      {extra > 0 && (
        <span className="rounded-full bg-cream-200 px-2 py-0.5 text-[10px] font-bold tabular-nums text-navy-700">
          {`+${extra} VHP`}
        </span>
      )}
    </div>
  );
}
