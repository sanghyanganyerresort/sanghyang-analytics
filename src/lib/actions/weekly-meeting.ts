"use server";

import { cache } from "react";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  isDashboardOnlyUser,
  isDataSheetsOnlyUser,
  isReadOnlyUser,
  isStrictDataSheetsOnlyUser,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags, withPropertySupabaseCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL, INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { computeRange } from "@/lib/dashboard/range-data";
import { clampIsoDate } from "@/lib/dashboard/filter-range";
import { groupPurchases, type PurchaseGroup } from "@/lib/dashboard/purchase-groups";
import { NO_FILE, type DateSpan, type RevenueSource } from "@/lib/dashboard/range-report";
import { meetingHasRevenueEvidence, resolveDefaultDashboardMonth } from "@/lib/dashboard/revenue-trend";
import { isDocCountOnlyVhpPurchase } from "@/lib/vhp-cloud/transform";

export interface SavedWeeklyMeeting {
  id: string;
  meeting_date: string;
  period_start: string;
  period_end: string;
  title: string;
  notes: string | null;
  revenue_filename: string;
  purchase_filename: string;
  inventory_filename: string;
  total_revenue: number;
  total_purchase: number;
  total_inventory: number;
  purchase_to_revenue_pct: number;
  inventory_to_revenue_ratio: number;
  has_outlet_inventory: boolean;
  journal_filename?: string | null;
  revenue_source?: "fo" | "journal" | null;
  revenue_exported_at?: string | null;
  journal_exported_at?: string | null;
  purchase_exported_at?: string | null;
  fo_journal_filename?: string | null;
  fo_journal_exported_at?: string | null;
  /** Turnover's last day still had room revenue 0 (VHP had not closed that day). */
  revenue_open_day?: boolean | null;
  version: number;
  created_at: string;
}

export interface FullWeeklyMeetingData {
  meeting: SavedWeeklyMeeting;
  previous: SavedWeeklyMeeting | null;
  outlets: {
    outlet_name: string;
    revenue_amount: number;
    revenue_qty: number;
    revenue_share_pct: number;
    inventory_amount: number | null;
    prev_revenue_amount: number | null;
    /** False when no source covers this outlet for the period (shown as "—", never 0). */
    revenue_available?: boolean;
    revenue_source?: Exclude<RevenueSource, "none"> | null;
  }[];
  suppliers: {
    supplier_name: string;
    purchase_amount: number;
    line_count: number;
  }[];
  /** Every purchased item by VHP article group (range view only). */
  purchaseGroups?: PurchaseGroup[];
  purchaseItems: {
    ingredient_code: string;
    description: string;
    unit: string;
    total_qty: number;
    total_amount: number;
    qty_is_doc_count?: boolean;
  }[];
  inventoryItems: {
    outlet_name: string | null;
    item_code: string | null;
    item_name: string;
    unit: string | null;
    qty: number;
    unit_price: number;
    total_value: number;
  }[];
  outletItems?: {
    outlet_name: string;
    art_no: string | null;
    description: string;
    total_qty: number;
    total_amount: number;
    /** "journal": menu lines; "fo": F/O revenue articles (outlets without a journal). */
    source?: "journal" | "fo";
  }[];
  /** How the period's figures were sourced; present for date-range data. */
  range?: {
    revenueSource: RevenueSource;
    revenueNotes: string[];
    missingOutlets: string[];
    purchaseNotes: string[];
    salesCoverage: DateSpan[];
    purchaseCoverage: DateSpan[];
    journalFilename: string | null;
  };
}

const listWeeklyMeetingsForProperty = cache(async (propertyId: string): Promise<SavedWeeklyMeeting[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["weekly-meetings-list"],
    tags: [CACHE_TAGS.vhpMeetings(propertyId)],
    revalidate: CACHE_TTL.vhp,
    query: async (supabase) => {
      const { data, error } = await supabase
        .from("weekly_meetings")
        .select("*")
        .eq("property_id", propertyId)
        .order("meeting_date", { ascending: false })
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []) as SavedWeeklyMeeting[];
    },
  }),
);

