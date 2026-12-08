"use client";

import { useState } from "react";
import type { SheetAuditLogsResult } from "@/lib/sheets/audit-log";
import { isWebStockStore } from "@/lib/sheets/hk-web-input";
import type {
  DmlCatalogRow,
  DmlLineRow,
  DmlSheetSummary,
  DmlWebMeta,
  HkItemRow,
  HkMovementRow,
  StoreWebMeta,
  SyncState,
} from "@/lib/sheets/queries";
import { DmlSection } from "./dml-section";
import type { EngineeringJobsData } from "./engineering-jobs";
import { HkSection } from "./hk-section";

interface LocationItemUsage {
  code: string;
  name: string;
  unit: string | null;
  qty: number;
  averagePrice: number | null;
  cost: number | null;
  /** WO/RAB numbers the stock went to (Engineering only). */
  jobs?: string[];
}

export interface LocationUsageGroup {
  label: string;
  value: number;
  entries: number;
  unpriced: number;
  items: LocationItemUsage[];
}

/** One slice of a store's items shown on its own (Main Store: Makanan, Minuman, Lain-lain). */
export interface StorePart {
  id: string;
  label: string;
  items: HkItemRow[];
  movements: HkMovementRow[];
  usage: LocationUsageGroup[];
}

/** A stock sheet besides HK, ready for the HK view (Main Store, outlets, Engineering, beverage store). */
export interface StoreTab {
  id: string;
  label: string;
  title: string;
  sheetName: string;
  /** Stores sharing a group get one tab with a button per store (SG: Food, Bev). */
  group?: { id: string; label: string };
  parts?: StorePart[];
  /** Omit the "Semua" button and open directly on the first part (Bistro: Food, Beverage like SG). */
  hideAllPart?: boolean;
  /** Destinations were typed freely and may be combined ("kicen5,sg1"); outlet opnames are not. */
  freeTextDestinations?: boolean;
  items: HkItemRow[];
  movements?: HkMovementRow[];
  usage: LocationUsageGroup[];
  months: string[];
  activeMonth?: string | null;
  webMeta?: StoreWebMeta;
  auditLogs?: SheetAuditLogsResult;
}

const STORE_SPLIT_NOTE = 'Tujuan yang ditulis gabung (misal "kicen5,sg1") dibagi menurut angkanya; ejaan seperti kicen/kichen dan scrty/scurty disatukan.';

