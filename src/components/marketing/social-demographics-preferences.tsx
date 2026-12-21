"use client";

import { useState } from "react";
import { CheckCircle2, Clock, Flame, MessageSquare, Sparkles, Trash2, Upload, Users } from "lucide-react";
import type { InstagramDemographicAudience } from "@/lib/marketing/meta-instagram";
import type { OutletChoice } from "@/lib/marketing/market-intelligence-types";
import type {
  AccountPreferencesSummary,
  AudienceDemographicView,
  SocialInsightsApiResponse,
  SocialPlatformFilter,
  TikTokStudioExportData,
} from "@/lib/marketing/social-insights";
import { cn } from "@/lib/utils";

const AUDIENCE_TABS: readonly { key: InstagramDemographicAudience; label: string }[] = [
  { key: "followers", label: "Pengikut" },
  { key: "reached", label: "Yang Dijangkau" },
  { key: "engaged", label: "Yang Berinteraksi" },
] as const;

const TIKTOK_HANDLE_OPTIONS: readonly { handle: string; label: string; outlet: OutletChoice }[] = [
  { handle: "sanghyangsparesort", label: "@sanghyangsparesort (Kamar & Resort)", outlet: "resort" },
  { handle: "sunsetgrill.sanghyang", label: "@sunsetgrill.sanghyang (Sunset Grill)", outlet: "sunset-grill" },
  { handle: "dragonbeachclub", label: "@dragonbeachclub (Dragon Beach Club)", outlet: "dragon-beach-club" },
] as const;

const fmtInt = (n: number) => Math.round(n).toLocaleString("id-ID");