export async function listWeeklyMeetings(): Promise<SavedWeeklyMeeting[]> {
  const me = await currentUser();
  if (!me?.propertyId || isDataSheetsOnlyUser(me.username) || isStrictDataSheetsOnlyUser(me.username)) return [];
  return listWeeklyMeetingsForProperty(me.propertyId);
}

const getWeeklyMeetingDataForProperty = cache(
  async (propertyId: string, meetingKey: string): Promise<FullWeeklyMeetingData | null> =>
    withPropertySupabaseCache({
      propertyId,
      keyParts: ["weekly-meeting-detail", meetingKey],
      tags: [CACHE_TAGS.vhpMeetings(propertyId)],
      revalidate: CACHE_TTL.vhp,
      query: async (supabase) => {
        const meetingId = meetingKey === "__latest__" ? undefined : meetingKey;
        const query = supabase.from("weekly_meetings").select("*").eq("property_id", propertyId);
        const { data: meeting } = meetingId
          ? await query.eq("id", meetingId).maybeSingle()
          : await query.order("meeting_date", { ascending: false }).order("created_at", { ascending: false }).limit(1).maybeSingle();

        if (!meeting) return null;

        const [{ data: prev }, { data: outlets }, { data: suppliers }, { data: purchaseItems }, { data: inventoryItems }, { data: outletItems }] =
          await Promise.all([
            supabase
              .from("weekly_meetings")
              .select("*")
              .eq("property_id", propertyId)
              .lt("period_end", meeting.period_start)
              .order("period_end", { ascending: false })
              .limit(1)
              .maybeSingle(),
            supabase.from("weekly_outlet_metrics").select("*").eq("meeting_id", meeting.id).order("revenue_amount", { ascending: false }),
            supabase.from("weekly_purchase_suppliers").select("*").eq("meeting_id", meeting.id).order("purchase_amount", { ascending: false }),
            supabase.from("weekly_purchase_items").select("*").eq("meeting_id", meeting.id).order("total_amount", { ascending: false }),
            supabase.from("weekly_inventory_items").select("*").eq("meeting_id", meeting.id).order("total_value", { ascending: false }),
            supabase.from("weekly_outlet_items").select("*").eq("meeting_id", meeting.id).order("total_amount", { ascending: false }),
          ]);

        let prevOutletMap = new Map<string, number>();
        if (prev) {
          const { data: prevOutlets } = await supabase
            .from("weekly_outlet_metrics")
            .select("outlet_name, revenue_amount")
            .eq("meeting_id", prev.id);
          prevOutletMap = new Map((prevOutlets ?? []).map((o) => [o.outlet_name, Number(o.revenue_amount)]));
        }

        return {
          meeting: meeting as SavedWeeklyMeeting,
          previous: (prev as SavedWeeklyMeeting | null) ?? null,
          outlets: (outlets ?? []).map((o) => ({
            outlet_name: o.outlet_name,
            revenue_amount: Number(o.revenue_amount),
            revenue_qty: Number(o.revenue_qty),
            revenue_share_pct: Number(o.revenue_share_pct),
            inventory_amount: o.inventory_amount === null ? null : Number(o.inventory_amount),
            prev_revenue_amount: prevOutletMap.get(o.outlet_name) ?? null,
          })),
          suppliers: (suppliers ?? []).map((s) => ({
            supplier_name: s.supplier_name,
            purchase_amount: Number(s.purchase_amount),
            line_count: Number(s.line_count),
          })),
          purchaseItems: (purchaseItems ?? []).map((i) => ({
            ingredient_code: i.ingredient_code,
            description: i.description,
            unit: i.unit,
            total_qty: Number(i.total_qty),
            total_amount: Number(i.total_amount),
            ...(isDocCountOnlyVhpPurchase(meeting.purchase_filename)
              ? { qty_is_doc_count: true }
              : {}),
          })),
          inventoryItems: (inventoryItems ?? []).map((inv) => ({
            outlet_name: inv.outlet_name,
            item_code: inv.item_code,
            item_name: inv.item_name,
            unit: inv.unit,
            qty: Number(inv.qty),
            unit_price: Number(inv.unit_price),
            total_value: Number(inv.total_value),
          })),
          outletItems: (outletItems ?? []).map((it) => ({
            outlet_name: it.outlet_name,
            art_no: it.art_no ?? null,
            description: it.description,
            total_qty: Number(it.total_qty),
            total_amount: Number(it.total_amount),
          })),
        };
      },
    }),
);

