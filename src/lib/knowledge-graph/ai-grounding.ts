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
 * Satu proses (job malam, skrip, atau instans server) membangun ringkasan paling sering sekali per 10 menit; job malam
 * memanggil AI lebih dari seratus kali, dan graf berubah hanya ketika data baru tersimpan.
 */
const MEMO_MS = 10 * 60 * 1000;

const pct = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) ? `${n.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%` : null);
const qty = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("id-ID", { maximumFractionDigits: n > 0 && n < 1 ? 2 : 1 }) : null;
const joinParts = (parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join("; ");

function cleanGroundingText(raw: string): string {
  return humanizeDashes(
    raw
      .replace(/(?:Rp\.?|IDR)\s*[\d.,]+(?:\s*(?:miliar|milyar|juta|jt|ribu|rb|k|m)\b)?(?:\s*(?:nett|net|\+\+|\+))?/gi, "")
      .replace(/\bRp\.?\b/gi, ""),
  )
    .replace(/\(\s*[,;·-]?\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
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
  return `- ${p.label}: ${joinParts([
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
    stay && stay.roomTypesByShare.length > 0 &&
      `tipe kamar terjual: ${stay.roomTypesByShare.slice(0, MAX_MENUS).map((r) => `${r.name} ${pct(r.nightsSharePct)} malam`).join(", ")}`,
    menu && menu.topMenus.length > 0 && `menu terlaris (porsi penjualan): ${menu.topMenus.slice(0, MAX_MENUS).map((m) => `${m.description} ${pct(m.salesSharePct)}`).join(", ")}`,
    menu && `menu lambat ${menu.slowMenuCount}, menu tidak terjual 90 hari ${menu.deadMenuCount}`,
    promo && promo.totalAudited > 0 && `audit promo: ${promo.naikCount} menaikkan penjualan, ${promo.tidakNaikCount} tidak, dari ${promo.totalAudited}`,
    acq?.waClosingRatePct !== null && acq?.waClosingRatePct !== undefined && `closing WhatsApp ${pct(acq.waClosingRatePct)}`,
    purch &&
      `pembelian VHP ${purch.month}: ${purch.divisions
        .slice(0, 3)
        .map((d) => `${d.division} ${pct(d.sharePct)}${d.budgetUsedPct !== null ? ` (budget ${pct(d.budgetUsedPct)})` : ""}`)
        .join(", ")}${purch.momChangePct !== null ? `; MoM ${purch.momChangePct >= 0 ? "+" : ""}${pct(purch.momChangePct)}` : ""}`,
    inv && inv.stores.length > 0 &&
      `stok gudang: ${inv.connectedCount} unit tersambung${inv.notConnectedNames.length > 0 ? ` (belum tersambung: ${inv.notConnectedNames.join(", ")})` : ""}${inv.topLocationsOverall.length > 0 ? `, tujuan terbanyak ${inv.topLocationsOverall.slice(0, 3).map((l) => `${l.location} ${pct(l.sharePct)}`).join(", ")}` : ""}`,
    inv && inv.stores.length === 0 && inv.outletLocationUsage.length > 0 &&
      `pemakaian gudang: ${inv.outletLocationUsage.slice(0, 2).map((u) => `${pct(u.sharePct)} dari ${u.storeName}`).join(", ")}`,
    p.activePromos.length > 0 && `promo/event berjalan: ${p.activePromos.slice(0, MAX_PROMOS).map((x) => x.title).join(" | ")}`,
    p.facilities.length > 0 && `fasilitas: ${p.facilities.slice(0, MAX_PROMOS + 2).join(", ")}`,
  ])}`;
}

function competitorLine(ctx: OutletKnowledgeContext): string | null {
  const label = ctx.sanghyang?.label ?? ctx.outletKey;
  const list = ctx.competitors.filter((c) => c.role === "pesaing").slice(0, MAX_COMPETITORS);
  if (!list.length) return null;
  return `- ${label}: ${list
    .map((c) => `${c.name}${c.roadKm ? ` (${c.roadKm})` : ""}${c.ratingFact ? `, ${c.ratingFact}` : ""}${c.holisticScore !== null ? `, skor kemiripan ${c.holisticScore}` : ""}`)
    .join("; ")}`;
}

/** Teks ringkasan dari konteks per outlet; fungsi murni supaya isinya bisa diuji tanpa basis data. */
export function formatKnowledgeGraphGrounding(
  contexts: OutletKnowledgeContext[],
  builtAtWib: string,
  vhpCloudSync?: VhpCloudLiveSummary | null,
): string {
  const first = contexts[0];
  const macro = first?.macro;
  const promoImpactLines = contexts.map(promoImpactLine).filter((l): l is string => l !== null);
  const vhpSyncLine = vhpCloudSync
    ? cleanGroundingText(
        joinParts([
          `status ${vhpCloudSync.status === "ok" ? "aktif normal" : vhpCloudSync.status === "partial" ? "aktif dengan catatan" : "gangguan"}`,
          vhpCloudSync.businessDate && `tanggal bisnis VHP ${vhpCloudSync.businessDate}`,
          vhpCloudSync.latestAuditDate && `Night Audit terakhir ${vhpCloudSync.latestAuditDate}`,
          vhpCloudSync.occupancySummary &&
            vhpCloudSync.occupancySummary.sleepingRooms > 0 &&
            `okupansi live ${vhpCloudSync.occupancySummary.inHouse}/${vhpCloudSync.occupancySummary.sleepingRooms} kamar tidur (${pct((vhpCloudSync.occupancySummary.inHouse / vhpCloudSync.occupancySummary.sleepingRooms) * 100)}), ${vhpCloudSync.occupancySummary.reservedFuture} reservasi mendatang`,
        ]),
      )
    : null;
  const lines = [
    `KONTEKS KNOWLEDGE GRAPH SANGHYANG (periode ${first?.rangeLabel ?? "belum ada data"}; dibangun ${builtAtWib} WIB).`,
    "Pakai sebagai latar belakang tentang Sanghyang Indah Spa Resort, enam unit bisnisnya, kompetitor, dan pasar Anyer–Carita. " +
      "Bila tugas meminta isi dari teks, halaman, atau gambar sumber, jawaban tetap hanya berisi hal yang tertulis di sumber itu; " +
      "jangan memindahkan fakta dari konteks ini ke jawaban. Konteks ini tidak memuat nominal omset rupiah Sanghyang.",
    "Untuk teks yang kamu tulis sendiri (bukan kutipan sumber): Bahasa Indonesia baku yang wajar seperti catatan staf, tanpa em dash, tanpa panah, tanpa pujian kosong, dan tanpa menyebut nama mesin AI.",
    ...(vhpSyncLine ? ["", `Aliran Operasional VHP Cloud Real-Time: ${vhpSyncLine}.`] : []),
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
  ];
  if (macro?.tpkPercent !== null && macro?.tpkPercent !== undefined) lines.push("", `Makro: TPK hotel bintang Banten ${pct(macro.tpkPercent)}${macro.tpkPeriod ? ` (${macro.tpkPeriod})` : ""}.`);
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
