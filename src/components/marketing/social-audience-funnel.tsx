"use client";

import { useState } from "react";
import { ArrowRight, ChevronDown, ChevronUp, Clock, UserMinus, UserPlus } from "lucide-react";
import type { OutletChoice } from "@/lib/marketing/market-intelligence-types";
import {
  studioPeriodOverlapsRange,
  type SocialInsightsApiResponse,
  type SocialPlatformFilter,
} from "@/lib/marketing/social-insights";
import { cn } from "@/lib/utils";

const CONTACT_BUTTON_LABELS: Record<string, string> = {
  CALL: "Telepon",
  DIRECTION: "Arah Peta",
  EMAIL: "Email",
  TEXT: "SMS/Pesan",
  BOOK_NOW: "Pesan",
};

function formatContactBreakdown(bd: Record<string, number> | undefined): string | null {
  if (!bd) return null;
  const entries = Object.entries(bd)
    .filter(([, count]) => typeof count === "number" && count > 0)
    .sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return null;
  return entries
    .slice(0, 3)
    .map(([k, v]) => `${CONTACT_BUTTON_LABELS[k.toUpperCase()] ?? k} ${Math.round(v).toLocaleString("id-ID")}`)
    .join(", ");
}

const fmtInt = (n: number) => Math.round(n).toLocaleString("id-ID");
const fmtOrEmpty = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) ? fmtInt(n) : "Belum ada data");
const fmtSec = (s: number | null | undefined) =>
  typeof s === "number" && Number.isFinite(s) ? `${s.toLocaleString("id-ID", { maximumFractionDigits: 1 })} detik` : "Belum ada data";

function addOpt(a: number | null | undefined, b: number | null | undefined): number | null {
  const va = typeof a === "number" && Number.isFinite(a) ? a : null;
  const vb = typeof b === "number" && Number.isFinite(b) ? b : null;
  if (va === null) return vb;
  if (vb === null) return va;
  return va + vb;
}

const PLATFORM_PILLS: readonly { key: SocialPlatformFilter; label: string }[] = [
  { key: "all", label: "Semua (IG & TikTok)" },
  { key: "instagram", label: "Instagram" },
  { key: "tiktok", label: "TikTok" },
] as const;

export interface SocialAudienceFunnelProps {
  insights: SocialInsightsApiResponse | null;
  loading: boolean;
  /** Pesan galat baca analitik bila `/api/marketing-sosmed/insights` gagal (Zero Fallback). */
  insightsError?: string | null;
  activeOutlet?: OutletChoice;
  platformFilter: SocialPlatformFilter;
  onPlatformFilterChange: (next: SocialPlatformFilter) => void;
  /** Total tayangan postingan TikTok dari sinkronisasi Ekstensi Chrome pada periode aktif. */
  tiktokSyncedViews: number | null;
  /** Total tayangan postingan Instagram dari sinkronisasi Ekstensi Chrome pada periode aktif (cadangan bila akun belum tersambung Meta). */
  instagramSyncedViews: number | null;
  rangeLabel: string;
}