export async function getWeeklyMeetingData(meetingId?: string): Promise<FullWeeklyMeetingData | null> {
  const me = await currentUser();
  if (
    !me?.propertyId ||
    isDataSheetsOnlyUser(me.username) ||
    isStrictDataSheetsOnlyUser(me.username) ||
    isDashboardOnlyUser(me.username)
  ) {
    return null;
  }
  return getWeeklyMeetingDataForProperty(me.propertyId, meetingId ?? "__latest__");
}

const READ_ONLY_FORBIDDEN_MESSAGE =
  "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan.";

export async function deleteWeeklyMeeting(meetingId: string, expectedVersion: number): Promise<{ ok: boolean; error?: string }> {
  const me = await currentUser();
  if (!me?.propertyId) return { ok: false, error: "Sesi tidak valid." };
  if (isReadOnlyUser(me.username)) return { ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE };
  if (isDataSheetsOnlyUser(me.username) || isStrictDataSheetsOnlyUser(me.username)) {
    return { ok: false, error: "Anda tidak memiliki izin untuk mengakses fitur ini." };
  }
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("weekly_meetings")
    .delete()
    .eq("id", meetingId)
    .eq("property_id", me.propertyId)
    .eq("version", expectedVersion)
    .select("id");

  if (error) return { ok: false, error: error.message };
  if (!data || data.length === 0) {
    return { ok: false, error: "OCC Conflict (409): Data meeting telah diubah atau sudah dihapus." };
  }

  invalidateTags(INVALIDATION_GROUPS.forVhpMutation(me.propertyId));
  revalidatePath("/");
  revalidatePath("/riwayat");
  revalidatePath("/pengaturan");
  revalidatePath("/marketing");
  revalidatePath("/laporan-resort");
  return { ok: true };
}

export type PresentationPeriodMode = "day" | "range" | "month";

export interface PresentationQueryResult {
  allMeetings: SavedWeeklyMeeting[];
  data: FullWeeklyMeetingData | null;
  matchedCount: number;
  mode: PresentationPeriodMode;
  selectedMeetingId: string;
  startDate: string;
  endDate: string;
  month: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function lastDayOfMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

function shiftDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
}

function resolveMonthBounds(allMeetings: SavedWeeklyMeeting[], month: string): { startDate: string; endDate: string } {
  const startDate = `${month}-01`;
  // Up to the last day with revenue evidence in that month, so month-to-date F/O stays exact even if a purchase-only row exists later.
  const lastRevCovered = allMeetings
    .filter(meetingHasRevenueEvidence)
    .map((m) => m.period_end)
    .filter((d) => d.startsWith(month))
    .sort()
    .pop();
  const lastAnyCovered = allMeetings
    .map((m) => m.period_end)
    .filter((d) => d.startsWith(month))
    .sort()
    .pop();
  return { startDate, endDate: lastRevCovered ?? lastAnyCovered ?? lastDayOfMonth(month) };
}

/**
 * Dashboard and presentation data for any period. A session ("day" mode) is the
 * period of that upload; "range" and "month" are free date ranges. All of them are
 * computed from the daily lines and F/O snapshots by computeRange().
 */
