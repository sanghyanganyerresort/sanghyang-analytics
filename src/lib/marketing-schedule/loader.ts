import "server-only";

import { db } from "@/lib/db";
import { todayISO } from "@/lib/format-date";
import { classifyCampaignCategory } from "./campaign-category";
import { listScheduleItemsAndSourceRefs, type ScheduleDbClient } from "./repository";
import {
  collectTrackedSocialPromos,
  projectExpiredSocialSyncItems,
  type CollectTrackedSocialPromosResult,
} from "./social-sync";
import type {
  MarketingScheduleItem,
  MarketingSchedulePayload,
  ScheduleOutletKey,
  SocialSyncMeta,
} from "./types";

export interface LoadMarketingScheduleParams {
  propertyId: string;
  username: string;
  displayName: string;
  canEdit: boolean;
  defaultOutletKey: ScheduleOutletKey;
  includeLiveMeta?: boolean;
  preloadedCollected?: CollectTrackedSocialPromosResult;
}

/**
 * Memuat payload lengkap Jadwal Marketing (Gantt Chart) secara murni baca-saja (ZERO DB WRITE pada GET):
 * menggabungkan baris aktif tersimpan di `public.marketing_schedule_items` dengan promo/event media sosial
 * tahun 2026+ yang belum pernah dipersist maupun diarsipkan (sebagai item virtual deterministik `virtual:<sourceRef>`
 * dengan jaminan 100% ID unik tanpa zombie).
 */
export async function loadMarketingSchedulePayload(
  params: LoadMarketingScheduleParams,
  deps?: {
    client?: ScheduleDbClient;
    todayIso?: string;
    listItemsAndRefs?: typeof listScheduleItemsAndSourceRefs;
  },
): Promise<MarketingSchedulePayload> {
  const client = deps?.client ?? db;
  const includeLiveMeta = params.includeLiveMeta ?? true;
  const todayWib = deps?.todayIso?.trim() || todayISO();
  const listItems = deps?.listItemsAndRefs ?? listScheduleItemsAndSourceRefs;

  const [{ items: persistedItems, knownSourceRefs }, collected] = await Promise.all([
    listItems(params.propertyId, client),
    params.preloadedCollected
      ? Promise.resolve(params.preloadedCollected)
      : collectTrackedSocialPromos(params.propertyId, { client, includeLiveMeta }),
  ]);

  const seenIds = new Set<string>();
  const uniquePersistedItems: MarketingScheduleItem[] = [];
  let persistedSocialCount = 0;
  for (const item of persistedItems) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    const resolvedCategory = classifyCampaignCategory({
      itemKind: item.itemKind,
      campaignCategory: item.campaignCategory,
      title: item.title,
      description: item.description,
      channel: item.channel,
      outletKey: item.outletKey,
      sourcePlatform: item.sourcePlatform,
    });
    uniquePersistedItems.push(
      item.campaignCategory === resolvedCategory
        ? item
        : { ...item, campaignCategory: resolvedCategory },
    );
    if (item.sourceRef) {
      knownSourceRefs.add(item.sourceRef);
    }
    if (item.sourceType === "social_sync") {
      persistedSocialCount += 1;
    }
  }

  const virtualItems: MarketingScheduleItem[] = [];
  for (const cand of collected.candidates) {
    if (knownSourceRefs.has(cand.sourceRef)) continue;
    const virtualId = `virtual:${cand.sourceRef}`;
    if (seenIds.has(virtualId)) continue;
    seenIds.add(virtualId);
    knownSourceRefs.add(cand.sourceRef);
    virtualItems.push({
      id: virtualId,
      propertyId: params.propertyId,
      parentId: null,
      dependsOnId: null,
      outletKey: cand.outletKey,
      itemKind: cand.itemKind,
      campaignCategory: cand.campaignCategory,
      vhpTargets: [],
      title: cand.title,
      description: cand.description,
      startDate: cand.startDate,
      endDate: cand.endDate,
      status: cand.status,
      progressPct: cand.progressPct,
      picName: "",
      channel: cand.channel,
      sourceType: "social_sync",
      sourcePlatform: cand.sourcePlatform,
      sourceRef: cand.sourceRef,
      sourceUrl: cand.sourceUrl,
      userEdited: false,
      sortOrder: 0,
      version: 1,
      createdBy: "social_sync",
      updatedBy: "social_sync",
      createdAt: collected.checkedAt,
      updatedAt: collected.checkedAt,
      isVirtualSocial: true,
    });
  }

  const socialMeta: SocialSyncMeta = {
    trackedCount: collected.candidates.length,
    persistedSocialCount,
    liveVirtualCount: virtualItems.length,
    metaConnectedAccounts: collected.metaConnectedAccounts,
    metaNote: collected.metaNote,
    checkedAt: collected.checkedAt,
  };

  const items = projectExpiredSocialSyncItems([...uniquePersistedItems, ...virtualItems], todayWib);

  return {
    items,
    socialMeta,
    canEdit: params.canEdit,
    defaultOutletKey: params.defaultOutletKey,
    currentUsername: params.username,
    currentDisplayName: params.displayName,
    todayIso: todayWib,
  };
}
