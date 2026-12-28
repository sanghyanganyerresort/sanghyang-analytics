"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertCircle, ExternalLink, HelpCircle, ImageOff, Lightbulb, Loader2, MessageSquare, RefreshCw } from "lucide-react";
import { SkeuoCard, StatusPill } from "@/components/skeuo/ui";
import { rangeText } from "@/lib/format-date";
import {
  OFFICIAL_ACCOUNTS_SOURCE,
  OUTLET_LABELS,
  OUTLET_TABS,
  computeSosmedStats,
  fmtDateShort,
  formatMarketingClientError,
  likeRatePercent,
  marketingApiErrorFromResponse,
  metaAccountNotes,
  postDayWib,
  postOverallScore,
  socialAccountKey,
  socialPostTypeLabel,
  socialPostsInPeriod,
  socialSourceLabel,
  summarizeSocialAccountCoverage,
  type CompetitorSocialComparison,
  type OutletChoice,
  type SnInstagramAccount,
  type SnMetaStatus,
  type SnOfficialSocialAccount,
  type SnPlatformSosmedStats,
  type SnSocialAccountCoverage,
  type SnSocialApiResponse,
  type SnSocialPost,
} from "@/lib/marketing/market-intelligence-types";
import { buildUnifiedMarketingTabs } from "@/lib/marketing/marketing-nav";
import type { OutletPromoAuditData } from "@/lib/marketing/outlet-promo-audit";
import { REFRESH_CHANNEL } from "@/lib/marketing/refresh-follow";
import { subscribeUnifiedRefreshEnded } from "@/lib/sync/client-poll";
import {
  analyzeAccountPreferences,
  type PostInsightEnrichment,
  type SocialInsightsApiResponse,
  type SocialPlatformFilter,
} from "@/lib/marketing/social-insights";
import type { PromoAuditItem } from "@/lib/marketing/social-promo";
import { cn } from "@/lib/utils";
import { SnCompetitorSocialPanel } from "./sn-competitor-social-panel";
import { SnExtensionPanel, useSocialExtensionSync, type UseSocialExtensionSyncResult } from "./sn-extension-panel";
import { SnOutletSelector } from "./sn-outlet-selector";
import { SnUnderlineTabs } from "./sn-underline-tabs";
import { SocialAudienceFunnel } from "./social-audience-funnel";
import { SocialDemographicsPreferences } from "./social-demographics-preferences";
import { SocialPostDetailModal } from "./social-post-detail-modal";

export type MediaSosialSubTab = "akun" | "kompetitor";
export type PostSortMode = "newest" | "most_comments" | "most_saved_shared" | "unreplied_comments";
const POSTS_PAGE_SIZE = 24;

const POST_SORT_OPTIONS: readonly { key: PostSortMode; label: string }[] = [
  { key: "newest", label: "Terbaru" },
  { key: "most_comments", label: "Paling Ramai Komentar" },
  { key: "most_saved_shared", label: "Paling Banyak Disimpan/Dibagikan" },
  { key: "unreplied_comments", label: "Ada Komentar Belum Dibalas" },
] as const;

const NOOP_ASYNC = async () => {};
const NOOP_EXT_SYNC: UseSocialExtensionSyncResult = {
  checking: false,
  extensionInstalled: false,
  extensionVersion: null,
  requiredVersion: null,
  needsUpdate: false,
  assetsMissing: false,
  isIncognito: false,
  incognitoWarning: null,
  state: null,
  savingBatch: false,
  savedPostsTotal: 0,
  savedCommentsTotal: 0,
  error: null,
  refreshDetection: async () => false,
  startSync: NOOP_ASYNC,
  resumeSync: NOOP_ASYNC,
  skipTarget: NOOP_ASYNC,
  focusPausedTab: NOOP_ASYNC,
  cancelSync: NOOP_ASYNC,
  flushPending: NOOP_ASYNC,
};

function SocialExtensionSyncBridge({
  onSynced,
  onChange,
}: {
  onSynced: () => void;
  onChange: (sync: UseSocialExtensionSyncResult) => void;
}) {
  const sync = useSocialExtensionSync(onSynced);
  useEffect(() => {
    onChange(sync);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    onChange,
    sync.checking,
    sync.extensionInstalled,
    sync.extensionVersion,
    sync.requiredVersion,
    sync.needsUpdate,
    sync.assetsMissing,
    sync.isIncognito,
    sync.incognitoWarning,
    sync.state,
    sync.savingBatch,
    sync.savedPostsTotal,
    sync.savedCommentsTotal,
    sync.error,
  ]);
  return null;
}

const MEDIA_SUB_TABS: readonly { key: MediaSosialSubTab; label: string }[] = [
  { key: "akun", label: "Akun Sanghyang" },
  { key: "kompetitor", label: "Kompetitor" },
] as const;

function normalizeMediaTab(tab?: MediaSosialSubTab | "konten"): MediaSosialSubTab {
  return tab === "kompetitor" ? "kompetitor" : "akun";
}

const VERDICT_OPTIONS = [
  { key: "all", label: "Semua status efektivitas" },
  { key: "high_performing", label: "Efektif" },
  { key: "weak_cta", label: "CTA lemah (perlu tautan WA)" },
  { key: "needs_hook_revision", label: "Hook perlu revisi" },
  { key: "low_traction", label: "Kurang traksi" },
] as const;

const VERDICT_TONE: Record<string, "green" | "amber" | "ember" | "muted"> = {
  high_performing: "green",
  weak_cta: "amber",
  needs_hook_revision: "ember",
  low_traction: "muted",
};

const VERDICT_LABEL: Record<string, string> = {
  high_performing: "Efektif",
  weak_cta: "CTA lemah",
  needs_hook_revision: "Hook perlu revisi",
  low_traction: "Kurang traksi",
};

const PLATFORM_NAME: Record<SnSocialPost["platform"], string> = { instagram: "Instagram", tiktok: "TikTok", facebook: "Facebook" };

const fmtInt = (n: number) => n.toLocaleString("id-ID");
const numOrDash = (n: number | null | undefined) => (typeof n === "number" && n > 0 ? fmtInt(n) : "-");
const metricText = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) ? fmtInt(n) : "Belum ada data");

/** Postingan yang memang tersimpan di aplikasi (sinkron ekstensi atau arsip resmi); cakupan sinkron dihitung dari sini saja. */
const isStored = (p: SnSocialPost) => !p.sources || p.sources.some((src) => src !== "meta");

export interface MediaSosialPromoAudit {
  audits: PromoAuditItem[];
  problem: string | null;
  dataUntil: string | null;
}