export async function getPresentationData(params: {
  mode?: string;
  meetingId?: string;
  startDate?: string;
  endDate?: string;
  month?: string;
  /** Also compute the previous period of equal length ("vs lalu"; off unless asked). */
  compare?: boolean;
  /** When true (default landing without explicit filter), fall back to the latest month with actual revenue data if target month is empty. */
  fallbackToLatestDataMonth?: boolean;
}): Promise<PresentationQueryResult> {
  const allMeetings = await listWeeklyMeetings();
  const latest = allMeetings[0] ?? null;

  const mode: PresentationPeriodMode = params.mode === "range" || params.mode === "month" ? params.mode : "day";
  const selected = allMeetings.find((m) => m.id === params.meetingId) ?? latest;
  const selectedMeetingId = selected?.id ?? "";
  const requestedMonth =
    params.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month)
      ? params.month
      : (latest?.period_end.slice(0, 7) ?? "");
  let month =
    mode === "month" && params.fallbackToLatestDataMonth && requestedMonth
      ? resolveDefaultDashboardMonth(allMeetings, requestedMonth)
      : requestedMonth;

  let startDate = latest?.period_start ?? "";
  let endDate = latest?.period_end ?? "";
  if (mode === "day" && selected) {
    startDate = selected.period_start;
    endDate = selected.period_end;
  } else if (mode === "range") {
    if (params.startDate && ISO_DATE.test(params.startDate)) startDate = clampIsoDate(params.startDate);
    if (params.endDate && ISO_DATE.test(params.endDate)) endDate = clampIsoDate(params.endDate);
    if (endDate < startDate) [startDate, endDate] = [endDate, startDate];
  } else if (mode === "month" && month) {
    const bounds = resolveMonthBounds(allMeetings, month);
    startDate = bounds.startDate;
    endDate = bounds.endDate;
  }

  const empty = { allMeetings, data: null, matchedCount: 0, mode, selectedMeetingId, startDate, endDate, month };
  const me = await currentUser();
  if (!latest || !me?.propertyId || isDataSheetsOnlyUser(me.username) || isStrictDataSheetsOnlyUser(me.username)) return empty;

  let overlapping = allMeetings.filter((m) => m.period_start <= endDate && m.period_end >= startDate);
  let data = await getRangeMeetingData(me.propertyId, allMeetings, startDate, endDate, overlapping[0] ?? selected ?? latest, params.compare === true);

  // If the current calendar month still has zero actual revenue rows (e.g. 1 Jan before Night Audit),
  // fall back automatically to the latest earlier month that has actual revenue data.
  if (
    mode === "month" &&
    params.fallbackToLatestDataMonth &&
    month &&
    (!data || data.range?.revenueSource === "none")
  ) {
    const fallbackMonth = resolveDefaultDashboardMonth(allMeetings, month, { strictBefore: month });
    if (fallbackMonth && fallbackMonth !== month) {
      month = fallbackMonth;
      const bounds = resolveMonthBounds(allMeetings, month);
      startDate = bounds.startDate;
      endDate = bounds.endDate;
      overlapping = allMeetings.filter((m) => m.period_start <= endDate && m.period_end >= startDate);
      data = await getRangeMeetingData(
        me.propertyId,
        allMeetings,
        startDate,
        endDate,
        overlapping[0] ?? selected ?? latest,
        params.compare === true,
      );
    }
  }

  return { allMeetings, data, matchedCount: overlapping.length, mode, selectedMeetingId, startDate, endDate, month };
}

