/**
 * Ringkasan Knowledge Graph yang ikut dikirim ke setiap panggilan AI lewat lib/gemini.ts (keputusan pemilik 27 Nov 2026:
 * semua yang memanggil AI memakai Knowledge Graph, terlepas dari toggle menu Knowledge Graph di Pengaturan yang hanya
 * menampilkan atau menyembunyikan halamannya). Bahannya konteks yang sama dengan analisis outlet Insight Pasar
 * (buildOutletKnowledgeContext) untuk 30 hari terakhir: data pasar dan sinyal operasional VHP dalam persen, arah, porsi,
 * dan peringkat, tanpa nominal omset rupiah (ADR-014).
 */
import { humanizeDashes } from "../humanize-text";
import { presetRange, rangeLabel } from "../market/date-range";
import { buildKnowledgeGraph } from "./build";
import { buildOutletKnowledgeContext, type OutletKnowledgeContext } from "./context";
import type { OutletPromoImpactSignal, VhpCloudLiveSummary } from "./types";

const OWN_OUTLETS = ["resort", "sunset-grill", "dragon-beach-club", "dbistro", "dbar", "dspa"] as const;
/** Kompetitor, promo, dampak promo sosmed, dan menu per outlet yang ikut dikirim; cukup untuk latar belakang tanpa membengkakkan tiap permintaan. */
const MAX_COMPETITORS = 5;
const MAX_PROMOS = 3;
const MAX_PROMO_IMPACTS = 5;
const MAX_MENUS = 5;
/**
 * Satu proses (job malam, skrip, atau instans server) membangun ringkasan paling sering sekali per 30 menit; job malam
 * memanggil AI lebih dari seratus kali dan secara eksplisit membersihkan memo sebelum langkah analisis_graf.
 */
const MEMO_MS = 30 * 60 * 1000;

