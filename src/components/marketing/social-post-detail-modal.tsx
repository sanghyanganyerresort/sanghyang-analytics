"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, ExternalLink, Loader2, MessageSquare, X } from "lucide-react";
import { StatusPill } from "@/components/skeuo/ui";
import {
  OUTLET_LABELS,
  fmtDateShort,
  postDayWib,
  postOverallScore,
  socialPostTypeLabel,
  type SnSocialPost,
} from "@/lib/marketing/market-intelligence-types";
import type { PostDetailApiResponse, PostInsightEnrichment } from "@/lib/marketing/social-insights";
import { cn } from "@/lib/utils";

const fmtInt = (n: number) => Math.round(n).toLocaleString("id-ID");
const metricOrEmpty = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? fmtInt(n) : "Belum ada data";

function formatCommentTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const PROFILE_ACTIVITY_LABELS: Record<string, string> = {
  bio_link_clicked: "Klik tautan bio",
  call: "Tombol telepon",
  direction: "Tombol arah peta",
  email: "Tombol email",
  text: "Tombol pesan/SMS",
  other: "Aksi profil lain",
};

function formatProfileActivityEntries(bd: Record<string, number> | undefined): Array<{ label: string; count: number }> {
  if (!bd) return [];
  return Object.entries(bd)
    .filter(([, count]) => typeof count === "number" && count > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, count]) => ({
      label: PROFILE_ACTIVITY_LABELS[k.toLowerCase()] ?? k,
      count,
    }));
}

type CommentFilter = "all" | "unreplied" | "questions";

export interface SocialPostDetailModalProps {
  post: SnSocialPost;
  enrichment?: PostInsightEnrichment | null;
  accountAvgComments?: number | null;
  onClose: () => void;
}