const getInventoryItemsForMeeting = cache(async (propertyId: string, meetingId: string): Promise<Record<string, unknown>[]> =>
  withPropertySupabaseCache({
    propertyId,
    keyParts: ["weekly-inventory-items", meetingId],
    tags: [CACHE_TAGS.vhpMeetings(propertyId)],
    revalidate: CACHE_TTL.vhp,
    query: async (supabase) => {
      const { data, error } = await supabase
        .from("weekly_inventory_items")
        .select("*")
        .eq("meeting_id", meetingId)
        .order("total_value", { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []) as Record<string, unknown>[];
    },
  }),
);

async function getRangeMeetingData(
  propertyId: string,
  meetings: SavedWeeklyMeeting[],
  start: string,
  end: string,
  anchor: SavedWeeklyMeeting,
  compare: boolean,
): Promise<FullWeeklyMeetingData | null> {
  const length = daysBetween(start, end);
  const prevEnd = shiftDays(start, -1);
  const prevStart = shiftDays(prevEnd, -(length - 1));
  const invMeeting = meetings.find((m) => m.inventory_filename !== NO_FILE && m.period_end <= end) ?? null;

  const [range, prev, invItems] = await Promise.all([
    computeRange(propertyId, meetings, start, end),
    // The previous period only feeds comparisons (presentation deck); the dashboard skips it.
    compare ? computeRange(propertyId, meetings, prevStart, prevEnd) : Promise.resolve(null),
    invMeeting ? getInventoryItemsForMeeting(propertyId, invMeeting.id) : Promise.resolve([] as Record<string, unknown>[]),
  ]);

  if (range.revenue.source === "none" && range.purchase.total === 0 && !invMeeting) return null;

  const totalRevenue = range.revenue.total;
  const totalPurchase = range.purchase.total;
  const totalInventory = invMeeting ? Number(invMeeting.total_inventory) : 0;
  const prevAvailable = prev !== null && prev.revenue.source !== "none";
  const prevOutlet = new Map((prev?.revenue.outlets ?? []).map((o) => [o.outlet_name, o.revenue]));

  const meeting: SavedWeeklyMeeting = {
    ...anchor,
    title: `Periode ${start} s.d. ${end}`,
    period_start: start,
    period_end: end,
    total_revenue: totalRevenue,
    total_purchase: totalPurchase,
    total_inventory: totalInventory,
    purchase_to_revenue_pct: totalRevenue > 0 ? (totalPurchase / totalRevenue) * 100 : 0,
    inventory_to_revenue_ratio: totalRevenue > 0 ? totalInventory / totalRevenue : 0,
    inventory_filename: invMeeting?.inventory_filename ?? NO_FILE,
    has_outlet_inventory: invMeeting?.has_outlet_inventory ?? false,
  };

  return {
    meeting,
    previous: prevAvailable
      ? { ...anchor, id: "previous", period_start: prevStart, period_end: prevEnd, total_revenue: prev.revenue.total, total_purchase: prev.purchase.total }
      : null,
    outlets: range.revenue.outlets.map((o) => ({
      outlet_name: o.outlet_name,
      revenue_amount: o.revenue ?? 0,
      revenue_available: o.revenue !== null,
      revenue_source: o.source,
      revenue_qty: o.qty,
      revenue_share_pct: totalRevenue > 0 && o.revenue !== null ? (o.revenue / totalRevenue) * 100 : 0,
      inventory_amount: null,
      prev_revenue_amount: prevAvailable ? (prevOutlet.get(o.outlet_name) ?? null) : null,
    })),
    suppliers: range.purchase.suppliers,
    purchaseItems: range.purchase.items.slice(0, 15),
    purchaseGroups: groupPurchases(range.purchase.items),
    inventoryItems: (invItems ?? []).map((inv) => ({
      outlet_name: (inv.outlet_name as string | null) ?? null,
      item_code: (inv.item_code as string | null) ?? null,
      item_name: String(inv.item_name),
      unit: (inv.unit as string | null) ?? null,
      qty: Number(inv.qty),
      unit_price: Number(inv.unit_price),
      total_value: Number(inv.total_value),
    })),
    outletItems: range.items,
    range: {
      revenueSource: range.revenue.source,
      revenueNotes: range.revenue.notes,
      missingOutlets: range.revenue.missingOutlets,
      purchaseNotes: range.purchase.notes,
      salesCoverage: range.salesCoverage,
      purchaseCoverage: range.purchaseCoverage,
      journalFilename: meetings.find((m) => m.journal_filename && m.period_start <= end && m.period_end >= start)?.journal_filename ?? null,
    },
  };
}
