// Navigasi halaman Marketing yang dipanggil di server (page.tsx) maupun komponen klien.

import {
  isRestrictedMarketingQuery,
  isRestrictedMarketingTabKey,
} from "@/lib/auth/capabilities";
import { OUTLET_TABS, type OutletChoice } from "@/lib/marketing/market-intelligence-types";

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export type MarketingSectionId = "iklan" | "google" | "tiktok" | "insight-pasar" | "media-sosial" | "strategy";
export type MarketingInsightViewId = "ringkasan" | "kata-tamu" | "kompetitor" | "harga" | "promo" | "berita";
export type LegacyMarketingInsightViewId = MarketingInsightViewId | "langkah" | "sosmed";
export type UnifiedMarketingTabKey =
  | `insight:${MarketingInsightViewId}`
  | "media-sosial"
  | "iklan"
  | "strategy";

export interface UnifiedMarketingTabItem {
  key: UnifiedMarketingTabKey;
  label: string;
  href: string;
}

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

const isOutletChoice = (value: string | undefined): value is OutletChoice =>
  Boolean(value && OUTLET_TABS.some((t) => t.key === value));

function appendValidRange(params: URLSearchParams, query: Record<string, string | string[] | undefined>) {
  const startDate = first(query.startDate);
  const endDate = first(query.endDate);
  if (startDate && endDate && ISO_DAY.test(startDate) && ISO_DAY.test(endDate) && startDate <= endDate) {
    params.set("startDate", startDate);
    params.set("endDate", endDate);
  }
}

/**
 * Alamat pengganti untuk tautan lama ke bagian yang sudah dilebur, atau null bila bagiannya masih ditangani langsung.
 * Periode tanggal yang sah tetap dibawa.
 */
export function legacyMarketingHref(query: Record<string, string | string[] | undefined>): string | null {
  const bagian = first(query.bagian);
  if (bagian === "sosmed") {
    const params = new URLSearchParams({ bagian: "media-sosial" });
    appendValidRange(params, query);
    return `/marketing?${params.toString()}`;
  }
  if (bagian === "meta") {
    const params = new URLSearchParams({ bagian: "iklan", lihat: "tiktok" });
    appendValidRange(params, query);
    return `/marketing?${params.toString()}`;
  }
  if (bagian === "insight-pasar" && first(query.lihat) === "sosmed") {
    const params = new URLSearchParams({ bagian: "media-sosial" });
    const outlet = first(query.outlet);
    if (isOutletChoice(outlet)) params.set("lihat", outlet);
    params.set("tab", "kompetitor");
    appendValidRange(params, query);
    return `/marketing?${params.toString()}`;
  }
  return null;
}

/**
 * Mengembalikan URL fallback bersih ke tab `ringkasan` bila pengguna tanpa izin penuh
 * mencoba membuka tab/bagian terbatas (`Kompetitor`, `Berita`, `Iklan`, `Strategy`, termasuk
 * tautan lama `?tab=*` / `?bagian=meta|google|tiktok|strategy`). Outlet & periode sah tetap dibawa.
 */
export function restrictedMarketingFallbackHref(
  query: Record<string, string | string[] | undefined>,
  allowRestrictedTabs: boolean,
): string | null {
  if (allowRestrictedTabs) return null;
  if (!isRestrictedMarketingQuery(query)) return null;

  const params = new URLSearchParams({ bagian: "insight-pasar", lihat: "ringkasan" });
  const outlet = first(query.outlet);
  if (isOutletChoice(outlet)) params.set("outlet", outlet);
  appendValidRange(params, query);
  return `/marketing?${params.toString()}`;
}

export function buildMarketingQueryHref(
  base: { bagian: MarketingSectionId; lihat?: string; outlet?: OutletChoice; tab?: string },
  range?: { isCustomRange?: boolean; startDate?: string; endDate?: string },
): string {
  const params = new URLSearchParams();
  params.set("bagian", base.bagian);
  if (base.lihat) params.set("lihat", base.lihat);
  if (base.outlet) params.set("outlet", base.outlet);
  if (base.tab) params.set("tab", base.tab);
  if (
    range?.isCustomRange &&
    range.startDate &&
    range.endDate &&
    ISO_DAY.test(range.startDate) &&
    ISO_DAY.test(range.endDate) &&
    range.startDate <= range.endDate
  ) {
    params.set("startDate", range.startDate);
    params.set("endDate", range.endDate);
  }
  return `/marketing?${params.toString()}`;
}

/**
 * Satu bilah 9 tab garis bawah terpadu ala halaman riset Pluang:
 * Ringkasan, Kata Tamu, Kompetitor, Harga, Promo & Event, Berita, Media Sosial, Iklan, dan Strategy.
 */
export function buildUnifiedMarketingTabs(opts: {
  outlet?: OutletChoice;
  isCustomRange?: boolean;
  startDate?: string;
  endDate?: string;
  allowRestrictedTabs?: boolean;
}): UnifiedMarketingTabItem[] {
  const { outlet, isCustomRange, startDate, endDate, allowRestrictedTabs = true } = opts;
  const range = { isCustomRange, startDate, endDate };
  const insightHref = (lihat: MarketingInsightViewId) =>
    buildMarketingQueryHref({ bagian: "insight-pasar", lihat, outlet }, range);

  const allTabs: UnifiedMarketingTabItem[] = [
    { key: "insight:ringkasan", label: "Ringkasan", href: insightHref("ringkasan") },
    { key: "insight:kata-tamu", label: "Kata Tamu", href: insightHref("kata-tamu") },
    { key: "insight:kompetitor", label: "Kompetitor", href: insightHref("kompetitor") },
    { key: "insight:harga", label: "Harga", href: insightHref("harga") },
    { key: "insight:promo", label: "Promo & Event", href: insightHref("promo") },
    { key: "insight:berita", label: "Berita", href: insightHref("berita") },
    {
      key: "media-sosial",
      label: "Media Sosial",
      href: buildMarketingQueryHref({ bagian: "media-sosial", lihat: outlet }, range),
    },
    {
      key: "iklan",
      label: "Iklan",
      href: buildMarketingQueryHref({ bagian: "iklan", lihat: "google" }, range),
    },
    {
      key: "strategy",
      label: "Strategy",
      href: buildMarketingQueryHref({ bagian: "strategy", outlet }, range),
    },
  ];

  return allowRestrictedTabs
    ? allTabs
    : allTabs.filter((tab) => !isRestrictedMarketingTabKey(tab.key));
}

export function activeUnifiedMarketingTabKey(
  section: MarketingSectionId,
  insightView: LegacyMarketingInsightViewId = "ringkasan",
): UnifiedMarketingTabKey {
  if (section === "google" || section === "tiktok" || section === "iklan") return "iklan";
  if (section === "insight-pasar") {
    if (insightView === "sosmed") return "media-sosial";
    if (insightView === "langkah") return "insight:berita";
    return `insight:${insightView}`;
  }
  return section;
}