/** Panel rincian postingan saat kartu diklik: perjalanan postingan, kenapa ramai komentar, dan komentar asli beserta balasan admin. */
export function SocialPostDetailModal({
  post,
  enrichment,
  accountAvgComments,
  onClose,
}: SocialPostDetailModalProps) {
  const titleId = useId();
  const postKey = `${post.id}|${post.postUrl}`;
  const [fetchState, setFetchState] = useState<{
    key: string;
    detail: PostDetailApiResponse | null;
    error: string | null;
  }>({ key: "", detail: null, error: null });
  const [commentFilter, setCommentFilter] = useState<CommentFilter>("all");
  const detail = fetchState.key === postKey ? fetchState.detail : null;
  const error = fetchState.key === postKey ? fetchState.error : null;
  const loading = fetchState.key !== postKey;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let live = true;
    const params = new URLSearchParams();
    params.set("postUrl", post.postUrl);
    params.set("platform", post.platform === "tiktok" ? "tiktok" : "instagram");
    const mediaId = post.metaMediaId ?? enrichment?.mediaId ?? null;
    if (mediaId) params.set("mediaId", mediaId);
    if (post.account) params.set("account", post.account);
    params.set("postType", post.postType);
    if (post.mediaProductType) params.set("mediaProductType", post.mediaProductType);
    if (typeof accountAvgComments === "number" && Number.isFinite(accountAvgComments)) {
      params.set("accountAvgComments", String(accountAvgComments));
    }
    if (typeof post.metrics?.views === "number") params.set("views", String(post.metrics.views));
    if (typeof post.metrics?.likes === "number") params.set("likes", String(post.metrics.likes));
    if (typeof post.metrics?.comments === "number") {
      params.set("comments", String(post.metrics.comments));
      params.set("reportedComments", String(post.metrics.comments));
    }
    if (typeof post.metrics?.shares === "number") params.set("shares", String(post.metrics.shares));

    fetch(`/api/marketing-sosmed/post-detail?${params.toString()}`, { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as (PostDetailApiResponse & { error?: string }) | null;
        if (!res.ok || !json?.success) {
          throw new Error(json?.error ?? `Server menjawab ${res.status}`);
        }
        return json;
      })
      .then((json) => {
        if (!live) return;
        setFetchState({ key: postKey, detail: json, error: null });
      })
      .catch((err: unknown) => {
        if (!live) return;
        setFetchState({
          key: postKey,
          detail: null,
          error: err instanceof Error ? err.message : "Gagal memuat rincian postingan.",
        });
      });

    return () => {
      live = false;
    };
  }, [post, postKey, enrichment, accountAvgComments]);

  const handle = post.account ? `@${post.account.replace(/^@/, "")}` : post.platform === "tiktok" ? "TikTok" : "Instagram";
  const typeLabel = socialPostTypeLabel(post.postType);
  const dateText = fmtDateShort(postDayWib(post.postedAt));
  const platformName = post.platform === "tiktok" ? "TikTok" : "Instagram";
  const score = postOverallScore(post.audit);

  const metrics = {
    views: detail?.metrics.views ?? enrichment?.views ?? post.metrics?.views ?? null,
    reach: detail?.metrics.reach ?? enrichment?.reach ?? null,
    likes: detail?.metrics.likes ?? post.metrics?.likes ?? null,
    comments: detail?.metrics.comments ?? post.metrics?.comments ?? null,
    saved: detail?.metrics.saved ?? enrichment?.saved ?? null,
    shares: detail?.metrics.shares ?? enrichment?.shares ?? post.metrics?.shares ?? null,
    profileVisits: detail?.metrics.profileVisits ?? enrichment?.profileVisits ?? null,
    bioLinkClicks: detail?.metrics.bioLinkClicks ?? enrichment?.bioLinkClicks ?? null,
    follows: detail?.metrics.follows ?? enrichment?.follows ?? null,
    avgWatchTimeSeconds: detail?.metrics.avgWatchTimeSeconds ?? enrichment?.avgWatchTimeSeconds ?? null,
  };

  const analysis = detail?.commentAnalysis ?? null;
  const filteredComments = useMemo(() => {
    if (!analysis) return [];
    if (commentFilter === "unreplied") return analysis.comments.filter((c) => c.needsAdminReply);
    if (commentFilter === "questions") return analysis.comments.filter((c) => c.isQuestion);
    return analysis.comments;
  }, [analysis, commentFilter]);

  const isVideoPost = post.postType === "reels" || post.postType === "tiktok_video";
  // Video FEED Instagram (mediaProductType="FEED") mendukung metrik kunjungan profil, klik bio, dan ikuti; hanya REELS yang tidak.
  const isIgReel =
    post.platform === "instagram" &&
    (post.mediaProductType ? post.mediaProductType.toUpperCase() === "REELS" : post.postType === "reels");
  const hasProfileMetrics =
    metrics.profileVisits !== null || metrics.bioLinkClicks !== null || metrics.follows !== null;
  const activityEntries = formatProfileActivityEntries(detail?.metrics.profileActivityBreakdown);

  const metricBoxes = [
    { label: "Ditonton", value: metricOrEmpty(metrics.views) },
    { label: "Dijangkau", value: metricOrEmpty(metrics.reach) },
    { label: "Suka", value: metricOrEmpty(metrics.likes) },
    { label: "Komentar", value: metricOrEmpty(metrics.comments) },
    { label: "Disimpan", value: metricOrEmpty(metrics.saved) },
    { label: "Dibagikan", value: metricOrEmpty(metrics.shares) },
    ...(!isIgReel || hasProfileMetrics
      ? [
          { label: "Kunjungi Profil", value: metricOrEmpty(metrics.profileVisits) },
          { label: "Klik Tautan Bio", value: metricOrEmpty(metrics.bioLinkClicks) },
          { label: "Mulai Ikuti", value: metricOrEmpty(metrics.follows) },
        ]
      : []),
    ...(isVideoPost || metrics.avgWatchTimeSeconds !== null
      ? [
          {
            label: "Lama Tonton",
            value:
              metrics.avgWatchTimeSeconds !== null
                ? `${metrics.avgWatchTimeSeconds.toLocaleString("id-ID", { maximumFractionDigits: 1 })} detik`
                : "Belum ada data",
          },
        ]
      : []),
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/55 p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-cream-300 bg-white shadow-2xl"
      >
        {/* Header modal */}
        <header className="flex items-start justify-between gap-3 border-b border-cream-200 bg-cream-50 px-5 py-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="rounded-full bg-navy-900 px-2.5 py-0.5 font-bold text-white">{typeLabel}</span>
              <span className="rounded-full border border-cream-300 bg-white px-2 py-0.5 font-semibold text-navy-800">
                {platformName}
              </span>
              <span className="rounded-full border border-cream-300 bg-white px-2 py-0.5 font-semibold text-navy-700">
                {OUTLET_LABELS[post.outletKey] ?? post.outletKey}
              </span>
            </div>
            <h3 id={titleId} className="text-base font-bold text-navy-900">
              Rincian Postingan · {handle}
            </h3>
            <p className="text-xs text-navy-600">Tayang {dateText}</p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <a
              href={post.postUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="skeuo-pill-light inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold"
            >
              Buka di {platformName}
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup rincian postingan"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-cream-300 bg-white text-navy-700 hover:bg-cream-100 hover:text-navy-950"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </header>

        {/* Isi scrollable */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 text-xs">
          {error && (
            <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-red-800">
              {error}
            </div>
          )}

          {/* 1. Angka perjalanan postingan */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-navy-900">Perjalanan Postingan Ini</h4>
              {loading && (
                <span className="inline-flex items-center gap-1 text-[11px] text-navy-600">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  Memuat angka resmi…
                </span>
              )}
            </div>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {metricBoxes.map((m) => (
                <div key={m.label} className="rounded-xl border border-cream-200 bg-cream-50 px-3 py-2">
                  <dt className="text-[10px] font-semibold uppercase tracking-wide text-navy-500">{m.label}</dt>
                  <dd
                    className={cn(
                      "mt-0.5 text-sm font-bold tabular-nums",
                      m.value === "Belum ada data" ? "text-xs font-medium text-navy-500" : "text-navy-900",
                    )}
                  >
                    {m.value}
                  </dd>
                </div>
              ))}
            </dl>
            {activityEntries.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px] text-navy-700">
                <span className="font-semibold text-navy-800">Rincian aksi profil:</span>
                {activityEntries.map((act) => (
                  <span
                    key={act.label}
                    className="rounded-full border border-cream-300 bg-white px-2.5 py-0.5 font-medium text-navy-800"
                  >
                    {`${act.label}: ${fmtInt(act.count)}`}
                  </span>
                ))}
              </div>
            )}
            {isIgReel && !detail?.insightsProblem && (
              <p className="text-[11px] leading-relaxed text-navy-600">
                Untuk format Reels, Instagram hanya membuka kunjungan profil, klik tautan bio, dan ikuti baru pada ringkasan akun (Bagian 1), bukan per video.
              </p>
            )}
            {detail?.insightsProblem && (
              <p className="text-[11px] leading-relaxed text-navy-600">{detail.insightsProblem}</p>
            )}
          </section>

          {/* 2. Ringkasan kenapa postingan ini ramai komentar */}
          <section className="space-y-2.5 rounded-2xl border border-cream-300 bg-cream-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="flex items-center gap-1.5 text-sm font-semibold text-navy-900">
                <MessageSquare className="h-4 w-4 text-navy-700" aria-hidden />
                Kenapa Postingan Ini Ramai Komentar
              </h4>
              {analysis && analysis.unrepliedQuestionCount > 0 && (
                <StatusPill tone="amber">
                  <span className="text-xs">{fmtInt(analysis.unrepliedQuestionCount)} pertanyaan belum dibalas admin</span>
                </StatusPill>
              )}
            </div>

            {loading && !analysis ? (
              <p className="text-navy-600">Membaca komentar dan mengelompokkan alasan penonton berkomentar…</p>
            ) : analysis ? (
              <>
                <ul className="list-disc space-y-1 pl-4 leading-relaxed text-navy-800">
                  {analysis.whyManyComments.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>

                {analysis.drivers.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {analysis.drivers.map((d) => (
                      <span
                        key={d.key}
                        className="rounded-full border border-cream-300 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-navy-800"
                      >
                        {d.label}: {fmtInt(d.count)} ({d.pct}%)
                      </span>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <p className="text-navy-600">Ringkasan komentar belum tersedia.</p>
            )}
          </section>

          {/* 3. Daftar komentar asli orang */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-navy-900">
                Komentar Asli Orang {analysis ? `(${fmtInt(analysis.totalComments)})` : ""}
              </h4>
              {analysis && analysis.totalComments > 0 && (
                <div role="group" aria-label="Saring komentar" className="flex flex-wrap items-center gap-1">
                  {[
                    { key: "all" as const, label: `Semua (${analysis.totalComments})` },
                    { key: "unreplied" as const, label: `Belum dibalas (${analysis.unrepliedQuestionCount})` },
                    { key: "questions" as const, label: `Pertanyaan (${analysis.questionCount})` },
                  ].map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      aria-pressed={commentFilter === f.key}
                      onClick={() => setCommentFilter(f.key)}
                      className={cn(
                        "rounded-full border px-2.5 py-1 text-[11px] font-semibold",
                        commentFilter === f.key
                          ? "border-navy-900 bg-navy-900 text-white"
                          : "border-cream-300 bg-white text-navy-700 hover:border-navy-600",
                      )}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {detail?.commentsProblem && (
              <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
                {detail.commentsProblem}
              </p>
            )}

            {loading && !analysis ? (
              <div className="flex items-center gap-2 py-4 text-navy-600">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                Memuat komentar asli…
              </div>
            ) : filteredComments.length === 0 ? (
              <p className="rounded-xl border border-cream-200 bg-cream-50 p-4 text-center text-navy-600">
                {analysis && analysis.totalComments > 0
                  ? "Tidak ada komentar yang cocok dengan saringan ini."
                  : "Belum ada komentar asli yang terbaca untuk postingan ini."}
              </p>
            ) : (
              <ul className="space-y-2.5">
                {filteredComments.map((c) => (
                  <li
                    key={c.id}
                    className={cn(
                      "space-y-2 rounded-xl border p-3",
                      c.needsAdminReply ? "border-amber-300 bg-amber-50/50" : "border-cream-200 bg-white",
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-navy-900">
                          {c.username ? `@${c.username}` : "Pengomentar"}
                        </span>
                        <span className="rounded-md bg-cream-100 px-1.5 py-0.5 text-[10px] font-semibold text-navy-700">
                          {c.reasonLabel}
                        </span>
                        {c.timestamp && (
                          <span className="text-[11px] text-navy-500">{formatCommentTime(c.timestamp)} WIB</span>
                        )}
                      </div>

                      <div>
                        {c.isAdmin ? (
                          <span className="inline-flex items-center rounded-full bg-navy-900 px-2 py-0.5 text-[10px] font-bold text-white">
                            Komentar Admin
                          </span>
                        ) : c.needsAdminReply ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-950">
                            <AlertCircle className="h-3 w-3" aria-hidden />
                            Pertanyaan · Belum dibalas admin
                          </span>
                        ) : c.repliedByAdmin === true ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                            <CheckCircle2 className="h-3 w-3" aria-hidden />
                            Sudah dibalas admin
                          </span>
                        ) : c.isQuestion ? (
                          <span className="inline-flex items-center rounded-full bg-cream-200 px-2 py-0.5 text-[10px] font-semibold text-navy-700">
                            Pertanyaan · Cek balasan di aplikasi
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <p className="whitespace-pre-line break-words text-sm leading-relaxed text-navy-900">{c.text}</p>

                    {c.replies.length > 0 && (
                      <ul className="space-y-1.5 border-l-2 border-cream-300 pl-3">
                        {c.replies.map((rep) => (
                          <li key={rep.id} className="rounded-lg bg-cream-50 px-2.5 py-1.5">
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                              <span className="font-semibold text-navy-900">
                                {rep.username ? `@${rep.username}` : "Balasan"}
                              </span>
                              {rep.isAdmin && (
                                <span className="rounded bg-navy-900 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                  Admin
                                </span>
                              )}
                              {rep.timestamp && (
                                <span className="text-navy-500">{formatCommentTime(rep.timestamp)} WIB</span>
                              )}
                            </div>
                            <p className="mt-0.5 whitespace-pre-line break-words text-xs text-navy-800">{rep.text}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 4. Caption lengkap & Evaluasi Mutu Caption */}
          <section className="space-y-2 border-t border-cream-200 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-navy-900">Caption &amp; Skor Mutu</h4>
              <span className="text-xs font-bold tabular-nums text-navy-900">
                Skor {score}/100 (Hook {post.audit.hookScore} · Copy {post.audit.copyScore} · CTA {post.audit.ctaScore})
              </span>
            </div>
            <p className="whitespace-pre-line break-words rounded-xl border border-cream-200 bg-cream-50 p-3 text-xs leading-relaxed text-navy-800">
              {post.caption.trim() || "Postingan tanpa teks"}
            </p>
            {(post.audit.recommendedRevisionHeadline || post.audit.actionDirective) && (
              <p className="text-[11px] leading-relaxed text-navy-700">
                <strong>Saran:</strong> {post.audit.recommendedRevisionHeadline} {post.audit.actionDirective}
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