function PlatformSummaryPanel({
  platform,
  label,
  dotClass,
  stats,
  range,
  activeOutlet,
  outletLabel,
  extSync,
  readOnly = false,
  className,
}: {
  platform: "instagram" | "tiktok";
  label: string;
  dotClass: string;
  stats: SnPlatformSosmedStats;
  range: string;
  activeOutlet: OutletChoice;
  outletLabel: string;
  extSync: UseSocialExtensionSyncResult;
  readOnly?: boolean;
  className?: string;
}) {
  const metrics = [
    { key: "followers", label: "Pengikut", value: numOrDash(stats.followers) },
    { key: "posts", label: "Postingan", value: numOrDash(stats.posts) },
    { key: "views", label: "Tayangan", value: numOrDash(stats.views?.total) },
    { key: "likes", label: "Suka", value: numOrDash(stats.likes?.total) },
  ];

  const hasAccount = stats.accounts > 0;
  const hasProfileTotal = stats.profilePostsTotal !== null && stats.profilePostsTotal > 0;
  const incomplete = hasProfileTotal && stats.syncedAccountPosts < stats.profilePostsTotal!;
  const syncPct = hasProfileTotal ? Math.min(100, Math.round((stats.syncedAccountPosts / stats.profilePostsTotal!) * 100)) : null;

  const syncedSummary = hasProfileTotal
    ? `${fmtInt(stats.syncedAccountPosts)} / ${fmtInt(stats.profilePostsTotal!)} profil`
    : `${fmtInt(stats.syncedAccountPosts)} postingan`;
  const latestSuffix = stats.latestSyncedPostAt ? ` (terbaru ${fmtDateShort(stats.latestSyncedPostAt)})` : "";

  const totalOutsideCount = stats.syncedAccountPosts > 0 ? stats.syncedAccountPosts : stats.outletAllPostsCount;
  const latestOutsideDate = stats.latestSyncedPostAt ?? stats.latestOutletPostAt;

  const syncBusy =
    extSync.savingBatch ||
    extSync.state?.status === "running" ||
    extSync.state?.status === "needs_human_action";
  const canQuickSync = !readOnly && hasAccount && extSync.extensionInstalled && !extSync.needsUpdate && !syncBusy;
  const syncButton = (text: string) =>
    canQuickSync ? (
      <button
        type="button"
        onClick={() => void extSync.startSync({ outletKey: activeOutlet, platform })}
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-navy-900 px-2.5 py-1 text-[11px] font-semibold text-cream-50 hover:bg-navy-800"
      >
        <RefreshCw className="h-3 w-3" aria-hidden />
        {text}
      </button>
    ) : null;

  const parentOnly =
    stats.parentHandles.length > 0 &&
    stats.parentHandles.every((h) => /^@(sanghyangresort|sanghyangsparesort)$/i.test(h));
  const contributorLabel = parentOnly
    ? `akun induk ${stats.parentHandles.join(", ")} yang menyebut ${outletLabel}`
    : `akun ${stats.parentHandles.join(", ")} (termasuk akun induk / arsip akun lama)`;

  return (
    <section data-platform-card={platform} className={cn("min-w-0 space-y-3", className)}>
      <div className="flex items-center justify-between gap-3 border-b border-cream-200 pb-2">
        <h3 className="flex items-center gap-2 text-base font-bold text-navy-900">
          <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", dotClass)} aria-hidden />
          {label}
        </h3>
        <span className="min-w-0 truncate text-xs font-semibold text-navy-500">
          {stats.handles.length > 0 ? stats.handles.join(", ") : `Belum ada akun ${label}`}
        </span>
      </div>

      <dl className="grid grid-cols-4 gap-2 text-center">
        {metrics.map((m) => (
          <div key={m.key}>
            <dt className="text-[11px] font-semibold uppercase tracking-wider text-navy-500">{m.label}</dt>
            <dd className="mt-1 text-base font-bold tabular-nums text-navy-900">{m.value}</dd>
          </div>
        ))}
      </dl>

      <p className="text-[11px] text-navy-600">
        Periode {range}
        {hasAccount ? ` · Total tersinkron akun: ${syncedSummary}${latestSuffix}` : ` · Belum ada akun ${label} khusus ${outletLabel}`}
      </p>

      {stats.parentAccountPosts > 0 && (
        <p className="rounded-xl border border-cream-200 bg-cream-50 px-3 py-1.5 text-[11px] text-navy-700">
          {stats.ownAccountPosts === 0
            ? `Semua ${fmtInt(stats.posts)} postingan pada ${range} berasal dari ${contributorLabel}${hasAccount ? `; akun ${stats.handles.join(", ")} belum memiliki postingan pada periode ini` : ""}.`
            : `Termasuk ${fmtInt(stats.parentAccountPosts)} postingan dari ${contributorLabel}.`}
        </p>
      )}

      {!hasAccount ? null : stats.posts === 0 && totalOutsideCount > 0 ? (
        <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
          <p className="leading-relaxed">
            Tidak ada postingan {label} pada {range}. Sebanyak <strong>{fmtInt(totalOutsideCount)} postingan</strong> tersinkron berada di luar
            rentang ini{latestOutsideDate ? ` (terbaru ${fmtDateShort(latestOutsideDate)})` : ""}. Pilih periode lain di atas untuk melihatnya.
          </p>
          {syncButton(`Sinkron ulang ${label}`)}
        </div>
      ) : stats.posts === 0 && stats.syncedAccountPosts === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cream-200 bg-cream-50 px-3 py-1.5 text-[11px] text-navy-700">
          <span>Belum ada postingan {label} yang tersinkron untuk akun ini.</span>
          {syncButton(`Sinkron ${label}`)}
        </div>
      ) : incomplete ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] font-medium text-amber-900">
          <span>
            Tersinkron {fmtInt(stats.syncedAccountPosts)} dari {fmtInt(stats.profilePostsTotal!)} postingan profil ({syncPct}%
            {stats.latestSyncedPostAt ? `, terbaru ${fmtDateShort(stats.latestSyncedPostAt)}` : ""}).
            {!readOnly && " Sinkronkan lewat Chrome biasa yang sudah login agar seluruh riwayat terbaca."}
          </span>
          {syncButton(`Sinkron ulang ${label}`)}
        </div>
      ) : hasProfileTotal ? (
        <p className="text-[11px] font-medium text-emerald-800">
          Cakupan profil lengkap: {fmtInt(stats.syncedAccountPosts)} / {fmtInt(stats.profilePostsTotal!)} postingan tersinkron
          {latestSuffix}.
        </p>
      ) : !readOnly && stats.syncedAccountPosts > 0 ? (
        <div className="flex justify-end">{syncButton(`Sinkron ulang ${label}`)}</div>
      ) : null}
    </section>
  );
}