/** The Google Sheets: HK, the other stock sheets, and DML, one tab each. */
export function SheetsDashboardTabs({
  initialTab = "hk",
  initialPart,
  allowHk = true,
  allowDml = true,
  canEdit = false,
  readOnly = false,
  states,
  dmlSheets,
  selectedDmlSheet,
  dmlLines,
  dmlWebMeta,
  dmlAuditLogs,
  dmlCatalogRows = [],
  autoOpeningDml = false,
  hkItems,
  hkMovements = [],
  hkUsageGroups,
  hkMonths = [],
  hkActiveMonth = null,
  hkWebMeta,
  hkAuditLogs,
  hkParts,
  todayIso,
  stores = [],
  engineering,
}: {
  initialTab?: string;
  initialPart?: string;
  allowHk?: boolean;
  allowDml?: boolean;
  canEdit?: boolean;
  readOnly?: boolean;
  states: SyncState[];
  dmlSheets: DmlSheetSummary[];
  selectedDmlSheet: DmlSheetSummary | undefined;
  dmlLines: DmlLineRow[];
  dmlWebMeta?: DmlWebMeta;
  dmlAuditLogs?: SheetAuditLogsResult;
  dmlCatalogRows?: DmlCatalogRow[];
  autoOpeningDml?: boolean;
  hkItems: HkItemRow[];
  hkMovements?: HkMovementRow[];
  hkUsageGroups: LocationUsageGroup[];
  /** Month tabs of the HK sheet, newest first; a picker shows when there is more than one. */
  hkMonths?: string[];
  hkActiveMonth?: string | null;
  hkWebMeta?: StoreWebMeta;
  hkAuditLogs?: SheetAuditLogsResult;
  /** HK split by kind of item like the owner's PDF (Material, Engineering, Food, Beverage); absent when HK holds one kind. */
  hkParts?: StorePart[];
  todayIso?: string;
  stores?: StoreTab[];
  /** WO/RAB list for the Engineering tab; absent for accounts without Engineering access. */
  engineering?: EngineeringJobsData;
}) {
  const tabOf = (s: StoreTab) => s.group?.id ?? s.id;
  const tabs = [
    ...(allowHk ? [{ id: "hk", label: "Housekeeping (HK)" }] : []),
    ...stores
      .filter((s, i) => stores.findIndex((x) => tabOf(x) === tabOf(s)) === i)
      .map((s) => ({ id: tabOf(s), label: s.group?.label ?? s.label })),
    ...(allowDml ? [{ id: "dml", label: "DML" }] : []),
  ];
  const initialStore = stores.find((s) => s.id === initialTab);
  const initialTabId = initialStore ? tabOf(initialStore) : initialTab;
  const fallbackTab = tabs[0]?.id ?? "hk";
  const baseTab = tabs.some((t) => t.id === initialTabId) ? initialTabId : fallbackTab;
  const [override, setOverride] = useState<{ base: string; tab: string } | null>(null);
  // Store picked inside a grouped tab, and the part picked inside a split store; "" means the default.
  const [groupPick, setGroupPick] = useState<Record<string, string>>(
    initialStore?.group ? { [initialStore.group.id]: initialStore.id } : {},
  );
  const partsOf = (id: string) => (id === "hk" ? hkParts : stores.find((s) => s.id === id)?.parts);
  const basePart = initialPart && partsOf(initialTab)?.some((p) => p.id === initialPart) ? initialPart : "";
  const basePartKey = `${initialTab}|${basePart}`;
  const [partState, setPartState] = useState<{ base: string; picks: Record<string, string> }>(() => ({
    base: basePartKey,
    picks: basePart ? { [initialTab]: basePart } : {},
  }));
  const activePartPicks =
    partState.base === basePartKey
      ? partState.picks
      : basePart
        ? { [initialTab]: basePart }
        : {};
  const pickPart = (storeId: string, nextPartId: string) =>
    setPartState((cur) => {
      const basePicks =
        cur.base === basePartKey
          ? cur.picks
          : basePart
            ? { [initialTab]: basePart }
            : {};
      return { base: basePartKey, picks: { ...basePicks, [storeId]: nextPartId } };
    });
  const tab = override && override.base === baseTab && tabs.some((t) => t.id === override.tab) ? override.tab : baseTab;
  const synced = (source: string) => states.find((s) => s.source === source)?.last_checked_at ?? null;
  const groupStores = stores.filter((s) => s.group?.id === tab);
  const store =
    groupStores.length > 0
      ? (groupStores.find((s) => s.id === groupPick[tab]) ?? groupStores[0])
      : stores.find((s) => s.id === tab);
  const pickedPart = store?.parts?.find((p) => p.id === activePartPicks[store.id]);
  const part = pickedPart ?? (store?.hideAllPart ? store.parts?.[0] : undefined);
  const hkPart = tab === "hk" ? hkParts?.find((p) => p.id === activePartPicks.hk) : undefined;
  const subButtons: { id: string; label: string; active: boolean; pick: () => void }[] =
    groupStores.length > 0
      ? groupStores.map((s) => ({ id: s.id, label: s.label, active: s.id === store?.id, pick: () => setGroupPick((g) => ({ ...g, [tab]: s.id })) }))
      : store?.parts
        ? [
            ...(store.hideAllPart
              ? []
              : [{ id: "", label: "Semua", active: !part, pick: () => pickPart(store.id, "") }]),
            ...store.parts.map((p) => ({ id: p.id, label: p.label, active: p.id === part?.id, pick: () => pickPart(store.id, p.id) })),
          ]
        : tab === "hk" && allowHk && hkParts
          ? [
              { id: "", label: "Semua", active: !hkPart, pick: () => pickPart("hk", "") },
              ...hkParts.map((p) => ({ id: p.id, label: p.label, active: p.id === hkPart?.id, pick: () => pickPart("hk", p.id) })),
            ]
          : [];

  const groupPartButtons: { id: string; label: string; active: boolean; pick: () => void }[] =
    groupStores.length > 0 && store?.parts && store.parts.length > 0
      ? [
          { id: "", label: "Semua", active: !part, pick: () => pickPart(store.id, "") },
          ...store.parts.map((p) => ({ id: p.id, label: p.label, active: p.id === part?.id, pick: () => pickPart(store.id, p.id) })),
        ]
      : [];

  return (
    <div className="space-y-4">
      <div className="flex w-fit flex-wrap rounded-xl bg-slate-100 p-1.5">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setOverride({ base: baseTab, tab: t.id })}
            aria-pressed={tab === t.id}
            className={`rounded-lg px-5 py-2.5 text-base font-bold transition ${tab === t.id ? "bg-navy-800 text-white shadow" : "text-slate-600 hover:text-slate-900"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {subButtons.length > 0 && (store || tab === "hk") && (
        // Its own row under the tabs: beside them the SG Food / Bev choice was easy to miss (owner, 3 Dec 2026).
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-base font-semibold text-slate-700">Bagian {store ? (store.group?.label ?? store.label) : "Housekeeping (HK)"}:</span>
          <div className="inline-flex flex-wrap gap-1 rounded-xl border-2 border-navy-800/20 bg-white p-1.5">
            {subButtons.map((b) => (
              <button
                key={b.id || "semua"}
                type="button"
                onClick={b.pick}
                aria-pressed={b.active}
                className={`rounded-lg px-5 py-2.5 text-base font-bold transition ${b.active ? "bg-navy-800 text-white shadow" : "text-slate-600 hover:text-slate-900"}`}
              >
                {b.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {groupPartButtons.length > 0 && store && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-base font-semibold text-slate-700">Jenis {store.label}:</span>
          <div className="inline-flex flex-wrap gap-1 rounded-xl border-2 border-navy-800/20 bg-white p-1.5">
            {groupPartButtons.map((b) => (
              <button
                key={b.id || "semua"}
                type="button"
                onClick={b.pick}
                aria-pressed={b.active}
                className={`rounded-lg px-5 py-2.5 text-base font-bold transition ${b.active ? "bg-navy-800 text-white shadow" : "text-slate-600 hover:text-slate-900"}`}
              >
                {b.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {tab === "dml" && allowDml ? (
        <DmlSection
          sheets={dmlSheets}
          selected={selectedDmlSheet}
          lines={dmlLines}
          syncedAt={synced("dml")}
          webMeta={dmlWebMeta}
          auditLogs={dmlAuditLogs}
          catalogRows={dmlCatalogRows}
          autoOpening={autoOpeningDml}
          todayIso={todayIso}
          canEdit={canEdit}
          readOnly={readOnly}
        />
      ) : store ? (
        store.items.length === 0 && !store.webMeta && !(store.id === "eng" && engineering) ? (
          <p className="rounded-xl border border-slate-200 bg-white p-6 text-base text-slate-600">
            {canEdit && !readOnly
              ? "Belum ada data stok untuk divisi ini. Daftar barang dan stok dikelola langsung di aplikasi (tarikan Google Sheet untuk stok sudah dihentikan)."
              : "Belum ada data stok untuk divisi ini."}
          </p>
        ) : (
          <HkSection
            key={store.id}
            store={isWebStockStore(store.id) ? store.id : "hk"}
            items={(part ?? store).items}
            movements={(part ?? store).movements ?? []}
            usage={(part ?? store).usage}
            syncedAt={synced(store.id)}
            months={store.months}
            activeMonth={store.activeMonth ?? null}
            tab={store.id}
            partId={part?.id}
            short={
              part
                ? `${store.label} ${part.label}`
                : store.group
                  ? `${store.group.label} ${store.label}`
                  : store.label
            }
            title={part ? `${store.title} · ${part.label}` : store.title}
            sheetName={store.sheetName}
            splitNote={store.freeTextDestinations ? STORE_SPLIT_NOTE : ""}
            enableWebInput={!readOnly && Boolean(store.webMeta && todayIso && isWebStockStore(store.id))}
            webMeta={store.webMeta}
            auditLogs={store.auditLogs}
            todayIso={todayIso}
            canEdit={canEdit}
            readOnly={readOnly}
            engineering={store.id === "eng" ? engineering : undefined}
          />
        )
      ) : allowHk ? (
        <HkSection
          key="hk"
          store="hk"
          items={hkPart?.items ?? hkItems}
          movements={hkPart?.movements ?? hkMovements}
          usage={hkPart?.usage ?? hkUsageGroups}
          partId={hkPart?.id}
          short={hkPart ? `Housekeeping ${hkPart.label}` : "Housekeeping (HK)"}
          title={hkPart ? `Housekeeping (HK) · ${hkPart.label}` : "Housekeeping (HK)"}
          syncedAt={synced("hk")}
          months={hkMonths}
          activeMonth={hkActiveMonth}
          enableWebInput={!readOnly}
          webMeta={hkWebMeta}
          auditLogs={hkAuditLogs}
          todayIso={todayIso}
          canEdit={canEdit}
          readOnly={readOnly}
        />
      ) : null}
    </div>
  );
}