/** Bagian 1 - Alur Penonton: 1 baris ringkas Ditonton -> Kunjungi Profil -> Klik Tautan/Kontak -> Klik WA di Web, plus Ikuti/Batal Ikuti & Lama Tonton. */
export function SocialAudienceFunnel({
  insights,
  loading,
  insightsError = null,
  activeOutlet = "all",
  platformFilter,
  onPlatformFilterChange,
  tiktokSyncedViews,
  instagramSyncedViews,
  rangeLabel,
}: SocialAudienceFunnelProps) {
  const [showWebsiteDetail, setShowWebsiteDetail] = useState(false);

  const igFunnel = insights?.instagram.funnel ?? null;
  const allStudioExports = insights?.tiktok.studioExports ?? [];
  const ga4 = insights?.websiteJourney.available ? insights.websiteJourney.data : null;

  // Pisahkan ekspor TikTok Studio yang rentangnya di luar periode filter aktif agar tidak mencampur angka beda periode dengan IG.
  const mismatchedStudioExports = insights
    ? allStudioExports.filter((e) => studioPeriodOverlapsRange(e.periodLabel, insights.startDate, insights.endDate) === false)
    : [];
  const overlappingStudioExports = insights
    ? allStudioExports.filter((e) => studioPeriodOverlapsRange(e.periodLabel, insights.startDate, insights.endDate) !== false)
    : allStudioExports;
  const funnelStudioExports = platformFilter === "all" ? overlappingStudioExports : allStudioExports;

  // Agregasi metrik TikTok dari ekspor TikTok Studio yang relevan + tayangan sinkron ekstensi.
  const ttStudioViews = funnelStudioExports.reduce<number | null>((acc, e) => addOpt(acc, e.overview.videoViews), null);
  const ttProfileViews = funnelStudioExports.reduce<number | null>((acc, e) => addOpt(acc, e.overview.profileViews), null);
  const ttLinkClicks = funnelStudioExports.reduce<number | null>((acc, e) => addOpt(acc, e.overview.linkClicks), null);
  const ttNewFollows = funnelStudioExports.reduce<number | null>((acc, e) => addOpt(acc, e.overview.newFollowers), null);
  const ttUnfollows = funnelStudioExports.reduce<number | null>((acc, e) => addOpt(acc, e.overview.unfollows), null);
  const ttNetFollows = funnelStudioExports.reduce<number | null>((acc, e) => {
    const ov = e.overview;
    const net =
      ov.netFollowers !== null
        ? ov.netFollowers
        : ov.newFollowers !== null && ov.unfollows !== null
          ? ov.newFollowers - ov.unfollows
          : null;
    return addOpt(acc, net);
  }, null);
  const ttWatchSamples = funnelStudioExports
    .map((e) => e.overview.avgWatchTimeSeconds)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  const ttAvgWatch =
    ttWatchSamples.length > 0
      ? Math.round((ttWatchSamples.reduce((s, n) => s + n, 0) / ttWatchSamples.length) * 10) / 10
      : null;

  const igViews = igFunnel?.views ?? instagramSyncedViews;
  const ttViews = ttStudioViews ?? tiktokSyncedViews;
  const igLinksAndContact = addOpt(igFunnel?.websiteClicks, igFunnel?.contactButtonTaps);
  const igNetFollows =
    igFunnel?.netFollows !== null && igFunnel?.netFollows !== undefined
      ? igFunnel.netFollows
      : igFunnel?.newFollows !== null &&
          igFunnel?.newFollows !== undefined &&
          igFunnel?.unfollows !== null &&
          igFunnel?.unfollows !== undefined
        ? igFunnel.newFollows - igFunnel.unfollows
        : null;

  // Pilih bucket website GA4 sesuai filter platform (organik & bio).
  const webBucket =
    !ga4
      ? null
      : platformFilter === "instagram"
        ? {
            sessions: ga4.instagram.sessions + ga4.linktree.sessions,
            whatsappClicks: ga4.instagram.whatsappClicks + ga4.linktree.whatsappClicks,
            phoneClicks: ga4.instagram.phoneClicks + ga4.linktree.phoneClicks,
            checkRoomClicks: ga4.instagram.checkRoomClicks + ga4.linktree.checkRoomClicks,
          }
        : platformFilter === "tiktok"
          ? {
              sessions: ga4.tiktok.sessions,
              whatsappClicks: ga4.tiktok.whatsappClicks,
              phoneClicks: ga4.tiktok.phoneClicks,
              checkRoomClicks: ga4.tiktok.checkRoomClicks,
            }
          : {
              sessions: ga4.combinedOrganic.sessions,
              whatsappClicks: ga4.combinedOrganic.whatsappClicks,
              phoneClicks: ga4.combinedOrganic.phoneClicks,
              checkRoomClicks: ga4.combinedOrganic.checkRoomClicks,
            };

  const shownViews =
    platformFilter === "instagram"
      ? igViews
      : platformFilter === "tiktok"
        ? ttViews
        : addOpt(igViews, ttViews);

  const shownReach = platformFilter === "tiktok" ? null : (igFunnel?.reach ?? null);

  const shownProfileViews =
    platformFilter === "instagram"
      ? (igFunnel?.profileViews ?? null)
      : platformFilter === "tiktok"
        ? ttProfileViews
        : addOpt(igFunnel?.profileViews, ttProfileViews);

  const shownLinkClicks =
    platformFilter === "instagram"
      ? igLinksAndContact
      : platformFilter === "tiktok"
        ? ttLinkClicks
        : addOpt(igLinksAndContact, ttLinkClicks);

  const shownNewFollows =
    platformFilter === "instagram"
      ? (igFunnel?.newFollows ?? null)
      : platformFilter === "tiktok"
        ? ttNewFollows
        : addOpt(igFunnel?.newFollows, ttNewFollows);

  const shownUnfollows =
    platformFilter === "instagram"
      ? (igFunnel?.unfollows ?? null)
      : platformFilter === "tiktok"
        ? ttUnfollows
        : addOpt(igFunnel?.unfollows, ttUnfollows);

  const shownNetFollows =
    platformFilter === "instagram"
      ? igNetFollows
      : platformFilter === "tiktok"
        ? ttNetFollows
        : addOpt(igNetFollows, ttNetFollows);

  const shownAvgWatch =
    platformFilter === "instagram"
      ? (igFunnel?.avgWatchTimeSeconds ?? null)
      : platformFilter === "tiktok"
        ? ttAvgWatch
        : igFunnel?.avgWatchTimeSeconds !== null && igFunnel?.avgWatchTimeSeconds !== undefined && ttAvgWatch !== null
          ? Math.round(((igFunnel.avgWatchTimeSeconds + ttAvgWatch) / 2) * 10) / 10
          : (igFunnel?.avgWatchTimeSeconds ?? ttAvgWatch ?? null);

  const profileRatePct =
    shownViews && shownViews > 0 && shownProfileViews !== null
      ? ((shownProfileViews / shownViews) * 100).toLocaleString("id-ID", { maximumFractionDigits: 1 })
      : null;

  const linkRatePct =
    shownProfileViews && shownProfileViews > 0 && shownLinkClicks !== null
      ? ((shownLinkClicks / shownProfileViews) * 100).toLocaleString("id-ID", { maximumFractionDigits: 1 })
      : null;

  const contactBreakdownText = platformFilter !== "tiktok" ? formatContactBreakdown(igFunnel?.contactButtonBreakdown) : null;
  const igBioAndContactDetail =
    platformFilter !== "tiktok" && igFunnel?.websiteClicks !== null && igFunnel?.websiteClicks !== undefined
      ? `Bio/web ${fmtInt(igFunnel.websiteClicks)} · Kontak ${fmtInt(igFunnel.contactButtonTaps ?? 0)}${
          contactBreakdownText ? ` (${contactBreakdownText})` : ""
        }`
      : null;

  const linksSubParts: string[] = [];
  if (linkRatePct !== null) linksSubParts.push(`${linkRatePct}% dari profil`);
  if (igBioAndContactDetail) linksSubParts.push(igBioAndContactDetail);

  const watchSubParts: string[] = [];
  if (platformFilter === "all" && igFunnel?.avgWatchTimeSeconds != null && ttAvgWatch != null) {
    watchSubParts.push(
      `IG ${igFunnel.avgWatchTimeSeconds.toLocaleString("id-ID", { maximumFractionDigits: 1 })} dtk · TikTok ${ttAvgWatch.toLocaleString("id-ID", { maximumFractionDigits: 1 })} dtk`,
    );
  }
  if (platformFilter !== "tiktok" && igFunnel && igFunnel.reelsWatchSamples > 0) {
    watchSubParts.push(
      igFunnel.reelsWatchFromPeriod === false
        ? `Acuan ${fmtInt(igFunnel.reelsWatchSamples)} Reels terbaru (belum ada Reels pada periode ini)`
        : `Dari ${fmtInt(igFunnel.reelsWatchSamples)} Reels periode ini`,
    );
  }

  const steps = [
    {
      key: "views",
      label: "Ditonton",
      value: fmtOrEmpty(shownViews),
      sub:
        shownReach !== null
          ? igFunnel?.windowChunked
            ? `${fmtInt(shownReach)} akumulasi jangkauan (per 28 hari)`
            : `${fmtInt(shownReach)} akun unik dijangkau`
          : platformFilter === "tiktok"
            ? "Tayangan video TikTok"
            : "Total tayangan konten",
    },
    {
      key: "profile",
      label: "Kunjungi Profil",
      value: fmtOrEmpty(shownProfileViews),
      sub:
        profileRatePct !== null
          ? `${profileRatePct}% dari tayangan`
          : platformFilter === "tiktok"
            ? "Dari ekspor TikTok Studio"
            : "Dari Instagram resmi",
    },
    {
      key: "links",
      label: "Klik Tautan / Kontak",
      value: fmtOrEmpty(shownLinkClicks),
      sub: linksSubParts.length > 0 ? linksSubParts.join(" · ") : "Tautan bio & tombol kontak",
    },
    {
      key: "wa",
      label: "Klik WA di Web",
      value: webBucket ? fmtInt(webBucket.whatsappClicks) : "Belum ada data",
      sub: webBucket
        ? `${fmtInt(webBucket.sessions)} kunjungan web · ${fmtInt(webBucket.checkRoomClicks)} cek kamar${
            activeOutlet !== "all" ? " (seluruh sanghyang.com)" : ""
          }`
        : "Perjalanan di sanghyang.com",
    },
  ];

  const missingIg = insights?.instagram.missingOutletAccounts ?? [];

  return (
    <section aria-label="Alur Penonton" className="min-w-0 space-y-3 border-b border-cream-200 pb-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-navy-900">1. Alur Penonton</h3>
          <p className="text-xs text-navy-600">
            Perjalanan penonton dari menonton konten sampai membuka profil, klik tautan, dan klik WhatsApp di sanghyang.com ({rangeLabel}).
          </p>
        </div>

        <div role="group" aria-label="Filter platform alur penonton" className="flex flex-wrap items-center gap-1">
          {PLATFORM_PILLS.map((pill) => {
            const active = platformFilter === pill.key;
            return (
              <button
                key={pill.key}
                type="button"
                aria-pressed={active}
                onClick={() => onPlatformFilterChange(pill.key)}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                  active
                    ? "border-navy-900 bg-navy-900 text-white"
                    : "border-cream-300 bg-white text-navy-700 hover:border-navy-600 hover:text-navy-900",
                )}
              >
                {pill.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 1 baris ringkas 4 tahap alur penonton */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {steps.map((step, idx) => (
          <div key={step.key} className="relative flex items-center gap-2">
            <div className="min-w-0 flex-1 rounded-2xl border border-cream-300 bg-cream-50 px-3.5 py-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-navy-500">{step.label}</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-navy-900">
                {loading && !insights ? "…" : step.value}
              </p>
              <p className="mt-0.5 truncate text-[11px] text-navy-600" title={step.sub}>
                {step.sub}
              </p>
            </div>
            {idx < steps.length - 1 && (
              <ArrowRight className="hidden h-4 w-4 shrink-0 text-navy-400 lg:block" aria-hidden />
            )}
          </div>
        ))}
      </div>

      {/* Baris sinyal ikuti/batal ikuti dan lama tonton */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cream-200 bg-white px-3.5 py-2.5 text-xs">
          <div className="space-y-0.5">
            <p className="font-semibold text-navy-900">Ikuti Baru vs Batal Ikuti</p>
            <p className="text-[11px] text-navy-600">
              Mengukur pertumbuhan pengikut dan seberapa banyak yang berhenti mengikuti.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 text-xs font-bold tabular-nums">
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-800">
              <UserPlus className="h-3.5 w-3.5" aria-hidden />
              {shownNewFollows !== null ? `+${fmtInt(shownNewFollows)}` : "Belum ada data"}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-amber-900">
              <UserMinus className="h-3.5 w-3.5" aria-hidden />
              {shownUnfollows !== null ? `-${fmtInt(shownUnfollows)}` : "Belum ada data"}
            </span>
            {shownNetFollows !== null && (
              <span
                className={cn(
                  "rounded-full px-2 py-1 text-[11px]",
                  shownNetFollows >= 0 ? "bg-cream-100 text-navy-900" : "bg-red-50 text-red-800",
                )}
              >
                Bersih {shownNetFollows >= 0 ? `+${fmtInt(shownNetFollows)}` : fmtInt(shownNetFollows)}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cream-200 bg-white px-3.5 py-2.5 text-xs">
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-semibold text-navy-900">Rata-rata Lama Tonton Video</p>
            <p className="text-[11px] text-navy-600">
              Pengganti jujur sinyal kurang berminat karena Instagram &amp; TikTok tidak membuka data &ldquo;Tidak tertarik&rdquo; atau blokir.
              {watchSubParts.length > 0 ? ` (${watchSubParts.join(" · ")})` : ""}
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-cream-100 px-3 py-1 text-sm font-bold tabular-nums text-navy-900">
            <Clock className="h-3.5 w-3.5 text-navy-600" aria-hidden />
            {fmtSec(shownAvgWatch)}
          </span>
        </div>
      </div>

      {insightsError && (
        <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
          {insightsError}
        </p>
      )}

      {/* Catatan transparan & rincian perjalanan di website sanghyang.com */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-navy-600">
        <div className="min-w-0 flex-1 space-y-0.5">
          {missingIg.length > 0 && platformFilter !== "tiktok" && (
            <p className="text-amber-900">
              Akun Instagram {missingIg.map((h) => `@${h}`).join(", ")} belum tersambung ke Meta Business Portfolio, jadi tayangan resmi, kunjungan profil, klik tautan, dan ikuti/batal ikuti baru terbaca dari akun yang tersambung
              {insights?.instagram.connectedAccounts.length ? ` (${insights.instagram.connectedAccounts.map((h) => `@${h}`).join(", ")})` : ""}.
            </p>
          )}
          {insights?.instagram.problem && platformFilter !== "tiktok" && (
            <p className="text-amber-900">{insights.instagram.problem}</p>
          )}
          {mismatchedStudioExports.length > 0 && platformFilter !== "instagram" && (
            <p className="text-amber-900">
              {platformFilter === "all"
                ? `Ekspor TikTok Studio (${mismatchedStudioExports.map((e) => `@${e.handle}: ${e.periodLabel}`).join("; ")}) berada di luar periode ${rangeLabel}, sehingga tidak digabungkan ke total gabungan IG & TikTok.`
                : `Catatan periode: file TikTok Studio yang tersimpan mencakup ${mismatchedStudioExports.map((e) => `@${e.handle} (${e.periodLabel})`).join("; ")}, berbeda dari filter ${rangeLabel}.`}
            </p>
          )}
        </div>

        <button
          type="button"
          aria-expanded={showWebsiteDetail}
          onClick={() => setShowWebsiteDetail((v) => !v)}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-cream-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-navy-800 hover:border-navy-600"
        >
          {showWebsiteDetail ? <ChevronUp className="h-3 w-3" aria-hidden /> : <ChevronDown className="h-3 w-3" aria-hidden />}
          Rincian di sanghyang.com
        </button>
      </div>

      {showWebsiteDetail && (
        <div className="space-y-2.5 rounded-xl border border-cream-300 bg-cream-50 p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-navy-900">Perjalanan setelah keluar dari media sosial ke sanghyang.com (sebelum closing)</p>
            <span className="text-[11px] text-navy-600">Sumber: Google Analytics website sanghyang.com</span>
          </div>
          {!insights?.websiteJourney.available || !ga4 ? (
            <p className="text-navy-600">
              {insights?.websiteJourney.error
                ? `Data website belum bisa dibaca: ${insights.websiteJourney.error}`
                : "Data perjalanan di website sanghyang.com belum tersedia."}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-cream-300 text-[11px] font-semibold text-navy-600">
                    <th className="py-1.5 pr-3">Sumber dari Sosmed</th>
                    <th className="py-1.5 px-2 text-right">Kunjungan Web</th>
                    <th className="py-1.5 px-2 text-right">Rata-rata di Web</th>
                    <th className="py-1.5 px-2 text-right">Klik WhatsApp</th>
                    <th className="py-1.5 px-2 text-right">Klik Telepon</th>
                    <th className="py-1.5 pl-2 text-right">Cek / Pesan Kamar</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-cream-200 tabular-nums text-navy-900">
                  {[
                    { label: "Instagram (organik & bio)", row: ga4.instagram },
                    { label: "Linktree (tautan bio)", row: ga4.linktree },
                    { label: "TikTok (organik & profil)", row: ga4.tiktok },
                    { label: "Iklan Sosmed (berbayar)", row: ga4.paidSocial },
                  ].map((item) => (
                    <tr key={item.label}>
                      <td className="py-1.5 pr-3 font-medium">{item.label}</td>
                      <td className="py-1.5 px-2 text-right">{fmtInt(item.row.sessions)}</td>
                      <td className="py-1.5 px-2 text-right">{fmtSec(item.row.avgSessionSeconds)}</td>
                      <td className="py-1.5 px-2 text-right font-semibold">{fmtInt(item.row.whatsappClicks)}</td>
                      <td className="py-1.5 px-2 text-right">{fmtInt(item.row.phoneClicks)}</td>
                      <td className="py-1.5 pl-2 text-right font-semibold">{fmtInt(item.row.checkRoomClicks)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