const pct = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) ? `${n.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%` : null);
const qty = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("id-ID", { maximumFractionDigits: n > 0 && n < 1 ? 2 : 1 }) : null;
const joinParts = (parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join("; ");

function cleanGroundingText(raw: string): string {
  return humanizeDashes(
    raw
      .replace(/\b(?:Rp\.?|IDR)\s*[\d.,]+(?:\s*(?:miliar|milyar|juta|jt|ribu|rb|k|m)\b)?(?:\s*(?:nett|net|\+\+|\+))?/gi, "")
      .replace(/\bRp\.?\b/gi, "")
      .replace(/\(\s*(?:dibaca|hasil|saran|laporan|menurut|sumber(?:\s+foto\s+menu)?\s+dibaca|sumber)?\s*(?:oleh\s+)?(?:gemini\s+[\d.]+(?:\s+flash[- ]lite)?|gemini|flash[- ]lite|flash\s+lite|claude|openai|chatgpt|gpt-?[\d\w]*|llm|crawl4ai|playwright)[^)]*\)/gi, "")
      .replace(/\b(gemini\s+[\d.]+(?:\s+flash[- ]lite)?|gemini|flash[- ]lite|flash\s+lite|claude|openai|chatgpt|gpt-?[\d\w]*|llm|crawl4ai|playwright)\b/gi, ""),
  )
    .replace(/\(\s*(?:median|lantai|plafon|p25|p75|harga|tarif)?\s*[,;·:-]?\s*\)/gi, "")
    .replace(/,\s*akhir\s+pekan\s*(?=[;.|)]|$)/gi, "")
    .replace(/\s+([,;:])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function cleanStrategyNotesForGrounding(notes: readonly string[]): string[] {
  const out: string[] = [];
  for (const note of notes) {
    // Baris koridor harga yang seluruh angkanya adalah rupiah pasar menghasilkan fragmen kosong bila Rp dihapus;
    // pertahankan judul strategi & catatan non-rupiah agar konteks AI tetap utuh dan tidak patah.
    if (/Lantai\s+P25\s+hari\s+biasa\b/i.test(note) && /\bRp\.?\s*[\d.,]+/i.test(note)) {
      continue;
    }
    const cleaned = cleanGroundingText(note).replace(/[:;,\s]+$/, "").trim();
    if (cleaned.length >= 4 && !out.includes(cleaned)) out.push(cleaned);
    if (out.length >= 3) break;
  }
  return out;
}

function formatImpactStatus(s: OutletPromoImpactSignal): string {
  if (s.changePct !== null && s.direction) {
    if (s.direction === "sama") return "sama 0%";
    const signed = `${s.changePct > 0 ? "+" : ""}${pct(s.changePct)}`;
    return `${s.direction} ${signed}`;
  }
  switch (s.effectState) {
    case "baru-terjual":
      return "baru terjual";
    case "belum-terjual":
      return "0 terjual";
    case "menunggu":
      return "menunggu data VHP";
    case "tanpa-pembanding":
      return "tanpa pembanding";
    case "menu-tidak-cocok":
      return "menu belum cocok";
    default:
      return s.effectState;
  }
}

function promoImpactLine(ctx: OutletKnowledgeContext): string | null {
  const p = ctx.sanghyang;
  if (!p || !p.promoImpactSignals.length) return null;
  const items = p.promoImpactSignals.slice(0, MAX_PROMO_IMPACTS).map((s) => {
    const tag = s.entryKind === "event" ? "Event" : "Promo";
    const unit = s.unitLabel ?? "porsi";
    const details = joinParts([
      formatImpactStatus(s),
      s.matchedSharePct !== null && `porsi omset promo ${pct(s.matchedSharePct)}`,
      s.entryKind === "promo" &&
        s.activeDailyAvgQty !== null &&
        `laju ${qty(s.activeDailyAvgQty)} ${unit}/hari${s.beforeDailyAvgQty !== null ? ` vs ${qty(s.beforeDailyAvgQty)} ${unit}/hari` : ""}`,
      s.matchedMenus.length > 0 && `menu cocok: ${s.matchedMenus.slice(0, 3).join(", ")}`,
      `periode ${s.periodFrom} s.d. ${s.periodTo}`,
      s.comparisonLabel ? `pembanding ${s.comparisonLabel}` : `pembanding ${s.comparisonFrom} s.d. ${s.comparisonTo}`,
    ]);
    return cleanGroundingText(`[${tag}] ${s.title} (${details})`);
  });
  return `- ${cleanGroundingText(p.label)}: ${items.join("; ")}`;
}

function outletLine(ctx: OutletKnowledgeContext): string | null {
  const p = ctx.sanghyang;
  if (!p) return null;
  const sig = p.internalSignals;
  const perf = sig?.performance;
  const stay = sig?.resortStay;
  const menu = sig?.menuHealth;
  const promo = sig?.promoAudit;
  const acq = sig?.acquisition;
  const purch = sig?.purchase;
  const inv = sig?.inventory;
  const hasDeepDailyInv = (ctx.vhpDeepSummary?.dailyInventory?.totalStores ?? 0) > 0;
  const strategyNotes = cleanStrategyNotesForGrounding(p.strategyNotes);
  return cleanGroundingText(
    `- ${p.label}: ${joinParts([
      p.ratingFact,
      perf &&
        `kinerja VHP ${perf.month}: ${joinParts([
          pct(perf.momGrowthPct) && `pertumbuhan ${pct(perf.momGrowthPct)} dibanding tanggal setara bulan lalu`,
          pct(perf.targetAchievementPct) && `capaian target ${pct(perf.targetAchievementPct)}`,
          perf.status && `status ${perf.status.replace("_", " ")}`,
          pct(perf.contributionSharePct) && `porsi ${pct(perf.contributionSharePct)} dari 6 outlet`,
        ])}`,
      stay &&
        `okupansi ${pct(stay.occPct) ?? "belum ada data"} (bulan lalu ${pct(stay.prevOccPct) ?? "belum ada data"}); segmen tamu FIT ${pct(stay.segmentMixPct.fit)}, walk-in ${pct(stay.segmentMixPct.walkIn)}, OTA ${pct(stay.segmentMixPct.ota)}, korporat ${pct(stay.segmentMixPct.corp)}, lainnya ${pct(stay.segmentMixPct.other)}`,
      stay &&
        stay.roomTypesByShare.length > 0 &&
        `tipe kamar terjual: ${stay.roomTypesByShare.slice(0, MAX_MENUS).map((r) => `${r.name} ${pct(r.nightsSharePct)} malam`).join(", ")}`,
      p.officialRoomTypes.length > 0 &&
        `tipe kamar resmi (${p.officialRoomTypes.length}): ${p.officialRoomTypes.slice(0, 6).join(" | ")}`,
      menu &&
        menu.topMenus.length > 0 &&
        `menu terlaris (porsi penjualan): ${menu.topMenus.slice(0, MAX_MENUS).map((m) => `${m.description} ${pct(m.salesSharePct)}`).join(", ")}`,
      menu && `menu lambat ${menu.slowMenuCount}, menu tidak terjual 90 hari ${menu.deadMenuCount}`,
      p.pricing.menuItemCount > 0 && `${p.pricing.menuItemCount} item menu tercatat`,
      promo && promo.totalAudited > 0 && `audit promo: ${promo.naikCount} menaikkan penjualan, ${promo.tidakNaikCount} tidak, dari ${promo.totalAudited}`,
      acq?.waClosingRatePct !== null && acq?.waClosingRatePct !== undefined && `closing WhatsApp ${pct(acq.waClosingRatePct)}`,
      purch &&
        `pembelian VHP ${purch.month}: ${purch.divisions
          .slice(0, 3)
          .map((d) => `${d.division} ${pct(d.sharePct)}${d.budgetUsedPct !== null ? ` (budget ${pct(d.budgetUsedPct)})` : ""}`)
          .join(", ")}${purch.momChangePct !== null ? `; MoM ${purch.momChangePct >= 0 ? "+" : ""}${pct(purch.momChangePct)}` : ""}`,
      inv &&
        inv.stores.length > 0 &&
        (hasDeepDailyInv
          ? inv.topLocationsOverall.length > 0 &&
            `tujuan pemakaian gudang terbanyak: ${inv.topLocationsOverall.slice(0, 3).map((l) => `${l.location} ${pct(l.sharePct)}`).join(", ")}`
          : `stok gudang: ${inv.connectedCount} unit tersambung${inv.notConnectedNames.length > 0 ? ` (belum tersambung: ${inv.notConnectedNames.join(", ")})` : ""}${inv.topLocationsOverall.length > 0 ? `, tujuan terbanyak ${inv.topLocationsOverall.slice(0, 3).map((l) => `${l.location} ${pct(l.sharePct)}`).join(", ")}` : ""}`),
      inv &&
        inv.stores.length === 0 &&
        inv.outletLocationUsage.length > 0 &&
        `pemakaian gudang: ${inv.outletLocationUsage.slice(0, 2).map((u) => `${pct(u.sharePct)} dari ${u.storeName}`).join(", ")}`,
      p.social.accounts.length > 0 &&
        `sosmed resmi (${p.social.accounts.join(", ")}): ${joinParts([p.social.followersText, p.social.postsCount > 0 && `${p.social.postsCount} postingan`, p.social.likesText])}`,
      p.activePromos.length > 0 && `promo/event berjalan: ${p.activePromos.slice(0, MAX_PROMOS).map((x) => x.title).join(" | ")}`,
      p.facilities.length > 0 && `fasilitas: ${p.facilities.slice(0, MAX_PROMOS + 2).join(", ")}`,
      strategyNotes.length > 0 && `target/strategi: ${strategyNotes.join("; ")}`,
    ])}`,
  );
}

function competitorLine(ctx: OutletKnowledgeContext): string | null {
  const label = ctx.sanghyang?.label ?? ctx.outletKey;
  const list = ctx.competitors.filter((c) => c.role === "pesaing").slice(0, MAX_COMPETITORS);
  if (!list.length) return null;
  return cleanGroundingText(
    `- ${label}: ${list
      .map((c) =>
        joinParts([
          `${c.name}${c.roadKm ? ` (${c.roadKm})` : ""}`,
          c.ratingFact,
          c.reviewSentiment,
          c.holisticScore !== null && `skor kemiripan ${c.holisticScore}`,
          c.roomTypes &&
            c.roomTypes.length > 0 &&
            `kamar: ${c.roomTypes
              .filter((r) => !/^spesifikasi situs resmi/i.test(r))
              .slice(0, 2)
              .join("; ") || c.roomTypes.slice(0, 2).join("; ")}`,
          c.reviewThemes.length > 0 &&
            `tema ulasan: ${c.reviewThemes.slice(0, 3).map((t) => `${t.theme} (${t.total}, ${t.negative} neg)`).join(", ")}`,
          c.activePromos.length > 0 && `promo: ${c.activePromos.slice(0, 2).map((p) => p.title).join(", ")}`,
          c.facilities.length > 0 && `fasilitas: ${c.facilities.slice(0, 3).join(", ")}`,
          c.socialSummary?.[0],
        ]),
      )
      .join("; ")}`,
  );
}

/** Teks ringkasan dari konteks per outlet; fungsi murni supaya isinya bisa diuji tanpa basis data. */
export function formatKnowledgeGraphGrounding(
  contexts: OutletKnowledgeContext[],
  builtAtWib: string,
  vhpCloudSync?: VhpCloudLiveSummary | null,
): string {
  const first = contexts[0];
  const pnl = contexts.find((c) => c.pnlSummary)?.pnlSummary ?? first?.pnlSummary;
  const ads = contexts.find((c) => c.adsAndBookings)?.adsAndBookings ?? first?.adsAndBookings;
  const effectiveVhpSync = vhpCloudSync ?? contexts.find((c) => c.vhpCloudSync)?.vhpCloudSync;
  const vhpDeep = contexts.find((c) => c.vhpDeepSummary)?.vhpDeepSummary ?? first?.vhpDeepSummary;
  const guestDemo = contexts.find((c) => c.guestDemographics)?.guestDemographics ?? first?.guestDemographics;
  const tiktokStudio = contexts.find((c) => c.tiktokStudio)?.tiktokStudio ?? first?.tiktokStudio;
  const eng = contexts.find((c) => c.engineeringSummary)?.engineeringSummary ?? first?.engineeringSummary;
  const forecast = contexts.find((c) => c.forecastSummary)?.forecastSummary ?? first?.forecastSummary;
  const bridgeCount = Math.max(0, ...contexts.map((c) => c.internalExternalBridgeCount ?? 0));
  const bridgeSeen = new Set<string>();
  const topBridges: { from: string; to: string; label: string; weight: number }[] = [];
  for (const ctx of contexts) {
    for (const b of ctx.weightedSynthesis?.internalExternalBridges ?? []) {
      const k = `${b.from}|${b.to}|${b.label}`;
      if (bridgeSeen.has(k)) continue;
      bridgeSeen.add(k);
      topBridges.push(b);
    }
  }
  topBridges.sort(
    (a, b) =>
      b.weight - a.weight ||
      a.from.localeCompare(b.from, "id") ||
      a.to.localeCompare(b.to, "id") ||
      a.label.localeCompare(b.label, "id"),
  );
  const newsSeen = new Set<string>();
  const newsItems: NonNullable<OutletKnowledgeContext["newsSignals"]> = [];
  for (const ctx of contexts) {
    for (const item of ctx.newsSignals ?? []) {
      const k = `${item.title}|${item.publishedAt ?? ""}`;
      if (newsSeen.has(k)) continue;
      newsSeen.add(k);
      newsItems.push(item);
    }
  }
  const promoImpactLines = contexts.map(promoImpactLine).filter((l): l is string => l !== null);
  const vhpSyncLine = effectiveVhpSync
    ? cleanGroundingText(
        joinParts([
          `status ${effectiveVhpSync.status === "ok" ? "aktif normal" : effectiveVhpSync.status === "partial" ? "aktif dengan catatan" : "gangguan"}`,
          effectiveVhpSync.businessDate && `tanggal bisnis VHP ${effectiveVhpSync.businessDate}`,
          effectiveVhpSync.latestAuditDate && `Night Audit terakhir ${effectiveVhpSync.latestAuditDate}`,
          effectiveVhpSync.streams && effectiveVhpSync.streams.length > 0 && `aliran aktif: ${effectiveVhpSync.streams.map((s) => s.stream).join(", ")}`,
          effectiveVhpSync.occupancySummary &&
            effectiveVhpSync.occupancySummary.sleepingRooms > 0 &&
            `okupansi live ${effectiveVhpSync.occupancySummary.inHouse}/${effectiveVhpSync.occupancySummary.sleepingRooms} kamar tidur (${pct((effectiveVhpSync.occupancySummary.inHouse / effectiveVhpSync.occupancySummary.sleepingRooms) * 100)}), ${effectiveVhpSync.occupancySummary.reservedFuture} reservasi mendatang`,
          effectiveVhpSync.hkStatusCounts &&
            Object.keys(effectiveVhpSync.hkStatusCounts).length > 0 &&
            `status kamar HK: ${Object.entries(effectiveVhpSync.hkStatusCounts).map(([k, v]) => `${k} ${v}`).join(", ")}`,
          effectiveVhpSync.roomCategories &&
            effectiveVhpSync.roomCategories.length > 0 &&
            `kategori kamar VHP (${effectiveVhpSync.roomCategories.length}): ${effectiveVhpSync.roomCategories.map((c) => `${c.code} ${c.maxRooms} unit`).join(", ")}`,
          effectiveVhpSync.reportArchiveSummary &&
            `arsip laporan ${effectiveVhpSync.reportArchiveSummary.daysArchived} hari s.d. ${effectiveVhpSync.reportArchiveSummary.latestArchiveDate ?? "-"}${typeof effectiveVhpSync.reportArchiveSummary.outOfOrderRooms === "number" ? `, OOO ${effectiveVhpSync.reportArchiveSummary.outOfOrderRooms} unit` : ""}${typeof effectiveVhpSync.reportArchiveSummary.recipesCount === "number" ? `, ${effectiveVhpSync.reportArchiveSummary.recipesCount} resep` : ""}${typeof effectiveVhpSync.reportArchiveSummary.inventoryArticlesCount === "number" ? `, ${effectiveVhpSync.reportArchiveSummary.inventoryArticlesCount} artikel inventaris` : ""}`,
        ]),
      )
    : null;
  const pnlLine = pnl
    ? cleanGroundingText(
        joinParts([
          `bulan ${pnl.latestMonth} (${pnl.latestStatus})`,
          `${pnl.closedMonthsCount}/${pnl.totalMonthsCount} bulan GL final`,
          `porsi divisi Room ${pct(pnl.divisionSharePct.room)}, F&B ${pct(pnl.divisionSharePct.fnb)}, Lainnya ${pct(pnl.divisionSharePct.others)}`,
          pnl.marginsPct.grossMarginPct !== null && `Gross Margin ${pct(pnl.marginsPct.grossMarginPct)}`,
          pnl.marginsPct.gopMarginPct !== null && `GOP Margin ${pct(pnl.marginsPct.gopMarginPct)}`,
          pnl.marginsPct.netMarginPct !== null && `Net Margin ${pct(pnl.marginsPct.netMarginPct)}`,
          pnl.outletSharePct.length > 0 &&
            `kontribusi outlet: ${pnl.outletSharePct.slice(0, 5).map((o) => `${o.name} ${pct(o.revenueSharePct)}${o.marginPct !== null ? ` (margin ${pct(o.marginPct)})` : ""}`).join(", ")}`,
          pnl.monthlyStatuses.some((ms) => ms.gopMarginPct !== null) &&
            `tren GOP bulanan: ${pnl.monthlyStatuses.filter((ms) => ms.gopMarginPct !== null).slice(-4).map((ms) => `${ms.month} ${pct(ms.gopMarginPct!)}`).join(", ")}`,
        ]),
      )
    : null;
  const adsParts = [
    ads?.tiktokAds &&
      (ads.tiktokAds.totalCampaigns > 0 || ads.tiktokAds.impressions > 0) &&
      `TikTok Ads ${ads.tiktokAds.activeCampaigns}/${ads.tiktokAds.totalCampaigns} kampanye aktif, ${ads.tiktokAds.impressions.toLocaleString("id-ID")} tayangan, ${ads.tiktokAds.clicks.toLocaleString("id-ID")} klik`,
    ads?.googleAds &&
      (ads.googleAds.activeCampaigns > 0 || ads.googleAds.impressions > 0 || ads.googleAds.clicks > 0) &&
      `Google Ads & GA4 ${ads.googleAds.activeCampaigns} kampanye aktif, ${ads.googleAds.impressions.toLocaleString("id-ID")} tayangan, ${ads.googleAds.clicks.toLocaleString("id-ID")} klik, ${ads.googleAds.contacts.toLocaleString("id-ID")} kontak`,
    ads?.waBookings &&
      ads.waBookings.totalBookings > 0 &&
      `Reservasi WhatsApp CS ${ads.waBookings.totalBookings.toLocaleString("id-ID")} closing (${ads.waBookings.totalNights.toLocaleString("id-ID")} malam)`,
  ].filter(Boolean);
  const vhpDeepLines: string[] = [];
  if (vhpDeep) {
    if (vhpDeep.masterCatalog && vhpDeep.masterCatalog.totalItems > 0) {
      const m = vhpDeep.masterCatalog;
      vhpDeepLines.push(
        cleanGroundingText(
          `- Master Inventaris & Gudang VHP: ${m.totalItems.toLocaleString("id-ID")} item (${m.activeItems.toLocaleString("id-ID")} aktif) lintas ${m.storesCount} gudang VHP (${m.mappedStoresCount} terpetakan ke Daily Inventory), ${m.subgroupsCount} subgrup${m.mainGroups.length ? `; grup utama: ${m.mainGroups.slice(0, 4).map((g) => `${g.name} (${g.count})`).join(", ")}` : ""}`,
        ),
      );
    }
    if (vhpDeep.posRecipes && (vhpDeep.posRecipes.totalArticles > 0 || vhpDeep.posRecipes.totalRecipes > 0)) {
      const r = vhpDeep.posRecipes;
      const a = vhpDeep.posAudit;
      vhpDeepLines.push(
        cleanGroundingText(
          `- Resep POS & Audit HPP VHP: ${r.totalRecipes.toLocaleString("id-ID")} resep (${r.totalRecipeLines.toLocaleString("id-ID")} baris BOM), cakupan resep ${pct(r.recipeCoveragePct) ?? "belum ada data"} dari ${r.activeArticles.toLocaleString("id-ID")} artikel POS aktif (${r.zeroCostRecipes} resep biaya nol)${a && a.totalRows > 0 ? `; audit penjualan POS ${a.dateFrom ?? "-"} s.d. ${a.dateTo ?? "-"} tercakup HPP ${pct(a.costedCoveragePct) ?? "-"} (${a.missingRecipeRows} baris tanpa resep, ${a.dailyConsumptionLines.toLocaleString("id-ID")} baris konsumsi bahan harian)` : ""}`,
        ),
      );
    }
    if (vhpDeep.dailyInventory || vhpDeep.inventoryAudit) {
      const d = vhpDeep.dailyInventory;
      const ia = vhpDeep.inventoryAudit;
      const parts = [
        d &&
          d.totalStores > 0 &&
          `Daily Inventory ${d.activeMonth ?? "berjalan"}: ${d.totalStores} gudang aktif, ${d.totalItems.toLocaleString("id-ID")} item, ${d.totalNegativeItems} item stok minus, ${d.transfersTotal} transfer stok (${d.vhpSyncTransfers} otomatis VHP)${d.latestDmlDate ? `, DML terakhir ${d.latestDmlDate} (${d.latestDmlLineCount} baris)` : ""}`,
        ia &&
          ia.totalAlerts > 0 &&
          `audit inventaris ${ia.periodMonth ?? ia.latestAuditDate ?? ""}: ${ia.totalAlerts} peringatan (${ia.obsoleteRecipeIngredientsCount} bahan resep usang, ${ia.tempCodeCount} kode sementara)`,
      ].filter(Boolean);
      if (parts.length) {
        vhpDeepLines.push(cleanGroundingText(`- Daily Inventory & Audit Stok VHP: ${parts.join("; ")}`));
      }
    }
    if (vhpDeep.glAndArchive) {
      const g = vhpDeep.glAndArchive;
      vhpDeepLines.push(
        cleanGroundingText(
          `- Akuntansi GL, Arsip Night Audit & Pemasok VHP: ${joinParts([
            g.coaAccountsTotal > 0 && `${g.coaAccountsTotal.toLocaleString("id-ID")} akun COA`,
            g.glVouchersTotal > 0 && `${g.glVouchersTotal.toLocaleString("id-ID")} voucher GL`,
            g.glMovementsTotal > 0 && `${g.glMovementsTotal.toLocaleString("id-ID")} mutasi GL`,
            g.daysArchived > 0 && `${g.daysArchived} hari arsip (${g.nightAuditReportTypesCount} jenis laporan Night Audit s.d. ${g.latestArchiveDate ?? "-"})`,
            g.suppliersCount > 0 && `${g.suppliersCount.toLocaleString("id-ID")} pemasok`,
            g.fixedAssetAdditionsCount > 0 && `${g.fixedAssetAdditionsCount} penambahan aset tetap`,
            g.openBillsCount > 0 && `${g.openBillsCount} tagihan terbuka`,
            g.accountingCloseDate && `tutup buku s.d. ${g.accountingCloseDate}`,
          ])}`,
        ),
      );
    }
    if (vhpDeep.outOfOrder && vhpDeep.outOfOrder.totalRooms > 0) {
      const o = vhpDeep.outOfOrder;
      vhpDeepLines.push(
        cleanGroundingText(
          `- Kamar Out-of-Order (OOO) VHP: ${o.totalRooms} unit (${o.nonSaleableCount} non-jual, ${o.maintenanceCount} perawatan${o.reportDate ? ` per ${o.reportDate}` : ""})${o.topReasons.length ? `; alasan utama: ${o.topReasons.slice(0, 4).map((r) => `${r.reason} (${r.count})`).join(", ")}` : ""}`,
        ),
      );
    }
    if (vhpDeep.forwardReservationPlan && vhpDeep.forwardReservationPlan.totalFutureRoomNights > 0) {
      const f = vhpDeep.forwardReservationPlan;
      vhpDeepLines.push(
        cleanGroundingText(
          `- Rencana Reservasi 12 Bulan VHP: ${f.totalFutureRoomNights.toLocaleString("id-ID")} malam kamar terpesan (${f.next30DaysRoomNights.toLocaleString("id-ID")} malam dalam 30 hari ke depan lintas ${f.totalMonths} bulan)${f.byCategory.length ? `; porsi tipe teratas: ${f.byCategory.slice(0, 4).map((c) => `${c.code} ${pct(c.sharePct)}`).join(", ")}` : ""}`,
        ),
      );
    }
    if (vhpDeep.domainCatalog) {
      const c = vhpDeep.domainCatalog;
      vhpDeepLines.push(
        cleanGroundingText(
          `- Katalog Komersial & Konfigurasi VHP Cloud: ${joinParts([
            c.arrangementsTotal > 0 &&
              `${c.arrangementsTotal} paket/arrangement (${c.arrangementsByCategory.map((a) => `${a.category} ${a.count}`).join(", ")})`,
            c.rateCodesCount > 0 && `${c.rateCodesCount} kode tarif`,
            c.marketSegmentsCount > 0 && `${c.marketSegmentsCount} segmen pasar (${c.marketSegments.slice(0, 6).join(", ")})`,
            c.bookingSources.length > 0 && `${c.bookingSources.length} sumber pemesanan (${c.bookingSources.slice(0, 5).join(", ")})`,
            c.foBillingArticlesTotal > 0 && `${c.foBillingArticlesTotal} artikel layanan FO`,
            c.paymentMethods.length > 0 && `${c.paymentMethods.length} metode pembayaran`,
            c.glMainGroupsTotal > 0 && `${c.glMainGroupsTotal} grup utama GL`,
            c.nightAuditCatalogCount > 0 && `${c.nightAuditCatalogCount} definisi laporan Night Audit`,
          ])}`,
        ),
      );
    }
  }

  const audienceLines: string[] = [];
  if (guestDemo && (guestDemo.totalGuests > 0 || guestDemo.totalRoomStays > 0)) {
    audienceLines.push(
      cleanGroundingText(
        `- Demografi Tamu Menginap VHP (${guestDemo.coveredFrom ?? "-"} s.d. ${guestDemo.coveredTo ?? "-"}): ${joinParts([
          `${guestDemo.totalGuests.toLocaleString("id-ID")} tamu (${guestDemo.totalRoomStays.toLocaleString("id-ID")} menginap)`,
          guestDemo.domesticPct !== null && `domestik ${pct(guestDemo.domesticPct)}`,
          guestDemo.internationalPct !== null && `mancanegara ${pct(guestDemo.internationalPct)}`,
          guestDemo.femalePct !== null && guestDemo.malePct !== null && `wanita ${pct(guestDemo.femalePct)}, pria ${pct(guestDemo.malePct)}`,
          guestDemo.topAges.length > 0 && `usia teratas: ${guestDemo.topAges.slice(0, 3).map((a) => `${a.label} ${pct(a.pct)}`).join(", ")}`,
          guestDemo.topCities.length > 0 && `kota asal teratas: ${guestDemo.topCities.slice(0, 4).map((c) => `${c.label} ${pct(c.pct)}`).join(", ")}`,
        ])}`,
      ),
    );
  }
  if (tiktokStudio && tiktokStudio.accountsCount > 0) {
    audienceLines.push(
      cleanGroundingText(
        `- Audiens TikTok Studio (${tiktokStudio.accountsCount} akun): ${tiktokStudio.accounts
          .slice(0, 4)
          .map((a) =>
            joinParts([
              `@${a.handle}`,
              a.followers !== null && `pertumbuhan pengikut ${a.followers >= 0 ? "+" : ""}${a.followers.toLocaleString("id-ID")}`,
              a.videoViews !== null && `${a.videoViews.toLocaleString("id-ID")} tayangan`,
              a.topCities.length > 0 && `kota: ${a.topCities.slice(0, 3).join(", ")}`,
            ]),
          )
          .join("; ")}`,
      ),
    );
  }

  const opsAndForecastLines: string[] = [];
  if (eng && (eng.totalJobs > 0 || eng.totalMaterialRequests > 0)) {
    opsAndForecastLines.push(
      cleanGroundingText(
        `- Engineering WO & MR: ${eng.totalJobs} WO (${eng.openJobs} terbuka, ${eng.overdueJobs} lewat tenggat, ${eng.urgentJobs} darurat, ${eng.completedJobs} selesai), ${eng.totalMaterialRequests} MR (${eng.pendingMaterialRequests} menunggu)${eng.topDepartments.length ? `; departemen terbanyak: ${eng.topDepartments.slice(0, 3).map((d) => `${d.department} (${d.count})`).join(", ")}` : ""}`,
      ),
    );
  }
  if (forecast) {
    opsAndForecastLines.push(
      cleanGroundingText(
        `- Prediksi Multi-Faktor (${forecast.forecastFrom} s.d. ${forecast.forecastTo}, horizon ${forecast.horizonDays} hari, data s.d. ${forecast.dataUntil}): ${joinParts([
          `model terbaik ${forecast.winnerModel} (WAPE ${pct(forecast.overallWapePct)})`,
          forecast.totalDirectionPct !== null && `arah proyeksi ${forecast.totalDirectionPct >= 0 ? "+" : ""}${pct(forecast.totalDirectionPct)}`,
          forecast.topFutureDrivers.length > 0 && `pendorong utama: ${forecast.topFutureDrivers.slice(0, 3).join(", ")}`,
          forecast.outlets.length > 0 &&
            `ringkasan outlet: ${forecast.outlets.slice(0, 6).map((o) => `${o.outletName} (WAPE ${pct(o.wapePct)}${o.directionPct !== null ? `, arah ${o.directionPct >= 0 ? "+" : ""}${pct(o.directionPct)}` : ""})`).join(", ")}`,
        ])}`,
      ),
    );
  }

  const breakfastNotes = first?.weightedSynthesis?.breakfastSummary ?? [];
  const lines = [
    `KONTEKS KNOWLEDGE GRAPH SANGHYANG (periode ${first?.rangeLabel ?? "belum ada data"}; dibangun ${builtAtWib} WIB).`,
    "Pakai sebagai latar belakang tentang Sanghyang Indah Spa Resort, enam unit bisnisnya, seluruh data operasional VHP Cloud, kompetitor, dan pasar Anyer–Carita. " +
      "Bila tugas meminta isi dari teks, halaman, atau gambar sumber, jawaban tetap hanya berisi hal yang tertulis di sumber itu; " +
      "jangan memindahkan fakta dari konteks ini ke jawaban. Konteks ini tidak memuat nominal omset rupiah Sanghyang.",
    "Untuk teks yang kamu tulis sendiri (bukan kutipan sumber): Bahasa Indonesia baku yang wajar seperti catatan staf, tanpa em dash, tanpa panah, tanpa pujian kosong, dan tanpa menyebut nama mesin AI.",
    ...(vhpSyncLine ? ["", `Aliran Operasional VHP Cloud Real-Time: ${vhpSyncLine}.`] : []),
    ...(pnlLine ? [`Status Tutup Buku & Rasio P&L VHP (persen, tanpa nominal rupiah): ${pnlLine}.`] : []),
    ...(adsParts.length ? [`Kanal Iklan & Reservasi Langsung: ${cleanGroundingText(adsParts.join("; "))}.`] : []),
    ...(vhpDeepLines.length ? ["", "Cakupan Menyeluruh VHP Cloud & Daily Inventory (bebas rupiah & PII):", ...vhpDeepLines] : []),
    ...(audienceLines.length ? ["", "Demografi Tamu VHP & Audiens Media Sosial (bebas PII):", ...audienceLines] : []),
    ...(opsAndForecastLines.length ? ["", "Engineering & Prediksi Multi-Faktor (bebas rupiah):", ...opsAndForecastLines] : []),
    ...(topBridges.length
      ? [
          "",
          `Keterhubungan Data Internal VHP dengan Pasar Eksternal (${bridgeCount > 0 ? `${bridgeCount} jembatan langsung` : `${topBridges.length} jembatan utama`}):`,
          ...topBridges
            .slice(0, 8)
            .map((b) => cleanGroundingText(`- ${b.from} terhubung ke ${b.to} (${b.label}, bobot ${b.weight})`)),
        ]
      : []),
    "",
    "Unit bisnis Sanghyang:",
    ...contexts.map(outletLine).filter((l): l is string => l !== null),
    "",
    "Pengaruh Promo & Event Media Sosial terhadap Penjualan (kasir VHP, tanpa nominal rupiah):",
    ...(promoImpactLines.length > 0
      ? promoImpactLines
      : ["- Belum ada sinyal pengaruh promo atau event media sosial terhadap penjualan VHP pada periode ini."]),
    "",
    "Kompetitor inti per unit bisnis:",
    ...contexts.map(competitorLine).filter((l): l is string => l !== null),
    ...(breakfastNotes.length
      ? [
          "",
          "Paritas Sarapan & Tarif Kamar Pasar:",
          ...breakfastNotes.slice(0, 4).map((b) => `- ${cleanGroundingText(b)}`),
        ]
      : []),
    ...(newsItems.length
      ? [
          "",
          "Berita Kawasan Terkini:",
          ...newsItems.slice(0, 6).map((n) => cleanGroundingText(`- ${n.title}${n.publishedAt ? ` (${n.publishedAt})` : ""}${n.summary ? `: ${n.summary}` : ""}`)),
        ]
      : []),
  ];
  return lines.join("\n");
}

let memo: { at: number; day: string; text: Promise<string> } | null = null;

/** Mengosongkan memo ringkasan Knowledge Graph di memori proses setelah pembaruan data atau mutasi media sosial. */
export function clearKnowledgeGraphGroundingMemo(): void {
  memo = null;
}

/** Ringkasan graf 30 hari terakhir untuk dikirim ke AI; galat membangun graf dilempar, tidak diganti teks kosong. */
export function knowledgeGraphGrounding(now: Date = new Date()): Promise<string> {
  const day = now.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  if (memo && memo.day === day && now.getTime() - memo.at < MEMO_MS) return memo.text;
  const text = (async () => {
    const range = presetRange("30d", now);
    const graph = await buildKnowledgeGraph(range);
    const label = rangeLabel(range);
    const builtAt = new Intl.DateTimeFormat("id-ID", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Jakarta" }).format(now);
    return formatKnowledgeGraphGrounding(
      OWN_OUTLETS.map((key) => buildOutletKnowledgeContext(graph, key, label)),
      builtAt,
      graph.vhpCloudSync,
    );
  })();
  memo = { at: now.getTime(), day, text };
  // Pembangunan yang gagal tidak boleh tersimpan sebagai memo; panggilan berikutnya mencoba membangun lagi.
  text.catch(() => {
    if (memo?.text === text) memo = null;
  });
  return text;
}