function DemographicBreakdownBody({
  demo,
  emptyMessage,
}: {
  demo: AudienceDemographicView | null;
  emptyMessage: string;
}) {
  if (!demo || !demo.hasData) {
    return (
      <div className="rounded-xl border border-cream-200 bg-cream-50 p-3.5 text-xs text-navy-600">
        <p className="font-semibold text-navy-800">Belum ada data</p>
        <p className="mt-0.5 leading-relaxed">{demo?.problem ?? emptyMessage}</p>
      </div>
    );
  }

  const maxCityPct = Math.max(1, ...demo.cities.map((c) => c.pct));
  const maxAgePct = Math.max(1, ...demo.ages.map((a) => a.pct));
  const femalePct = demo.genders.femalePct ?? 0;
  const malePct = demo.genders.malePct ?? 0;
  const otherPct = demo.genders.otherPct ?? 0;

  return (
    <div className="space-y-4 text-xs">
      {demo.problem && (
        <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
          Sebagian data demografi belum lengkap: {demo.problem}
        </p>
      )}
      {/* Jenis Kelamin */}
      {demo.genders.femalePct !== null && demo.genders.malePct !== null && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-navy-700">
            <span>Jenis Kelamin</span>
            <span className="tabular-nums text-navy-600">
              Wanita {femalePct.toLocaleString("id-ID")}% · Pria {malePct.toLocaleString("id-ID")}%
              {otherPct > 0 ? ` · Lainnya ${otherPct.toLocaleString("id-ID")}%` : ""}
            </span>
          </div>
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-cream-200" role="img" aria-label={`Wanita ${femalePct}%, Pria ${malePct}%`}>
            <div className="h-full bg-rose-500" style={{ width: `${Math.min(100, femalePct)}%` }} />
            <div className="h-full bg-navy-800" style={{ width: `${Math.min(100, malePct)}%` }} />
            {otherPct > 0 && <div className="h-full bg-cream-400" style={{ width: `${Math.min(100, otherPct)}%` }} />}
          </div>
        </div>
      )}

      {/* Rentang Usia & Kota Teratas berdampingan pada layar sedang */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-navy-500">Kota Teratas</p>
          {demo.cities.length === 0 ? (
            <p className="text-navy-500">Belum ada data kota</p>
          ) : (
            <ul className="space-y-1.5">
              {demo.cities.slice(0, 5).map((c) => (
                <li key={c.label} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate font-medium text-navy-900" title={c.label}>
                      {c.label}
                    </span>
                    <span className="shrink-0 tabular-nums text-navy-700">
                      {c.pct.toLocaleString("id-ID")}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-cream-200">
                    <div
                      className="h-full rounded-full bg-navy-800"
                      style={{ width: `${Math.max(4, Math.round((c.pct / maxCityPct) * 100))}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-navy-500">Rentang Usia</p>
          {demo.ages.length === 0 ? (
            <p className="text-navy-500">Belum ada data usia</p>
          ) : (
            <ul className="space-y-1.5">
              {demo.ages.map((a) => (
                <li key={a.label} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-navy-900">{a.label} thn</span>
                    <span className="shrink-0 tabular-nums text-navy-700">{a.pct.toLocaleString("id-ID")}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-cream-200">
                    <div
                      className="h-full rounded-full bg-emerald-700"
                      style={{ width: `${Math.max(4, Math.round((a.pct / maxAgePct) * 100))}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export interface SocialDemographicsPreferencesProps {
  insights: SocialInsightsApiResponse | null;
  fallbackPreferences: AccountPreferencesSummary;
  platformFilter: SocialPlatformFilter;
  activeOutlet: OutletChoice;
  readOnly?: boolean;
  onStudioUpdated?: () => void;
}

/** Bagian 2 - Penonton & Yang Mereka Suka (2 kotak berdampingan: Kiri Demografi Penonton, Kanan Yang Disukai di Akun Ini). */
export function SocialDemographicsPreferences({
  insights,
  fallbackPreferences,
  platformFilter,
  activeOutlet,
  readOnly = false,
  onStudioUpdated,
}: SocialDemographicsPreferencesProps) {
  const defaultHandleForOutlet =
    TIKTOK_HANDLE_OPTIONS.find((h) => h.outlet === activeOutlet)?.handle ?? "sanghyangsparesort";
  const [audienceTab, setAudienceTab] = useState<InstagramDemographicAudience>("followers");
  const [showUpload, setShowUpload] = useState(false);
  const [prevOutlet, setPrevOutlet] = useState<OutletChoice>(activeOutlet);
  const [uploadHandle, setUploadHandle] = useState<string>(defaultHandleForOutlet);
  const [selectedStudioHandle, setSelectedStudioHandle] = useState<string>("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [uploadFeedback, setUploadFeedback] = useState<{ ok?: string; error?: string } | null>(null);

  if (prevOutlet !== activeOutlet) {
    setPrevOutlet(activeOutlet);
    setUploadHandle(defaultHandleForOutlet);
    setSelectedStudioHandle("");
  }

  const igDemo = insights?.instagram.demographics[audienceTab] ?? null;
  const studioExports: TikTokStudioExportData[] = insights?.tiktok.studioExports ?? [];
  const primaryStudio =
    studioExports.find((e) => e.handle === selectedStudioHandle) ?? studioExports[0] ?? null;
  const preferences =
    insights?.preferencesByPlatform?.[platformFilter] ??
    (platformFilter === "all" && insights?.preferences ? insights.preferences : fallbackPreferences);

  const missingIg = insights?.instagram.missingOutletAccounts ?? [];
  const connectedIg = insights?.instagram.connectedAccounts ?? [];
  const showTikTokDemo = platformFilter === "tiktok";

  async function handleStudioUpload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readOnly || uploading || !selectedFile) return;
    setUploading(true);
    setUploadFeedback(null);
    try {
      const fd = new FormData();
      fd.set("handle", uploadHandle);
      fd.set("file", selectedFile);
      const res = await fetch("/api/marketing-sosmed/tiktok-studio", {
        method: "POST",
        body: fd,
      });
      const json = (await res.json().catch(() => null)) as { success?: boolean; message?: string; error?: string } | null;
      if (!res.ok || !json?.success) {
        setUploadFeedback({ error: json?.error ?? `Gagal mengunggah file (status ${res.status}).` });
      } else {
        setUploadFeedback({ ok: json.message ?? "Data TikTok Studio berhasil disimpan." });
        setSelectedFile(null);
        setFileInputKey((k) => k + 1);
        onStudioUpdated?.();
      }
    } catch (err) {
      setUploadFeedback({ error: err instanceof Error ? err.message : "Gagal menghubungi server." });
    } finally {
      setUploading(false);
    }
  }

  async function handleDeleteStudio(handle: string) {
    if (readOnly || uploading) return;
    setUploading(true);
    setUploadFeedback(null);
    try {
      const res = await fetch(`/api/marketing-sosmed/tiktok-studio?handle=${encodeURIComponent(handle)}`, {
        method: "DELETE",
      });
      const json = (await res.json().catch(() => null)) as { success?: boolean; message?: string; error?: string } | null;
      if (!res.ok || !json?.success) {
        setUploadFeedback({ error: json?.error ?? "Gagal menghapus data TikTok Studio." });
      } else {
        setUploadFeedback({ ok: json.message ?? "Data TikTok Studio dihapus." });
        onStudioUpdated?.();
      }
    } catch (err) {
      setUploadFeedback({ error: err instanceof Error ? err.message : "Gagal menghubungi server." });
    } finally {
      setUploading(false);
    }
  }

  return (
    <section aria-label="Penonton dan Yang Mereka Suka" className="min-w-0 space-y-3 border-b border-cream-200 pb-5">
      <div>
        <h3 className="text-base font-semibold text-navy-900">2. Penonton &amp; Yang Mereka Suka</h3>
        <p className="text-xs text-navy-600">
          Profil kota, usia, dan jenis kelamin penonton di sebelah kiri, berdampingan dengan pola konten yang paling disukai di akun ini.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* KOTAK KIRI: DEMOGRAFI PENONTON */}
        <div className="flex min-w-0 flex-col gap-3 rounded-2xl border border-cream-300 bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h4 className="flex items-center gap-1.5 text-sm font-semibold text-navy-900">
                <Users className="h-4 w-4 text-navy-600" aria-hidden />
                Demografi Penonton
              </h4>
              <p className="mt-0.5 text-[11px] text-navy-600">
                {showTikTokDemo
                  ? primaryStudio
                    ? `TikTok Studio @${primaryStudio.handle}${primaryStudio.periodLabel ? ` · ${primaryStudio.periodLabel}` : ""}`
                    : "TikTok belum menyediakan demografi otomatis; unggah berkas ekspor TikTok Studio untuk melengkapinya."
                  : connectedIg.length > 0
                    ? `Instagram resmi (${connectedIg.map((h) => `@${h}`).join(", ")}) · 30 hari terakhir`
                    : "Menunggu sambungan Instagram resmi ke Meta Business Portfolio"}
              </p>
            </div>
          </div>

          {!showTikTokDemo && (
            <div role="tablist" aria-label="Pilih kelompok audiens Instagram" className="flex flex-wrap items-center gap-1.5">
              {AUDIENCE_TABS.map((tab) => {
                const active = audienceTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setAudienceTab(tab.key)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                      active
                        ? "border-navy-900 bg-navy-900 text-white"
                        : "border-cream-300 bg-cream-50 text-navy-700 hover:border-navy-600 hover:text-navy-900",
                    )}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          )}

          {showTikTokDemo && studioExports.length > 1 && (
            <div role="tablist" aria-label="Pilih akun TikTok tersimpan" className="flex flex-wrap items-center gap-1.5">
              {studioExports.map((exp) => {
                const active = primaryStudio?.handle === exp.handle;
                return (
                  <button
                    key={exp.handle}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setSelectedStudioHandle(exp.handle)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                      active
                        ? "border-navy-900 bg-navy-900 text-white"
                        : "border-cream-300 bg-cream-50 text-navy-700 hover:border-navy-600 hover:text-navy-900",
                    )}
                  >
                    @{exp.handle}
                  </button>
                );
              })}
            </div>
          )}

          {showTikTokDemo ? (
            <DemographicBreakdownBody
              demo={primaryStudio?.demographics ?? null}
              emptyMessage="Belum ada file ekspor TikTok Studio yang diunggah untuk outlet ini."
            />
          ) : (
            <DemographicBreakdownBody
              demo={igDemo}
              emptyMessage={
                missingIg.length > 0 && connectedIg.length === 0
                  ? `Akun Instagram ${missingIg.map((h) => `@${h}`).join(", ")} belum tersambung ke Meta Business Portfolio.`
                  : "Data demografi Instagram membutuhkan minimal 100 pengikut pada kelompok audiens terpilih."
              }
            />
          )}

          {/* Ringkasan & unggah opsional TikTok Studio */}
          <div className="mt-auto space-y-2 border-t border-cream-200 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-navy-700">
                Ekspor TikTok Studio (opsional)
                {studioExports.length > 0 ? ` · ${studioExports.length} akun tersimpan` : ""}
              </span>
              {!readOnly && (
                <button
                  type="button"
                  aria-expanded={showUpload}
                  onClick={() => setShowUpload((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-full border border-cream-300 bg-cream-50 px-2.5 py-1 text-[11px] font-semibold text-navy-800 hover:border-navy-600"
                >
                  <Upload className="h-3 w-3" aria-hidden />
                  {showUpload ? "Tutup unggahan" : "Unggah ekspor TikTok Studio"}
                </button>
              )}
            </div>

            {studioExports.length > 0 && (
              <ul className="space-y-1 text-[11px] text-navy-700">
                {studioExports.map((exp) => (
                  <li
                    key={exp.handle}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cream-200 bg-cream-50 px-2.5 py-1.5"
                  >
                    <span className="min-w-0 truncate">
                      <strong>@{exp.handle}</strong>
                      {exp.overview.profileViews !== null ? ` · Profil ${fmtInt(exp.overview.profileViews)}` : ""}
                      {exp.overview.avgWatchTimeSeconds !== null
                        ? ` · Tonton ${exp.overview.avgWatchTimeSeconds.toLocaleString("id-ID")} dtk`
                        : ""}
                      {exp.demographics.cities[0] ? ` · Kota teratas: ${exp.demographics.cities[0].label}` : ""}
                    </span>
                    {!readOnly && (
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => void handleDeleteStudio(exp.handle)}
                        aria-label={`Hapus data TikTok Studio @${exp.handle}`}
                        className="inline-flex shrink-0 items-center gap-1 text-red-700 hover:underline disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden />
                        Hapus
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {!readOnly && showUpload && (
              <form onSubmit={handleStudioUpload} className="space-y-2 rounded-xl border border-cream-300 bg-cream-50 p-3 text-xs">
                <p className="text-[11px] leading-relaxed text-navy-600">
                  Unduh file CSV atau Excel dari TikTok Studio (Overview, Content, atau Followers), lalu unggah di sini untuk melengkapi kunjungan profil, lama tonton, dan demografi TikTok. File Overview dan Followers bisa diunggah terpisah untuk akun yang sama dan akan digabung otomatis.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={uploadHandle}
                    onChange={(e) => setUploadHandle(e.target.value)}
                    aria-label="Pilih akun TikTok"
                    className="h-9 rounded-lg border border-cream-300 bg-white px-2.5 text-xs font-medium text-navy-900"
                  >
                    {TIKTOK_HANDLE_OPTIONS.map((opt) => (
                      <option key={opt.handle} value={opt.handle}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <label className="flex h-9 min-w-[160px] flex-1 cursor-pointer items-center justify-between rounded-lg border border-cream-300 bg-white px-2.5 text-xs text-navy-700">
                    <span className="truncate">{selectedFile ? selectedFile.name : "Pilih file .csv / .xlsx…"}</span>
                    <input
                      key={fileInputKey}
                      type="file"
                      accept=".csv,.xlsx"
                      className="sr-only"
                      onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={uploading || !selectedFile}
                    className="skeuo-pill-dark inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden />
                    {uploading ? "Menyimpan…" : "Simpan"}
                  </button>
                </div>
              </form>
            )}

            {uploadFeedback?.ok && (
              <p role="status" className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                {uploadFeedback.ok}
              </p>
            )}
            {uploadFeedback?.error && (
              <p role="alert" className="text-[11px] font-medium text-red-700">
                {uploadFeedback.error}
              </p>
            )}
          </div>
        </div>

        {/* KOTAK KANAN: YANG DISUKAI DI AKUN INI */}
        <div className="flex min-w-0 flex-col gap-3 rounded-2xl border border-cream-300 bg-white p-4">
          <div>
            <h4 className="flex items-center gap-1.5 text-sm font-semibold text-navy-900">
              <Sparkles className="h-4 w-4 text-amber-700" aria-hidden />
              Yang Disukai di Akun Ini
            </h4>
            <p className="mt-0.5 text-[11px] text-navy-600">
              {preferences.basedOnPostsCount > 0
                ? `Disimpulkan dari ${fmtInt(preferences.basedOnPostsCount)} postingan nyata (${preferences.scopeLabel}).`
                : "Belum cukup postingan untuk menyimpulkan pola kesukaan penonton."}
            </p>
          </div>

          {preferences.basedOnPostsCount === 0 ? (
            <div className="rounded-xl border border-cream-200 bg-cream-50 p-3.5 text-xs text-navy-600">
              Belum ada data postingan yang cukup pada outlet ini.
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              {/* 1. Jenis konten terbaik */}
              <div className="rounded-xl border border-cream-200 bg-cream-50 px-3 py-2.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-navy-500">Jenis Konten Terbaik</p>
                {preferences.bestFormat ? (
                  <>
                    <p className="mt-0.5 text-sm font-bold text-navy-900">{preferences.bestFormat.label}</p>
                    <p className="mt-0.5 text-[11px] text-navy-700">{preferences.bestFormat.detail}</p>
                    {preferences.formatRanking[1] && (
                      <p className="mt-1 text-[11px] text-navy-600">
                        Peringkat 2: <strong>{preferences.formatRanking[1].label}</strong> ({preferences.formatRanking[1].detail})
                      </p>
                    )}
                  </>
                ) : (
                  <p className="mt-0.5 text-navy-600">Belum ada data</p>
                )}
              </div>

              {/* 2. Topik paling ramai */}
              <div className="rounded-xl border border-cream-200 bg-cream-50 px-3 py-2.5">
                <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-navy-500">
                  <Flame className="h-3 w-3 text-amber-700" aria-hidden />
                  Topik Paling Ramai
                </p>
                {preferences.topTopics.length === 0 ? (
                  <p className="mt-0.5 text-navy-600">Belum ada data</p>
                ) : (
                  <ul className="mt-1.5 space-y-1">
                    {preferences.topTopics.map((topic, idx) => (
                      <li key={topic.label} className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="font-semibold text-navy-900">
                          {idx + 1}. {topic.label}
                        </span>
                        <span className="text-[11px] text-navy-600">{topic.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* 3. Jam tayang paling aktif */}
              <div className="rounded-xl border border-cream-200 bg-cream-50 px-3 py-2.5">
                <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-navy-500">
                  <Clock className="h-3 w-3 text-navy-600" aria-hidden />
                  Jam Tayang Paling Aktif
                </p>
                {preferences.bestTimeSlot ? (
                  <>
                    <p className="mt-0.5 text-sm font-bold text-navy-900">{preferences.bestTimeSlot.slotLabel}</p>
                    <p className="mt-0.5 text-[11px] text-navy-700">{preferences.bestTimeSlot.detail}</p>
                  </>
                ) : (
                  <p className="mt-0.5 text-[11px] text-navy-600">
                    Belum ada data jam tayang (butuh minimal 3 postingan berjam tayang dari Instagram resmi).
                  </p>
                )}
              </div>

              {/* 4. Pemicu komentar terbanyak */}
              <div className="rounded-xl border border-cream-200 bg-cream-50 px-3 py-2.5">
                <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-navy-500">
                  <MessageSquare className="h-3 w-3 text-navy-600" aria-hidden />
                  Alasan Utama Orang Berkomentar
                </p>
                {preferences.topCommentTriggers.length === 0 ? (
                  <p className="mt-0.5 text-[11px] text-navy-600">Belum ada data komentar yang terbaca untuk outlet ini.</p>
                ) : (
                  <ul className="mt-1.5 space-y-1">
                    {preferences.topCommentTriggers.map((tr) => (
                      <li key={tr.label} className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="font-semibold text-navy-900">{tr.label}</span>
                        <span className="text-[11px] text-navy-600">{tr.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