/** Foto atau thumbnail postingan. URL CDN Meta bertanda tangan bisa kedaluwarsa, jadi gagal muat diganti tempat foto. */
export function PostThumbnail({ src, alt }: { src: string | null | undefined; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div className="flex aspect-square w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-cream-400 bg-cream-100 px-4 text-center text-xs font-medium text-navy-600">
        <ImageOff className="h-6 w-6 text-navy-400" aria-hidden />
        <span>{src ? "Foto tidak bisa dimuat" : "Belum ada foto pratinjau"}</span>
      </div>
    );
  }
  return (
    // Signed Meta CDN URLs span changing subdomains and require no-referrer, so next/image is not used.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="aspect-square w-full rounded-xl bg-cream-200 object-cover"
    />
  );
}

/** Kartu depan ringkas Bagian 3: foto, tanggal, caption 3 baris, tayangan/suka/komentar/simpan-bagikan, penanda belum dibalas, dan tombol rincian & komentar. */
export function SocialPostGridCard({
  post,
  followers,
  archiveDate,
  enrichment = null,
  onSelect,
}: {
  post: SnSocialPost;
  followers: number | null;
  archiveDate: string | null;
  enrichment?: PostInsightEnrichment | null;
  onSelect?: (post: SnSocialPost) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const score = postOverallScore(post.audit);
  const handle = post.account ? `@${post.account.replace(/^@/, "")}` : PLATFORM_NAME[post.platform];
  const typeLabel = socialPostTypeLabel(post.postType);
  const dateText = fmtDateShort(postDayWib(post.postedAt));
  const timeText = post.publishedAt
    ? new Date(post.publishedAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" })
    : null;
  const caption = post.caption.trim();
  const isLong = caption.length > 90 || caption.includes("\n");
  const effectiveViews = enrichment?.views ?? post.metrics?.views ?? null;
  const effectiveLikes = post.metrics?.likes ?? null;
  const effectiveComments = post.metrics?.comments ?? null;
  const savedVal = enrichment?.saved ?? null;
  const sharesVal = enrichment?.shares ?? post.metrics?.shares ?? null;
  const savedSharedTotal =
    savedVal !== null || sharesVal !== null ? (savedVal ?? 0) + (sharesVal ?? 0) : null;
  const unrepliedCount = enrichment?.unrepliedQuestionCount ?? 0;

  const likeRate = likeRatePercent(effectiveLikes, post.followers ?? post.metrics?.followers ?? followers);
  const collab = Array.isArray(post.collabAccounts) && post.collabAccounts.length > 0 ? post.collabAccounts : null;
  const subScores = [
    { key: "hook", label: "Hook", value: post.audit.hookScore },
    { key: "copy", label: "Copy", value: post.audit.copyScore },
    { key: "cta", label: "CTA", value: post.audit.ctaScore },
  ];

  return (
    <article
      aria-label={`${typeLabel} ${handle}, tayang ${dateText}`}
      className="flex h-full flex-col gap-3 rounded-2xl border border-cream-300 bg-white p-4 transition-colors hover:border-navy-400"
    >
      <div className="relative">
        {onSelect ? (
          <button
            type="button"
            onClick={() => onSelect(post)}
            aria-label={`Buka rincian dan komentar ${typeLabel} ${handle}, tayang ${dateText}`}
            className="block w-full cursor-pointer text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-navy-700 rounded-xl"
          >
            <PostThumbnail src={post.imageUrl} alt={`Pratinjau ${typeLabel} ${handle}, tayang ${dateText}`} />
          </button>
        ) : (
          <PostThumbnail src={post.imageUrl} alt={`Pratinjau ${typeLabel} ${handle}, tayang ${dateText}`} />
        )}
        <span className="pointer-events-none absolute left-2.5 top-2.5 rounded-full bg-navy-900/85 px-2.5 py-0.5 text-[11px] font-bold tracking-wide text-white">
          {typeLabel}
        </span>
        {unrepliedCount > 0 && (
          <span className="pointer-events-none absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-full bg-amber-500 px-2 py-0.5 text-[10px] font-bold text-white shadow">
            <AlertCircle className="h-3 w-3" aria-hidden />
            {fmtInt(unrepliedCount)} belum dibalas
          </span>
        )}
      </div>

      <div className="space-y-1.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="min-w-0 break-words font-semibold text-navy-900">
            {handle}
            {collab ? ` × ${collab.map((h) => `@${h.replace(/^@/, "")}`).join(", ")}` : ""}
          </span>
          <span className="text-navy-600">{`Tayang ${dateText}${timeText ? `, ${timeText} WIB` : ""}`}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <span className="rounded-md border border-cream-300 bg-cream-50 px-2 py-0.5 text-[11px] font-bold text-navy-800">
            {OUTLET_LABELS[post.outletKey] ?? post.outletKey}
          </span>
          <span className="rounded-md border border-navy-400 bg-white px-2 py-0.5 text-[11px] font-bold text-navy-800">
            {socialSourceLabel(post.sources, archiveDate)}
          </span>
        </div>
      </div>

      <div>
        <p className={cn("whitespace-pre-line break-words text-sm leading-relaxed text-navy-800", !expanded && "line-clamp-3")}>
          {caption || "Postingan tanpa teks"}
        </p>
        {isLong && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="mt-1 text-xs font-semibold text-navy-700 underline underline-offset-2 hover:text-navy-950"
          >
            {expanded ? "Ringkas teks" : "Lihat selengkapnya"}
          </button>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-2 rounded-xl border border-cream-200 bg-cream-50 p-2.5 text-center sm:grid-cols-4">
        <div>
          <dt className="text-[10px] font-semibold text-navy-600">Tayangan</dt>
          <dd className="text-sm font-bold tabular-nums text-navy-900">{metricText(effectiveViews)}</dd>
        </div>
        <div>
          <dt className="text-[10px] font-semibold text-navy-600">Suka</dt>
          <dd className="text-sm font-bold tabular-nums text-navy-900">{metricText(effectiveLikes)}</dd>
          {likeRate !== null && <dd className="text-[10px] tabular-nums text-navy-600">{likeRate.toLocaleString("id-ID")}%</dd>}
        </div>
        <div>
          <dt className="text-[10px] font-semibold text-navy-600">Komentar</dt>
          <dd className="text-sm font-bold tabular-nums text-navy-900">{metricText(effectiveComments)}</dd>
        </div>
        <div>
          <dt className="text-[10px] font-semibold text-navy-600">Simpan/Bagi</dt>
          <dd className="text-sm font-bold tabular-nums text-navy-900">
            {savedSharedTotal !== null ? fmtInt(savedSharedTotal) : "-"}
          </dd>
        </div>
      </dl>

      <div className="space-y-2 border-t border-cream-200 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <StatusPill tone={VERDICT_TONE[post.audit.statusVerdict] ?? "muted"}>
            <span className="text-xs">{post.audit.verdictLabel ?? VERDICT_LABEL[post.audit.statusVerdict] ?? post.audit.statusVerdict}</span>
          </StatusPill>
          <span className="text-xs font-bold tabular-nums text-navy-900">Skor {score}/100</span>
        </div>
        <dl className="grid grid-cols-3 gap-2 text-center text-xs">
          {subScores.map((sub) => (
            <div key={sub.key} className="rounded-lg border border-cream-300 bg-white p-1.5">
              <dt className="font-semibold text-navy-600">{sub.label}</dt>
              <dd className={cn("font-extrabold tabular-nums", sub.key === "cta" && sub.value < 60 ? "text-red-700" : "text-navy-900")}>{sub.value}</dd>
            </div>
          ))}
        </dl>
        {typeof post.audit.engagementRatePercent === "number" && (
          <p className="text-[11px] tabular-nums text-navy-600">
            Interaksi {post.audit.engagementRatePercent.toLocaleString("id-ID")}% dari tayangan
          </p>
        )}
        {(post.audit.recommendedRevisionHeadline || post.audit.actionDirective) && (
          <div className="space-y-1 rounded-xl border border-cream-300 bg-cream-50 p-2.5 text-xs leading-relaxed text-navy-800">
            <p className="flex items-center gap-1.5 font-bold text-navy-900">
              <Lightbulb className="h-3.5 w-3.5 text-amber-700" aria-hidden />
              Saran perbaikan
            </p>
            {post.audit.recommendedRevisionHeadline && <p>{post.audit.recommendedRevisionHeadline}</p>}
            {post.audit.actionDirective && <p className="text-navy-700">{post.audit.actionDirective}</p>}
          </div>
        )}
      </div>

      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-1">
        {onSelect && (
          <button
            type="button"
            onClick={() => onSelect(post)}
            className="skeuo-pill-dark inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold"
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden />
            Rincian &amp; komentar
          </button>
        )}
        <a
          href={post.postUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs font-semibold text-navy-800 underline underline-offset-2 hover:text-navy-950"
        >
          Buka di {PLATFORM_NAME[post.platform]}
          <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
      </div>
    </article>
  );
}

export function MediaSosialView({
  startDate,
  endDate,
  isCustomRange = false,
  activeOutlet,
  initialTab = "akun",
  socialCompareInitialData,
  allowRestrictedTabs = true,
  readOnly = false,
  actionsSlot,
}: {
  startDate: string;
  endDate: string;
  isCustomRange?: boolean;
  activeOutlet: OutletChoice;
  /** Opsional untuk kompatibilitas pemanggil lama; Audit Promo Outlet kini berada di tab Strategy. */
  promoAudit?: MediaSosialPromoAudit;
  /** Opsional untuk kompatibilitas pemanggil lama; Audit Promo Outlet kini berada di tab Strategy. */
  outletPromo?: OutletPromoAuditData;
  /** Sub-tab awal (bawaan Akun Sanghyang; "konten" diterima sebagai alias "akun"). */
  initialTab?: MediaSosialSubTab | "konten";
  /** Opsional untuk uji unit/SSR tab Kompetitor. */
  socialCompareInitialData?: CompetitorSocialComparison | null;
  /** False bagi pengguna non-farras: menghapus tab Kompetitor, Berita, Iklan, dan Strategy dari DOM. */
  allowRestrictedTabs?: boolean;
  /** True untuk akun baca-saja (gm/direksi): menyembunyikan panel ekstensi dan tombol sinkronisasi/unggah. */
  readOnly?: boolean;
  /** Slot tombol aksi di header (mis. Perbarui Semua Data untuk akun non-read-only). */
  actionsSlot?: ReactNode;
}) {
  const normalizedInitial = normalizeMediaTab(initialTab);
  const [prevInitialTab, setPrevInitialTab] = useState<MediaSosialSubTab>(normalizedInitial);
  const [activeTab, setActiveTab] = useState<MediaSosialSubTab>(normalizedInitial);
  if (prevInitialTab !== normalizedInitial) {
    setPrevInitialTab(normalizedInitial);
    setActiveTab(normalizedInitial);
  }

  const [posts, setPosts] = useState<SnSocialPost[]>([]);
  const [accounts, setAccounts] = useState<SnOfficialSocialAccount[]>([]);
  const [igAccounts, setIgAccounts] = useState<SnInstagramAccount[]>([]);
  const [meta, setMeta] = useState<SnMetaStatus | null>(null);
  const [archiveDate, setArchiveDate] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [insightsState, setInsightsState] = useState<{
    key: string;
    data: SocialInsightsApiResponse | null;
    error: string | null;
  }>({ key: "", data: null, error: null });
  const [platformFilter, setPlatformFilter] = useState<SocialPlatformFilter>("all");
  const [sortMode, setSortMode] = useState<PostSortMode>("newest");
  const [verdictFilter, setVerdictFilter] = useState<string>("all");
  const [showFormula, setShowFormula] = useState(false);
  const [selectedPost, setSelectedPost] = useState<SnSocialPost | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [visibleLimitState, setVisibleLimitState] = useState<{ key: string; limit: number }>({
    key: "",
    limit: POSTS_PAGE_SIZE,
  });

  const router = useRouter();
  const searchParams = useSearchParams();
  const reloadPosts = useCallback(() => {
    setReloadTick((t) => t + 1);
    router.refresh?.();
  }, [router]);
  const [liveExtSync, setLiveExtSync] = useState<UseSocialExtensionSyncResult>(NOOP_EXT_SYNC);
  const extSync = readOnly ? NOOP_EXT_SYNC : liveExtSync;

  // Menyegarkan Media Sosial otomatis saat "Perbarui Semua Data" atau "Tarik Data Sekarang" selesai (lintas tab via REFRESH_CHANNEL & satu tab).
  useEffect(() => {
    void REFRESH_CHANNEL;
    return subscribeUnifiedRefreshEnded(() => reloadPosts());
  }, [reloadPosts]);

  // 1. Muat daftar seluruh postingan (Instagram paginasi penuh Meta + DB ekstensi IG & TikTok, tanpa Facebook).
  useEffect(() => {
    let live = true;
    fetch("/api/marketing-sosmed", { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as (SnSocialApiResponse & { error?: string }) | null;
        if (!res.ok || !json || !Array.isArray(json.posts)) {
          throw marketingApiErrorFromResponse(res.status, json?.error);
        }
        return json;
      })
      .then((json) => {
        if (!live) return;
        setPosts(json.posts.filter((p) => p.platform !== "facebook"));
        setAccounts((json.officialAccounts ?? []).filter((a) => a.platform !== "facebook"));
        setIgAccounts(json.accounts ?? []);
        setMeta(json.meta ?? null);
        setArchiveDate(json.crawledSource?.crawledAt ?? null);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!live) return;
        setError(
          formatMarketingClientError(
            err,
            (detail) => `Data Media Sosial tidak dapat dimuat (${detail}). Coba muat ulang halaman beberapa saat lagi.`,
          ),
        );
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [reloadTick]);

  const insightsQueryKey = `${activeOutlet}|${startDate}|${endDate}|${reloadTick}`;
  const insights = insightsState.key === insightsQueryKey ? insightsState.data : null;
  const insightsError = insightsState.key === insightsQueryKey ? insightsState.error : null;
  const insightsLoading = insightsState.key !== insightsQueryKey;

  // 2. Muat analitik Alur Penonton, Demografi, Website GA4, TikTok Studio, & enrichment postingan periode aktif.
  useEffect(() => {
    let live = true;
    const params = new URLSearchParams({
      outlet: activeOutlet,
      startDate,
      endDate,
    });
    fetch(`/api/marketing-sosmed/insights?${params.toString()}`, { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as (Partial<SocialInsightsApiResponse> & { error?: string }) | null;
        if (!res.ok || !json?.success || !json.instagram || !json.preferences) {
          throw marketingApiErrorFromResponse(res.status, json?.error);
        }
        return json as SocialInsightsApiResponse;
      })
      .then((data) => {
        if (!live) return;
        setInsightsState({ key: insightsQueryKey, data, error: null });
      })
      .catch((err: unknown) => {
        if (!live) return;
        setInsightsState({
          key: insightsQueryKey,
          data: null,
          error: formatMarketingClientError(
            err,
            (detail) => `Analitik alur penonton dan demografi belum dapat dimuat (${detail}).`,
          ),
        });
      });
    return () => {
      live = false;
    };
  }, [activeOutlet, startDate, endDate, insightsQueryKey]);

  const buildSubUrl = (nextOutlet: OutletChoice, nextTab: MediaSosialSubTab) => {
    const params = new URLSearchParams();
    params.set("bagian", "media-sosial");
    params.set("lihat", nextOutlet);
    if (nextTab === "kompetitor") {
      params.set("tab", "kompetitor");
    }
    const urlStart = searchParams.get("startDate");
    const urlEnd = searchParams.get("endDate");
    if (isCustomRange || (urlStart && urlEnd)) {
      params.set("startDate", isCustomRange ? startDate : urlStart!);
      params.set("endDate", isCustomRange ? endDate : urlEnd!);
    }
    return `/marketing?${params.toString()}`;
  };

  const handleSelectOutlet = (nextOutlet: OutletChoice) => {
    router.push(buildSubUrl(nextOutlet, activeTab), { scroll: false });
  };

  const handleSelectTab = (nextTab: MediaSosialSubTab) => {
    setActiveTab(nextTab);
    router.replace?.(buildSubUrl(activeOutlet, nextTab), { scroll: false });
  };

  const range = rangeText(startDate, endDate);

  const latestDay = useMemo(
    () =>
      posts.reduce<string | null>((best, p) => {
        const day = postDayWib(p.postedAt);
        return /^\d{4}-\d{2}-\d{2}$/.test(day) && (!best || day > best) ? day : best;
      }, null),
    [posts],
  );

  // Semua postingan outlet aktif lintas tanggal (Instagram & TikTok saja, tanpa Facebook).
  const outletAllPosts = useMemo(
    () => (activeOutlet === "all" ? posts : posts.filter((p) => p.outletKey === activeOutlet)),
    [posts, activeOutlet],
  );

  // Periode aktif selalu berlaku, termasuk periode bawaan (awal bulan sampai hari ini, WIB).
  const periodPosts = useMemo(() => socialPostsInPeriod(outletAllPosts, startDate, endDate), [outletAllPosts, startDate, endDate]);

  const badgeByOutlet = useMemo(() => {
    if (posts.length === 0) return undefined;
    const allInPeriod = socialPostsInPeriod(posts, startDate, endDate);
    const map: Partial<Record<OutletChoice, string>> = {};
    for (const tab of OUTLET_TABS) {
      const count = tab.key === "all" ? allInPeriod.length : allInPeriod.filter((p) => p.outletKey === tab.key).length;
      if (count > 0) map[tab.key] = fmtInt(count);
    }
    return map;
  }, [posts, startDate, endDate]);

  const enrichments = useMemo(() => insights?.postEnrichments ?? {}, [insights]);

  const unrepliedPostsCount = useMemo(
    () =>
      periodPosts.filter((p) => {
        if (platformFilter !== "all" && p.platform !== platformFilter) return false;
        return (enrichments[p.postUrl]?.unrepliedQuestionCount ?? 0) > 0;
      }).length,
    [periodPosts, platformFilter, enrichments],
  );

  const shownPosts = useMemo(() => {
    let list = periodPosts.filter((p) => (platformFilter === "all" ? true : p.platform === platformFilter));
    if (verdictFilter !== "all") {
      list = list.filter((p) => p.audit.statusVerdict === verdictFilter);
    }
    if (sortMode === "unreplied_comments") {
      list = list.filter((p) => (enrichments[p.postUrl]?.unrepliedQuestionCount ?? 0) > 0);
      return [...list].sort(
        (a, b) =>
          (enrichments[b.postUrl]?.unrepliedQuestionCount ?? 0) -
            (enrichments[a.postUrl]?.unrepliedQuestionCount ?? 0) ||
          (b.metrics?.comments ?? 0) - (a.metrics?.comments ?? 0),
      );
    }
    if (sortMode === "most_comments") {
      return [...list].sort(
        (a, b) => (b.metrics?.comments ?? -1) - (a.metrics?.comments ?? -1) || b.postedAt.localeCompare(a.postedAt),
      );
    }
    if (sortMode === "most_saved_shared") {
      const scoreSavedShared = (p: SnSocialPost) => {
        const e = enrichments[p.postUrl];
        const saved = e?.saved ?? 0;
        const shares = e?.shares ?? p.metrics?.shares ?? 0;
        const hasAny = e?.saved !== null && e?.saved !== undefined
          ? true
          : (e?.shares !== null && e?.shares !== undefined) || (p.metrics?.shares !== null && p.metrics?.shares !== undefined);
        return hasAny ? saved + shares : -1;
      };
      return [...list].sort(
        (a, b) => scoreSavedShared(b) - scoreSavedShared(a) || (b.metrics?.likes ?? -1) - (a.metrics?.likes ?? -1),
      );
    }
    return list;
  }, [periodPosts, platformFilter, verdictFilter, sortMode, enrichments]);

  const listScopeKey = `${activeOutlet}|${startDate}|${endDate}|${platformFilter}|${sortMode}|${verdictFilter}`;
  const visibleLimit = visibleLimitState.key === listScopeKey ? visibleLimitState.limit : POSTS_PAGE_SIZE;
  const visiblePosts = useMemo(() => shownPosts.slice(0, visibleLimit), [shownPosts, visibleLimit]);
  const remainingPosts = Math.max(0, shownPosts.length - visiblePosts.length);

  const selectedPostAvgComments = useMemo(() => {
    if (!selectedPost) return null;
    const samePlatform = outletAllPosts.filter((p) => p.platform === selectedPost.platform);
    const selectedHandle = selectedPost.account?.trim().replace(/^@/, "").toLowerCase() ?? null;
    const sameAccount = selectedHandle
      ? samePlatform.filter((p) => p.account?.trim().replace(/^@/, "").toLowerCase() === selectedHandle)
      : [];
    const pool = sameAccount.length > 0 ? sameAccount : samePlatform;
    const counts = pool
      .map((p) => p.metrics?.comments)
      .filter((c): c is number => typeof c === "number" && Number.isFinite(c));
    if (counts.length === 0) return null;
    return counts.reduce((s, n) => s + n, 0) / counts.length;
  }, [outletAllPosts, selectedPost]);

  // Total tayangan terpantau diselaraskan dengan angka efektif per kartu (enrichment Meta -> metrics tersimpan) sesuai filter aktif.
  const monitoredViewsTotal = useMemo(() => {
    let sum = 0;
    let counted = 0;
    for (const p of shownPosts) {
      const v = enrichments[p.postUrl]?.views ?? p.metrics?.views ?? null;
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
        sum += v;
        counted += 1;
      }
    }
    return counted > 0 ? sum : null;
  }, [shownPosts, enrichments]);

  const visibleAccounts = useMemo(() => {
    const filtered = accounts.filter((a) => a.platform !== "facebook");
    if (activeOutlet === "all") return filtered;
    return filtered.filter((a) => a.outlets.includes(activeOutlet));
  }, [accounts, activeOutlet]);

  const parentInstagram = useMemo(
    () => accounts.find((a) => a.platform === "instagram" && a.outlets.includes("resort"))?.label ?? "@sanghyangresort",
    [accounts],
  );

  const accountCoverage: Record<string, SnSocialAccountCoverage> = useMemo(
    () => summarizeSocialAccountCoverage(posts.filter(isStored), accounts),
    [posts, accounts],
  );

  const stats = useMemo(
    () => computeSosmedStats(periodPosts, visibleAccounts, accountCoverage, outletAllPosts),
    [periodPosts, visibleAccounts, accountCoverage, outletAllPosts],
  );

  const sourceNotes = useMemo(
    () => metaAccountNotes({ outlet: activeOutlet, accounts: igAccounts, meta, posts }),
    [activeOutlet, igAccounts, meta, posts],
  );

  const outletLabel = OUTLET_LABELS[activeOutlet] ?? "Semua Outlet";

  const fallbackPreferences = useMemo(() => {
    const periodFiltered = periodPosts.filter((p) => (platformFilter === "all" ? true : p.platform === platformFilter));
    const allFiltered = outletAllPosts.filter((p) => (platformFilter === "all" ? true : p.platform === platformFilter));
    const usePeriod = periodFiltered.length >= 5;
    const pool = usePeriod ? periodFiltered : allFiltered;
    const platTag = platformFilter === "instagram" ? "Instagram" : platformFilter === "tiktok" ? "TikTok" : "IG & TikTok";
    return analyzeAccountPreferences({
      posts: pool,
      scopeLabel: usePeriod
        ? `${outletLabel} (${platTag}) · periode terpilih`
        : `${outletLabel} (${platTag}) · seluruh riwayat postingan`,
    });
  }, [periodPosts, outletAllPosts, platformFilter, outletLabel]);

  const followersForPost = (post: SnSocialPost): number | null => {
    if (!post.account) return null;
    return accountCoverage[socialAccountKey(post.platform, post.account)]?.followers ?? null;
  };

  const unifiedTabs = useMemo(
    () =>
      buildUnifiedMarketingTabs({
        outlet: activeOutlet,
        isCustomRange,
        startDate,
        endDate,
        allowRestrictedTabs,
      }),
    [activeOutlet, isCustomRange, startDate, endDate, allowRestrictedTabs],
  );

  return (
    <div className="min-w-0 space-y-4">
      {!readOnly && <SocialExtensionSyncBridge onSynced={reloadPosts} onChange={setLiveExtSync} />}
      <SkeuoCard className="min-w-0 space-y-5 p-4 sm:p-5">
        <header className="min-w-0 space-y-3">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-navy-500">
            <nav aria-label="Jejak lokasi Media Sosial" className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span>Marketing</span>
              <span aria-hidden>/</span>
              <span>Media Sosial</span>
              <span aria-hidden>/</span>
              <span className="font-semibold text-navy-900">{outletLabel}</span>
            </nav>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <span className="rounded-full border border-cream-300 bg-white px-2.5 py-0.5 text-[11px] font-medium text-navy-700">
                Periode: <strong className="font-semibold text-navy-900">{range}</strong>
              </span>
              {actionsSlot}
            </div>
          </div>

          <SnOutletSelector
            variant="compact"
            selectedOutlet={activeOutlet}
            onSelectOutlet={handleSelectOutlet}
            badgeByOutlet={badgeByOutlet}
            ariaLabel="Pilih outlet Media Sosial"
          />

          <div className="border-t border-cream-200 pt-3">
            <h2 className="text-xl font-semibold tracking-tight text-navy-900 sm:text-2xl">
              Media Sosial: {outletLabel}
            </h2>
            <p className="mt-0.5 text-xs text-navy-600">
              {loading
                ? `Memuat postingan ${range}...`
                : `${fmtInt(periodPosts.length)} postingan pada ${range} (dari ${fmtInt(outletAllPosts.length)} postingan Instagram & TikTok ${outletLabel} yang terbaca). ${
                    latestDay ? `Terbaru ${fmtDateShort(latestDay)}.` : ""
                  }`}
            </p>
          </div>

          <SnUnderlineTabs
            items={unifiedTabs}
            activeKey="media-sosial"
            ariaLabel="Navigasi Marketing"
          />

          <div
            role="tablist"
            aria-label="Sub-bagian Media Sosial"
            className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 whitespace-nowrap"
          >
            {MEDIA_SUB_TABS.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleSelectTab(tab.key)}
                  className={cn(
                    "shrink-0 rounded-full border px-3 py-1 text-xs font-semibold transition-colors whitespace-nowrap",
                    active
                      ? "border-navy-900 bg-navy-900 text-white"
                      : "border-cream-300 bg-white text-navy-700 hover:border-navy-600 hover:text-navy-900",
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </header>

        {error && (
          <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-medium text-red-800">
            {error}
          </div>
        )}

        {/* SUB-TAB 1: AKUN SANGHYANG */}
        {activeTab === "akun" && (
          <div className="min-w-0 space-y-6">
            <div className="space-y-2.5 border-b border-cream-200 pb-4">
              <p role="note" className="text-xs leading-relaxed text-navy-600">
                {latestDay ? `Postingan akun Instagram & TikTok resmi terakhir tercatat ${fmtDateShort(latestDay)}` : "Postingan akun resmi belum terbaca"}
                {" "}(postingan akun induk masuk ke unit bisnis yang disebut di keterangannya). Data Instagram resmi diambil langsung dari akun Meta yang tersambung beserta seluruh riwayat postingannya; tayangan TikTok dan akun IG lain dilengkapi lewat Ekstensi Chrome.
              </p>
              {!readOnly && <SnExtensionPanel sync={extSync} compact outletKey={activeOutlet} outletLabel={outletLabel} />}
            </div>

            {/* BAGIAN 1: ALUR PENONTON */}
            <SocialAudienceFunnel
              insights={insights}
              loading={insightsLoading}
              insightsError={insightsError}
              activeOutlet={activeOutlet}
              platformFilter={platformFilter}
              onPlatformFilterChange={setPlatformFilter}
              tiktokSyncedViews={stats.tiktok.views?.total ?? null}
              instagramSyncedViews={stats.instagram.views?.total ?? null}
              rangeLabel={range}
            />

            {/* BAGIAN 2: PENONTON & YANG MEREKA SUKA (2 kotak berdampingan) */}
            <SocialDemographicsPreferences
              insights={insights}
              fallbackPreferences={fallbackPreferences}
              platformFilter={platformFilter}
              activeOutlet={activeOutlet}
              readOnly={readOnly}
              onStudioUpdated={reloadPosts}
            />

            {/* Ringkasan Instagram & TikTok datar tanpa nested card */}
            <div className="grid grid-cols-1 divide-y divide-cream-200 border-b border-cream-200 pb-5 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
              <PlatformSummaryPanel
                platform="instagram"
                label="Instagram"
                dotClass="bg-[#E1306C]"
                stats={stats.instagram}
                range={range}
                activeOutlet={activeOutlet}
                outletLabel={outletLabel}
                extSync={extSync}
                readOnly={readOnly}
                className="pb-4 sm:pb-0 sm:pr-5"
              />
              <PlatformSummaryPanel
                platform="tiktok"
                label="TikTok"
                dotClass="bg-navy-900"
                stats={stats.tiktok}
                range={range}
                activeOutlet={activeOutlet}
                outletLabel={outletLabel}
                extSync={extSync}
                readOnly={readOnly}
                className="pt-4 sm:pl-5 sm:pt-0"
              />
            </div>

            {/* Strip ringkas 1 baris tautan akun resmi (tanpa Facebook) */}
            <div className="flex flex-wrap items-center gap-2 border-b border-cream-200 pb-4 text-xs">
              <span className="font-semibold text-navy-700">
                {activeOutlet === "all" ? "Akun resmi:" : `Akun resmi ${outletLabel}:`}
              </span>
              {visibleAccounts.length === 0 ? (
                <span className="text-navy-600">
                  Belum ada akun khusus {outletLabel} (postingan akun induk {parentInstagram} yang menyebut outlet ini ikut ditampilkan di bawah).
                </span>
              ) : (
                visibleAccounts.map((acc) => (
                  <a
                    key={acc.url}
                    href={acc.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-full border border-cream-300 bg-white px-2.5 py-1 text-navy-800 transition hover:border-navy-600 hover:text-navy-950"
                  >
                    <span className="text-[10px] font-semibold uppercase text-navy-500">
                      {PLATFORM_NAME[acc.platform as SnSocialPost["platform"]] ?? acc.platform}
                    </span>
                    <span className="font-mono text-xs font-semibold">{acc.label}</span>
                    <ExternalLink className="h-3 w-3 shrink-0 text-navy-500" aria-hidden />
                  </a>
                ))
              )}
              <a
                href={OFFICIAL_ACCOUNTS_SOURCE}
                target="_blank"
                rel="noreferrer"
                className="ml-auto text-[11px] font-medium text-navy-600 underline hover:text-navy-900"
              >
                Sumber: sanghyang.com
              </a>
            </div>

            {/* BAGIAN 3: SEMUA POSTINGAN & KOMENTAR ASLI */}
            <section aria-label="Semua Postingan dan Komentar Asli" className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <h3 className="text-base font-semibold text-navy-900">
                    3. Semua Postingan &amp; Komentar Asli · {outletLabel}
                  </h3>
                  <p className="text-xs text-navy-600">
                    {fmtInt(shownPosts.length)} postingan pada {range}. Klik kartu atau tombol <strong>Rincian &amp; komentar</strong> untuk membaca perjalanan postingan, alasan ramai komentar, dan komentar asli orang beserta status balasan admin.
                  </p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-xs text-navy-700">
                    <span className="tabular-nums">
                      <span className="font-semibold text-navy-900">Skor mutu caption:</span>{" "}
                      {stats.caption
                        ? `${stats.caption.score}/100 (Hook ${stats.caption.hook} · Copy ${stats.caption.copy} · CTA ${stats.caption.cta})`
                        : "Belum ada data"}
                    </span>
                    <span aria-hidden className="text-cream-400">
                      ·
                    </span>
                    <span className="tabular-nums">
                      <span className="font-semibold text-navy-900">Tayangan terpantau:</span>{" "}
                      {monitoredViewsTotal !== null ? `${fmtInt(monitoredViewsTotal)} tayangan` : "Belum ada data"}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-expanded={showFormula}
                    onClick={() => setShowFormula((v) => !v)}
                    className="skeuo-pill-light inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-semibold"
                  >
                    <HelpCircle className="h-3.5 w-3.5" aria-hidden />
                    Rumus skor caption
                  </button>
                  <select
                    value={verdictFilter}
                    onChange={(e) => setVerdictFilter(e.target.value)}
                    aria-label="Saring status efektivitas"
                    className="h-9 rounded-full border border-cream-300 bg-white px-3 text-xs font-semibold text-navy-800"
                  >
                    {VERDICT_OPTIONS.map((v) => (
                      <option key={v.key} value={v.key}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Pilihan urut / saring Bagian 3 */}
              <div role="group" aria-label="Urutkan dan saring postingan" className="flex flex-wrap items-center gap-1.5">
                {POST_SORT_OPTIONS.map((opt) => {
                  const active = sortMode === opt.key;
                  const countSuffix =
                    opt.key === "unreplied_comments" && unrepliedPostsCount > 0 ? ` (${fmtInt(unrepliedPostsCount)})` : "";
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSortMode(opt.key)}
                      className={cn(
                        "rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors",
                        active
                          ? "border-navy-900 bg-navy-900 text-white"
                          : opt.key === "unreplied_comments" && unrepliedPostsCount > 0
                            ? "border-amber-400 bg-amber-50 text-amber-950 hover:bg-amber-100"
                            : "border-cream-300 bg-white text-navy-700 hover:border-navy-600 hover:text-navy-900",
                      )}
                    >
                      {opt.label}
                      {countSuffix}
                    </button>
                  );
                })}
              </div>

              {showFormula && (
                <section className="space-y-2.5 rounded-2xl border border-cream-300 bg-cream-50 p-4">
                  <div className="flex items-center justify-between border-b border-cream-200 pb-2">
                    <h4 className="text-sm font-semibold text-navy-900">Transparansi Rumus Skor Mutu Caption (0-100)</h4>
                    <button type="button" onClick={() => setShowFormula(false)} className="text-xs font-semibold text-navy-600 hover:text-navy-900">
                      Tutup
                    </button>
                  </div>
                  <p className="text-xs text-navy-600">
                    Skor Mutu Caption dihitung secara deterministik dari tiga pilar terukur tanpa angka sintetis:
                  </p>
                  <ul className="space-y-1.5 text-xs text-navy-800">
                    <li>
                      <strong>1. Daya Tarik Awal (Hook · Bobot 35%):</strong> Mendeteksi kata penarik perhatian di baris awal (promo, spesial, terbatas, hemat, diskon) serta retensi format video pendek (Reels/TikTok).
                    </li>
                    <li>
                      <strong>2. Kejelasan Penawaran (Copywriting · Bobot 35%):</strong> Memeriksa kejelasan harga atau persentase hemat serta keunggulan fasilitas pantai/sunset.
                    </li>
                    <li>
                      <strong>3. Ajakan Bertindak (CTA · Bobot 30%):</strong> Mendeteksi kejelasan instruksi pemesanan langsung (WhatsApp, DM, tautan bio, reservasi).
                    </li>
                  </ul>
                  <p className="rounded-lg border border-cream-300 bg-white px-3 py-2 font-mono text-xs text-navy-900">
                    Skor Akhir = (Hook × 0.35) + (Copywriting × 0.35) + (CTA × 0.30)
                  </p>
                </section>
              )}

              {!loading && (
                <ul
                  aria-label="Sumber postingan"
                  className="space-y-1 rounded-xl border border-cream-200 bg-cream-50 px-3.5 py-2.5 text-xs leading-relaxed text-navy-700"
                >
                  {sourceNotes.map((note) => (
                    <li
                      key={note.handle ?? note.state}
                      className={cn(note.state === "unreadable" || note.state === "unavailable" ? "font-medium text-amber-900" : undefined)}
                    >
                      {note.text}
                    </li>
                  ))}
                </ul>
              )}

              {loading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-navy-600">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  Memuat data postingan...
                </div>
              ) : sortMode === "unreplied_comments" && insightsLoading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-navy-600">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  Memeriksa komentar postingan yang belum dibalas admin...
                </div>
              ) : shownPosts.length === 0 ? (
                <p className="rounded-xl bg-cream-100 p-8 text-center text-sm text-navy-600">
                  {periodPosts.length === 0
                    ? `Belum ada data postingan ${outletLabel} pada ${range}.`
                    : sortMode === "unreplied_comments"
                      ? `Tidak ada postingan ${outletLabel} pada ${range} yang terdeteksi memiliki pertanyaan belum dibalas admin.`
                      : `Tidak ada postingan ${outletLabel} pada ${range} yang cocok dengan saringan terpilih.`}
                </p>
              ) : (
                <div className="space-y-4">
                  <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {visiblePosts.map((post) => (
                      <li key={post.id} className="min-w-0">
                        <SocialPostGridCard
                          post={post}
                          followers={followersForPost(post)}
                          archiveDate={archiveDate}
                          enrichment={enrichments[post.postUrl] ?? null}
                          onSelect={setSelectedPost}
                        />
                      </li>
                    ))}
                  </ul>
                  {remainingPosts > 0 && (
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          setVisibleLimitState({
                            key: listScopeKey,
                            limit: visibleLimit + POSTS_PAGE_SIZE,
                          })
                        }
                        className="skeuo-pill-dark rounded-full px-4 py-2 text-xs font-semibold"
                      >
                        {`Tampilkan ${fmtInt(Math.min(POSTS_PAGE_SIZE, remainingPosts))} postingan berikutnya (tersisa ${fmtInt(remainingPosts)})`}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setVisibleLimitState({
                            key: listScopeKey,
                            limit: shownPosts.length,
                          })
                        }
                        className="skeuo-pill-light rounded-full px-4 py-2 text-xs font-semibold"
                      >
                        {`Tampilkan semua (${fmtInt(shownPosts.length)})`}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {/* SUB-TAB 2: KOMPETITOR */}
        {activeTab === "kompetitor" && (
          <div className="min-w-0">
            <SnCompetitorSocialPanel
              outlet={activeOutlet}
              startDate={startDate}
              endDate={endDate}
              initialData={socialCompareInitialData}
              reloadTick={reloadTick}
            />
          </div>
        )}
      </SkeuoCard>

      {selectedPost && (
        <SocialPostDetailModal
          key={selectedPost.id}
          post={selectedPost}
          enrichment={enrichments[selectedPost.postUrl] ?? null}
          accountAvgComments={selectedPostAvgComments}
          onClose={() => setSelectedPost(null)}
        />
      )}
    </div>
  );
}
