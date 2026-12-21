"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowUpRight, CheckCircle2, Globe2, Loader2, MapPin, Sparkles, Users } from "lucide-react";
import { formatDateID, rangeText } from "@/lib/format-date";
import { buildMarketingQueryHref } from "@/lib/marketing/marketing-nav";
import {
  compareSocialVsVhpDemographics,
  type AlignmentDimensionStatus,
  type AlignmentOverallVerdict,
  type VhpResortDemographicsSummary,
} from "@/lib/marketing/resort-demographics";
import {
  parseStudioPeriodBounds,
  studioPeriodOverlapsRange,
  type AudienceDemographicView,
  type SocialInsightsApiResponse,
} from "@/lib/marketing/social-insights";
import { cn } from "@/lib/utils";
import type { VhpContentSeed } from "./sn-vhp-strategy-charts";

export type SocialComparisonCohort = "ig_followers" | "ig_reached" | "ig_engaged" | "tiktok_studio";

/** Kontrak minimal demografi Media Sosial (mendukung respons penuh `/api/marketing-sosmed/insights` maupun `scope=demographics`). */
export type SocialDemographicsSource = {
  instagram: Pick<
    SocialInsightsApiResponse["instagram"],
    "connectedAccounts" | "missingOutletAccounts" | "demographics" | "problem"
  >;
  tiktok: SocialInsightsApiResponse["tiktok"];
};

const SOCIAL_COHORT_OPTIONS: readonly { key: SocialComparisonCohort; label: string; shortLabel: string }[] = [
  { key: "ig_followers", label: "Instagram Pengikut", shortLabel: "IG · Pengikut" },
  { key: "ig_reached", label: "Instagram Yang Dijangkau", shortLabel: "IG · Dijangkau" },
  { key: "ig_engaged", label: "Instagram Yang Berinteraksi", shortLabel: "IG · Berinteraksi" },
  { key: "tiktok_studio", label: "TikTok Studio (@sanghyangsparesort)", shortLabel: "TikTok Studio" },
] as const;

const fmtInt = (n: number) => Math.round(n).toLocaleString("id-ID");
const fmtPct = (n: number | null) =>
  n === null ? "Belum ada data" : `${n.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`;

function verdictMeta(verdict: AlignmentOverallVerdict): { label: string; badgeClass: string; boxClass: string } {
  switch (verdict) {
    case "sesuai":
      return {
        label: "Sesuai dengan tamu menginap",
        badgeClass: "border-emerald-300 bg-emerald-100 text-emerald-900",
        boxClass: "border-emerald-200 bg-emerald-50/60",
      };
    case "sebagian_sesuai":
      return {
        label: "Sebagian sesuai (ada celah target)",
        badgeClass: "border-amber-300 bg-amber-100 text-amber-950",
        boxClass: "border-amber-200 bg-amber-50/60",
      };
    case "belum_sesuai":
      return {
        label: "Belum sesuai dengan konversi",
        badgeClass: "border-ember-200 bg-ember-100 text-ember-800",
        boxClass: "border-ember-200 bg-ember-50/60",
      };
    default:
      return {
        label: "Belum dapat dibandingkan",
        badgeClass: "border-cream-300 bg-cream-100 text-navy-700",
        boxClass: "border-cream-300 bg-cream-50/70",
      };
  }
}

function dimensionBadge(status: AlignmentDimensionStatus): { label: string; cls: string } {
  switch (status) {
    case "sesuai":
      return { label: "Sesuai", cls: "bg-emerald-100 text-emerald-900" };
    case "cukup_sesuai":
      return { label: "Cukup sesuai", cls: "bg-amber-100 text-amber-950" };
    case "berbeda":
      return { label: "Berbeda", cls: "bg-ember-100 text-ember-800" };
    default:
      return { label: "Belum ada pembanding", cls: "bg-cream-200 text-navy-600" };
  }
}

function formatTikTokPeriodID(periodLabel: string | null | undefined): string | null {
  if (!periodLabel) return null;
  const bounds = parseStudioPeriodBounds(periodLabel);
  if (bounds) return rangeText(bounds.start, bounds.end);
  return periodLabel;
}

function resolveSelectedSocialCohort(
  insights: SocialDemographicsSource | null,
  cohort: SocialComparisonCohort,
  startDate: string,
  endDate: string,
): { demo: AudienceDemographicView | null; label: string; note: string; problem: string | null } {
  if (!insights) {
    return {
      demo: null,
      label: SOCIAL_COHORT_OPTIONS.find((o) => o.key === cohort)?.label ?? "Media Sosial",
      note: "Data demografi Media Sosial belum dimuat.",
      problem: null,
    };
  }
  if (cohort === "tiktok_studio") {
    const exp =
      insights.tiktok.studioExports.find((e) => e.handle === "sanghyangsparesort") ??
      insights.tiktok.studioExports[0] ??
      null;
    const formattedPeriod = formatTikTokPeriodID(exp?.periodLabel);
    const overlaps = exp ? studioPeriodOverlapsRange(exp.periodLabel, startDate, endDate) : null;
    const mismatchNote =
      overlaps === false
        ? " · catatan: periode berkas TikTok Studio ini berbeda dari filter tanggal VHP aktif."
        : "";
    return {
      demo: exp?.demographics ?? null,
      label: exp ? `TikTok Studio (@${exp.handle})` : "TikTok Studio",
      note: exp
        ? `Sumber ekspor TikTok Studio @${exp.handle}${formattedPeriod ? ` (${formattedPeriod})` : ""}${mismatchNote}`
        : "Belum ada berkas ekspor TikTok Studio untuk Kamar & Resort di tab Media Sosial.",
      problem: exp?.demographics.problem ?? null,
    };
  }
  const mapKey = cohort === "ig_followers" ? "followers" : cohort === "ig_reached" ? "reached" : "engaged";
  const label = SOCIAL_COHORT_OPTIONS.find((o) => o.key === cohort)?.label ?? "Instagram";
  const handles = insights.instagram.connectedAccounts.map((h) => `@${h}`).join(", ");
  const demo = insights.instagram.demographics[mapKey] ?? null;
  return {
    demo,
    label,
    note: handles
      ? `${label} (${handles}) · jendela 30 hari berjalan dari Meta.`
      : "Akun Instagram Kamar & Resort belum tersambung ke Meta Business Portfolio.",
    problem: demo?.problem ?? insights.instagram.problem ?? null,
  };
}

function buildDemographicPromoSeed(
  vhp: VhpResortDemographicsSummary,
  socialLabel: string,
  topAge: string | null,
  underServedAge: { label: string; vhpPct: number; socialPct: number } | null,
  vhpOnlyCities: string[],
): VhpContentSeed {
  const targetAge = underServedAge?.label ?? topAge ?? "25-44";
  const topCities = (vhpOnlyCities.length > 0 ? vhpOnlyCities : vhp.cities.map((c) => c.label)).slice(0, 3);
  const cityText = topCities.length > 0 ? topCities.join(", ") : "Banten dan Jabodetabek";
  const insight = underServedAge
    ? `Tamu check-in aktual VHP kelompok usia ${underServedAge.label} tahun mencapai ${underServedAge.vhpPct.toLocaleString("id-ID")}%, sedangkan di ${socialLabel} baru ${underServedAge.socialPct.toLocaleString("id-ID")}%. Kota konversi kuat: ${cityText}.`
    : `Tamu check-in aktual VHP didominasi usia ${targetAge} tahun dengan kota asal utama ${cityText} (${fmtInt(vhp.totalGuests)} tamu unik).`;

  return {
    id: `resort-demo-${targetAge}-${vhp.startDate}-${vhp.endDate}`,
    focusKind: "demografi-tamu",
    badge: "Selaraskan demografi VHP",
    outletKey: "resort",
    outletLabel: "Kamar & Resort",
    itemName: `Usia ${targetAge} thn · ${cityText}`,
    promoTitle: `Paket Staycation Keluarga & Pasangan Usia ${targetAge} Tahun (${cityText})`,
    promoCategory: "Penyelarasan audiens demografi",
    insight,
    suggestedAngle: `Fokuskan sudut visual dan penargetan konten Kamar & Resort ke audiens usia ${targetAge} tahun dari ${cityText} dengan keunggulan Hot Spring Aquamedic dan pantai pribadi untuk kunjungan hari biasa maupun akhir pekan.`,
  };
}

export interface VhpResortDemographicsPanelContentProps {
  startDate: string;
  endDate: string;
  isCustomRange?: boolean;
  vhpDemographics: VhpResortDemographicsSummary | null | undefined;
  socialInsights: SocialDemographicsSource | null;
  socialLoading?: boolean;
  socialError?: string | null;
  selectedCohort: SocialComparisonCohort;
  onSelectCohort: (cohort: SocialComparisonCohort) => void;
  readOnly?: boolean;
  onPickVhpTopic?: (topic: VhpContentSeed) => void;
}

/**
 * Panel presentasi murni Demografi Tamu Menginap VHP vs Audiens Media Sosial (Kamar & Resort).
 * Dapat difilter berdasarkan rentang tanggal custom dari MarketingFilterBar, bebas PII, dan bebas rupiah.
 */
export function VhpResortDemographicsPanelContent({
  startDate,
  endDate,
  isCustomRange = false,
  vhpDemographics,
  socialInsights,
  socialLoading = false,
  socialError = null,
  selectedCohort,
  onSelectCohort,
  readOnly = false,
  onPickVhpTopic,
}: VhpResortDemographicsPanelContentProps) {
  const periodLabel = rangeText(startDate, endDate);
  const socialHref = buildMarketingQueryHref(
    { bagian: "media-sosial", lihat: "resort" },
    { isCustomRange, startDate, endDate },
  );

  const selectedSocial = resolveSelectedSocialCohort(socialInsights, selectedCohort, startDate, endDate);
  const comparison = compareSocialVsVhpDemographics(
    vhpDemographics ?? null,
    selectedSocial.demo,
    selectedSocial.label,
  );
  const vMeta = verdictMeta(comparison.overallVerdict);

  const vhpHasData = Boolean(vhpDemographics?.hasData);
  const availableRange = vhpDemographics?.availableDataRange ?? null;

  const maxAgePct = Math.max(
    1,
    ...comparison.age.rows.map((r) => Math.max(r.vhpPct ?? 0, r.socialPct ?? 0)),
  );
  const maxCityPct = Math.max(
    1,
    ...comparison.city.rows.map((r) => Math.max(r.vhpPct ?? 0, r.socialPct ?? 0)),
  );
  const maxProvPct = Math.max(1, ...(vhpDemographics?.provinces.map((p) => p.pct) ?? [1]));

  return (
    <section aria-labelledby="demografi-vhp-resort-heading" className="skeuo-card min-w-0 space-y-5 p-4 sm:p-5">
      {/* Header panel */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-cream-300 pb-3">
        <div className="min-w-0 space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-navy-500">
            Demografi Konversi VHP vs Audiens Media Sosial
          </p>
          <h3 id="demografi-vhp-resort-heading" className="text-lg font-semibold text-navy-900">
            Demografi Tamu Menginap (VHP) · Kamar &amp; Resort · {periodLabel}
          </h3>
          <p className="text-xs leading-relaxed text-navy-600">
            Profil tamu yang benar-benar check-in dan menginap di VHP (baca-saja, agregat anonim tanpa data pribadi/PII dan tanpa nominal rupiah), dibandingkan langsung dengan audiens tab Media Sosial Kamar &amp; Resort.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {vhpHasData && vhpDemographics && (
            <span className="rounded-full border border-cream-300 bg-cream-50 px-3 py-1 text-xs font-semibold tabular-nums text-navy-900">
              {fmtInt(vhpDemographics.totalGuests)} tamu unik · {fmtInt(vhpDemographics.totalRoomStays)} kamar
            </span>
          )}
          <Link
            href={socialHref}
            prefetch={false}
            className="inline-flex items-center gap-1 rounded-full border border-cream-300 bg-white px-3 py-1 text-xs font-semibold text-navy-800 hover:border-navy-700 hover:text-navy-900"
          >
            Buka Demografi Media Sosial
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </div>
      </div>

      {/* Catatan galat bila ada */}
      {vhpDemographics?.problem && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800">
          {vhpDemographics.problem}
        </p>
      )}

      {/* Keadaan kosong VHP untuk periode terpilih */}
      {!vhpHasData ? (
        <div className="space-y-2 rounded-2xl border border-cream-300 bg-white p-4 text-xs text-navy-700">
          <p className="text-sm font-semibold text-navy-900">Belum ada data demografi tamu VHP pada periode {periodLabel}</p>
          <p className="leading-relaxed text-navy-600">
            {availableRange
              ? `Data demografi tamu check-in VHP yang sudah tersinkron saat ini mencakup ${formatDateID(availableRange.from)} sampai ${formatDateID(availableRange.to)}. Ubah filter tanggal di kanan atas untuk melihat rentang tersebut atau tunggu jadwal sinkronisasi VHP Cloud berikutnya.`
              : "Data demografi tamu check-in akan muncul otomatis setelah siklus sinkronisasi baca-saja VHP Cloud (stream occupancy) selesai mengirim agregat profil tamu."}
          </p>
        </div>
      ) : (
        vhpDemographics && (
          <div className="space-y-5">
            {/* Bar pemilih kelompok audiens Media Sosial + Ringkasan Evaluasi Kesesuaian */}
            <div className={cn("space-y-3 rounded-2xl border p-4", vMeta.boxClass)}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-navy-600">
                      Evaluasi Kesesuaian Audiens
                    </span>
                    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold", vMeta.badgeClass)}>
                      {comparison.overallVerdict === "sesuai" && <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />}
                      {vMeta.label}
                      {comparison.overallScorePct !== null ? ` (${comparison.overallScorePct}%)` : ""}
                    </span>
                  </div>
                  <p className="text-[11px] text-navy-600">
                    Pembanding aktif: <strong className="text-navy-900">{selectedSocial.label}</strong>. {selectedSocial.note}
                  </p>
                </div>

                {!readOnly && onPickVhpTopic && (
                  <button
                    type="button"
                    onClick={() =>
                      onPickVhpTopic(
                        buildDemographicPromoSeed(
                          vhpDemographics,
                          selectedSocial.label,
                          comparison.age.vhpTopBucket,
                          comparison.age.biggestVhpUnderServed,
                          comparison.city.vhpOnlyTop5,
                        ),
                      )
                    }
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-navy-800 bg-white px-3 py-1.5 text-xs font-semibold text-navy-900 hover:bg-navy-900 hover:text-white"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden />
                    Buat konten target tamu ini
                  </button>
                )}
              </div>

              {/* Tombol pilih audiens pembanding Media Sosial */}
              <div role="tablist" aria-label="Pilih pembanding audiens Media Sosial" className="flex flex-wrap items-center gap-1.5">
                {SOCIAL_COHORT_OPTIONS.map((opt) => {
                  const active = selectedCohort === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => onSelectCohort(opt.key)}
                      className={cn(
                        "rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
                        active
                          ? "border-navy-900 bg-navy-900 text-white"
                          : "border-cream-300 bg-white text-navy-700 hover:border-navy-600 hover:text-navy-900",
                      )}
                    >
                      {opt.shortLabel}
                    </button>
                  );
                })}
                {socialLoading && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-navy-600">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    Memuat demografi Media Sosial...
                  </span>
                )}
              </div>

              {socialError && (
                <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                  Pembanding Media Sosial sementara tidak terbaca ({socialError}). Data aktual VHP tetap ditampilkan lengkap di bawah.
                </p>
              )}

              {!socialError && selectedSocial.problem && (
                <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                  Catatan sumber {selectedSocial.label}: {selectedSocial.problem}
                </p>
              )}

              {/* 3 Ringkasan Dimensi Kesesuaian */}
              <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="rounded-xl border border-cream-200 bg-white/90 px-3 py-2">
                  <dt className="flex items-center justify-between gap-2 text-[11px] font-semibold text-navy-600">
                    <span>Kecocokan Usia</span>
                    <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-bold", dimensionBadge(comparison.age.status).cls)}>
                      {dimensionBadge(comparison.age.status).label}
                    </span>
                  </dt>
                  <dd className="mt-1 text-xs text-navy-900">
                    {comparison.age.comparable ? (
                      <>
                        <strong className="tabular-nums">{fmtPct(comparison.age.overlapPct)}</strong> irisan · Puncak VHP{" "}
                        <strong>{comparison.age.vhpTopBucket} thn</strong> vs Sosmed{" "}
                        <strong>{comparison.age.socialTopBucket} thn</strong>
                      </>
                    ) : (
                      <span className="text-navy-600">
                        Puncak VHP: <strong>{comparison.age.vhpTopBucket ?? "Belum ada data"}</strong>
                      </span>
                    )}
                  </dd>
                </div>

                <div className="rounded-xl border border-cream-200 bg-white/90 px-3 py-2">
                  <dt className="flex items-center justify-between gap-2 text-[11px] font-semibold text-navy-600">
                    <span>Kecocokan Gender</span>
                    <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-bold", dimensionBadge(comparison.gender.status).cls)}>
                      {dimensionBadge(comparison.gender.status).label}
                    </span>
                  </dt>
                  <dd className="mt-1 text-xs text-navy-900">
                    {comparison.gender.comparable ? (
                      <>
                        <strong className="tabular-nums">{fmtPct(comparison.gender.overlapPct)}</strong> irisan · VHP Wanita{" "}
                        <strong className="tabular-nums">{fmtPct(comparison.gender.vhpFemalePct)}</strong> vs Sosmed{" "}
                        <strong className="tabular-nums">{fmtPct(comparison.gender.socialFemalePct)}</strong>
                      </>
                    ) : (
                      <span className="text-navy-600">
                        VHP: Pria {fmtPct(vhpDemographics.genders.malePct)} · Wanita {fmtPct(vhpDemographics.genders.femalePct)}
                      </span>
                    )}
                  </dd>
                </div>

                <div className="rounded-xl border border-cream-200 bg-white/90 px-3 py-2">
                  <dt className="flex items-center justify-between gap-2 text-[11px] font-semibold text-navy-600">
                    <span>Kecocokan Kota Top 5</span>
                    <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-bold", dimensionBadge(comparison.city.status).cls)}>
                      {dimensionBadge(comparison.city.status).label}
                    </span>
                  </dt>
                  <dd className="mt-1 text-xs text-navy-900">
                    {comparison.city.comparable ? (
                      <>
                        <strong className="tabular-nums">
                          {comparison.city.top5OverlapCount}/{Math.min(5, comparison.city.vhpTop5.length)}
                        </strong>{" "}
                        kota cocok
                        {comparison.city.matchedTop5.length > 0 ? ` (${comparison.city.matchedTop5.slice(0, 3).join(", ")})` : ""}
                      </>
                    ) : (
                      <span className="text-navy-600">
                        Teratas VHP: <strong>{vhpDemographics.cities.slice(0, 2).map((c) => c.label).join(", ") || "Belum ada data"}</strong>
                      </span>
                    )}
                  </dd>
                </div>
              </dl>

              {/* Temuan & Rekomendasi */}
              {(comparison.insights.length > 0 || comparison.recommendedActions.length > 0) && (
                <div className="grid grid-cols-1 gap-3 border-t border-cream-200/80 pt-3 lg:grid-cols-2">
                  {comparison.insights.length > 0 && (
                    <div className="space-y-1">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-navy-600">Temuan Perbandingan</p>
                      <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-navy-800">
                        {comparison.insights.map((line, idx) => (
                          <li key={idx}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {comparison.recommendedActions.length > 0 && (
                    <div className="space-y-1">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-navy-600">Langkah Penyelarasan Marketing</p>
                      <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-navy-800">
                        {comparison.recommendedActions.map((line, idx) => (
                          <li key={idx}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Grid 2 Kolom Grafik: Jenis Kelamin + Rentang Usia */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Kartu 1: Jenis Kelamin & Kelengkapan Data */}
              <div className="flex min-w-0 flex-col justify-between gap-4 rounded-2xl border border-cream-300 bg-white p-4">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-cream-200 pb-2.5">
                    <h4 className="flex items-center gap-1.5 text-sm font-semibold text-navy-900">
                      <Users className="h-4 w-4 text-navy-600" aria-hidden />
                      Jenis Kelamin: VHP vs Media Sosial
                    </h4>
                    <span className="text-[11px] tabular-nums text-navy-500">
                      {fmtInt(vhpDemographics.genders.knownCount)} profil terdata
                    </span>
                  </div>

                  {/* Bar VHP */}
                  <div className="space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-emerald-900">Tamu Menginap VHP</span>
                      <span className="tabular-nums text-navy-700">
                        Wanita <strong className="text-navy-900">{fmtPct(vhpDemographics.genders.femalePct)}</strong> ({fmtInt(vhpDemographics.genders.femaleCount)}) · Pria{" "}
                        <strong className="text-navy-900">{fmtPct(vhpDemographics.genders.malePct)}</strong> ({fmtInt(vhpDemographics.genders.maleCount)})
                      </span>
                    </div>
                    <div
                      role="img"
                      aria-label={`Jenis kelamin tamu VHP: Wanita ${fmtPct(vhpDemographics.genders.femalePct)}, Pria ${fmtPct(vhpDemographics.genders.malePct)}`}
                      className="flex h-3 w-full overflow-hidden rounded-full bg-cream-200"
                    >
                      <div
                        className="h-full bg-rose-500"
                        style={{ width: `${Math.min(100, vhpDemographics.genders.femalePct ?? 0)}%` }}
                      />
                      <div
                        className="h-full bg-emerald-800"
                        style={{ width: `${Math.min(100, vhpDemographics.genders.malePct ?? 0)}%` }}
                      />
                    </div>
                  </div>

                  {/* Bar Media Sosial */}
                  <div className="space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-navy-800">{selectedSocial.label}</span>
                      {comparison.gender.comparable ? (
                        <span className="tabular-nums text-navy-700">
                          Wanita <strong className="text-navy-900">{fmtPct(comparison.gender.socialFemalePct)}</strong> · Pria{" "}
                          <strong className="text-navy-900">{fmtPct(comparison.gender.socialMalePct)}</strong>
                        </span>
                      ) : (
                        <span className="text-navy-500">Belum ada data pembanding</span>
                      )}
                    </div>
                    {comparison.gender.comparable ? (
                      <div
                        role="img"
                        aria-label={`Jenis kelamin ${selectedSocial.label}: Wanita ${fmtPct(comparison.gender.socialFemalePct)}, Pria ${fmtPct(comparison.gender.socialMalePct)}`}
                        className="flex h-3 w-full overflow-hidden rounded-full bg-cream-200"
                      >
                        <div
                          className="h-full bg-rose-400"
                          style={{ width: `${Math.min(100, comparison.gender.socialFemalePct ?? 0)}%` }}
                        />
                        <div
                          className="h-full bg-navy-800"
                          style={{ width: `${Math.min(100, comparison.gender.socialMalePct ?? 0)}%` }}
                        />
                      </div>
                    ) : (
                      <div className="h-3 w-full rounded-full bg-cream-100" aria-hidden />
                    )}
                  </div>

                  {/* Legenda ringkas */}
                  <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-navy-600">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-rose-500" aria-hidden /> Wanita
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-emerald-800" aria-hidden /> Pria (VHP)
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-navy-800" aria-hidden /> Pria (Sosmed)
                    </span>
                  </div>
                  {comparison.gender.comparable && comparison.gender.socialOtherPct !== null && (
                    <p className="text-[11px] leading-relaxed text-navy-500">
                      Catatan gender sosmed: porsi &quot;Lainnya&quot; sebesar {fmtPct(comparison.gender.socialOtherPct)} dikecualikan agar perbandingan rasio Wanita/Pria sebanding 100% dengan VHP.
                    </p>
                  )}
                </div>

                {/* Kelengkapan kolom profil VHP */}
                <div className="space-y-2 border-t border-cream-200 pt-3 text-[11px] text-navy-600">
                  <p className="font-semibold text-navy-800">Kelengkapan Profil Check-In VHP (Periode Ini)</p>
                  <dl className="grid grid-cols-3 gap-2">
                    <div className="rounded-lg bg-cream-50 px-2.5 py-1.5">
                      <dt className="text-[10px] text-navy-500">Tanggal Lahir</dt>
                      <dd className="font-bold tabular-nums text-navy-900">{fmtPct(vhpDemographics.ageCoveragePct)}</dd>
                    </div>
                    <div className="rounded-lg bg-cream-50 px-2.5 py-1.5">
                      <dt className="text-[10px] text-navy-500">Kota Asal</dt>
                      <dd className="font-bold tabular-nums text-navy-900">{fmtPct(vhpDemographics.cityCoveragePct)}</dd>
                    </div>
                    <div className="rounded-lg bg-cream-50 px-2.5 py-1.5">
                      <dt className="text-[10px] text-navy-500">Provinsi</dt>
                      <dd className="font-bold tabular-nums text-navy-900">{fmtPct(vhpDemographics.provinceCoveragePct)}</dd>
                    </div>
                  </dl>
                  {vhpDemographics.genders.correctedFromTitleCount > 0 && (
                    <p className="leading-relaxed text-navy-500">
                      Catatan mutu data: {fmtInt(vhpDemographics.genders.correctedFromTitleCount)} profil tamu dengan sapaan Mrs./Ms. tetapi kolom gender VHP masih tertinggal bawaan M telah dikoreksi otomatis ke Wanita.
                    </p>
                  )}
                </div>
              </div>

              {/* Kartu 2: Rentang Usia VHP vs Media Sosial */}
              <div className="min-w-0 space-y-3 rounded-2xl border border-cream-300 bg-white p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-cream-200 pb-2.5">
                  <div>
                    <h4 className="text-sm font-semibold text-navy-900">Rentang Usia: Tamu VHP vs Media Sosial</h4>
                    <p className="text-[11px] text-navy-600">
                      Batang hijau = tamu menginap VHP ({fmtInt(vhpDemographics.ageKnownCount)} profil bertanggal lahir); batang biru tua = {selectedSocial.label}.
                    </p>
                  </div>
                </div>

                {vhpDemographics.ageKnownCount === 0 ? (
                  <p className="rounded-xl bg-cream-50 p-3 text-xs text-navy-600">
                    Belum ada data tanggal lahir tamu VHP pada periode ini.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {comparison.age.rows.map((row) => {
                      const vhpW = row.vhpPct !== null && row.vhpPct > 0 ? Math.max(4, (row.vhpPct / maxAgePct) * 100) : 0;
                      const socW = row.socialPct !== null && row.socialPct > 0 ? Math.max(4, (row.socialPct / maxAgePct) * 100) : 0;
                      const isVhpTop = comparison.age.vhpTopBucket === row.label;
                      return (
                        <li key={row.label} className="space-y-1 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 font-semibold text-navy-900">
                              <span>{row.label} thn</span>
                              {isVhpTop && (
                                <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-900">
                                  Terbanyak VHP
                                </span>
                              )}
                            </span>
                            <span className="tabular-nums text-[11px] text-navy-700">
                              VHP <strong className="text-emerald-900">{fmtPct(row.vhpPct)}</strong> ({fmtInt(row.vhpCount)})
                              {row.socialPct !== null ? (
                                <>
                                  {" · "}Sosmed <strong className="text-navy-900">{fmtPct(row.socialPct)}</strong>
                                </>
                              ) : null}
                            </span>
                          </div>
                          <div className="space-y-1">
                            <div
                              className="h-2 w-full overflow-hidden rounded-full bg-cream-200"
                              role="img"
                              aria-label={`Usia ${row.label} tahun VHP ${fmtPct(row.vhpPct)}`}
                            >
                              <div className="h-full rounded-full bg-emerald-700" style={{ width: `${vhpW}%` }} />
                            </div>
                            {row.socialPct !== null && (
                              <div
                                className="h-1.5 w-full overflow-hidden rounded-full bg-cream-100"
                                role="img"
                                aria-label={`Usia ${row.label} tahun ${selectedSocial.label} ${fmtPct(row.socialPct)}`}
                              >
                                <div className="h-full rounded-full bg-navy-800" style={{ width: `${socW}%` }} />
                              </div>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>

            {/* Grid 2 Kolom Bawah: Kota Asal (VHP vs Sosmed) + Provinsi & Kewarganegaraan VHP */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Kartu 3: Perbandingan Kota Asal */}
              <div className="min-w-0 space-y-3 rounded-2xl border border-cream-300 bg-white p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-cream-200 pb-2.5">
                  <div>
                    <h4 className="flex items-center gap-1.5 text-sm font-semibold text-navy-900">
                      <MapPin className="h-4 w-4 text-navy-600" aria-hidden />
                      Kota Asal: Tamu VHP vs Audiens Media Sosial
                    </h4>
                    <p className="text-[11px] text-navy-600">
                      Varian ejaan kota VHP (mis. Tanggerang, Jakarta Barat/Timur/JKT) disatukan agar sebanding langsung dengan kota Media Sosial.
                    </p>
                  </div>
                </div>

                {comparison.city.countryLevelOnly && comparison.city.countryTerritories.length > 0 && (
                  <p role="status" className="rounded-xl border border-cream-300 bg-cream-50 px-3 py-2 text-[11px] leading-relaxed text-navy-700">
                    {selectedSocial.label} melaporkan sebaran tingkat negara ({comparison.city.countryTerritories.join(", ")}) tanpa rincian kota, sehingga daftar di bawah menampilkan kota aktual VHP saja. Bandingkan dengan kartu Kewarganegaraan Tamu di samping.
                  </p>
                )}

                {comparison.city.rows.length === 0 ? (
                  <p className="rounded-xl bg-cream-50 p-3 text-xs text-navy-600">Belum ada data kota pada periode ini.</p>
                ) : (
                  <ul className="space-y-2.5">
                    {comparison.city.rows.map((row) => {
                      const vhpW = row.vhpPct !== null && row.vhpPct > 0 ? Math.max(4, (row.vhpPct / maxCityPct) * 100) : 0;
                      const socW = row.socialPct !== null && row.socialPct > 0 ? Math.max(4, (row.socialPct / maxCityPct) * 100) : 0;
                      const missingVhpLabel = vhpDemographics.cities.length >= 10 ? "Di luar Top 10" : "Tidak tercatat";
                      return (
                        <li key={row.label} className="space-y-1 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1.5 font-medium text-navy-900">
                              <span className="truncate">{row.label}</span>
                              {row.inBothTop5 && (
                                <span className="shrink-0 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-900">
                                  Cocok Top 5
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 tabular-nums text-[11px] text-navy-700">
                              VHP <strong className="text-emerald-900">{row.vhpPct !== null ? fmtPct(row.vhpPct) : missingVhpLabel}</strong>
                              {row.vhpCount > 0 ? ` (${fmtInt(row.vhpCount)})` : ""}
                              {comparison.city.comparable ? (
                                <>
                                  {" · "}Sosmed{" "}
                                  <strong className="text-navy-900">
                                    {row.socialPct !== null ? fmtPct(row.socialPct) : "Di luar Top"}
                                  </strong>
                                </>
                              ) : null}
                            </span>
                          </div>
                          <div className="space-y-1">
                            <div className="h-2 w-full overflow-hidden rounded-full bg-cream-200">
                              <div className="h-full rounded-full bg-emerald-700" style={{ width: `${vhpW}%` }} />
                            </div>
                            {comparison.city.comparable && (
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-cream-100">
                                <div className="h-full rounded-full bg-navy-800" style={{ width: `${socW}%` }} />
                              </div>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* Kartu 4: Provinsi & Kewarganegaraan Tamu VHP */}
              <div className="flex min-w-0 flex-col justify-between gap-4 rounded-2xl border border-cream-300 bg-white p-4">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-cream-200 pb-2.5">
                    <h4 className="flex items-center gap-1.5 text-sm font-semibold text-navy-900">
                      <Globe2 className="h-4 w-4 text-navy-600" aria-hidden />
                      Provinsi &amp; Kewarganegaraan Tamu (VHP)
                    </h4>
                    {vhpDemographics.domesticPct !== null && (
                      <span className="rounded-full bg-cream-100 px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-navy-800">
                        Domestik {fmtPct(vhpDemographics.domesticPct)} · Mancanegara {fmtPct(vhpDemographics.internationalPct)}
                      </span>
                    )}
                  </div>

                  {vhpDemographics.provinces.length === 0 ? (
                    <p className="rounded-xl bg-cream-50 p-3 text-xs text-navy-600">Belum ada data provinsi pada periode ini.</p>
                  ) : (
                    <ul className="space-y-2">
                      {vhpDemographics.provinces.slice(0, 6).map((prov) => {
                        const widthPct = Math.max(5, (prov.pct / maxProvPct) * 100);
                        return (
                          <li key={prov.label} className="space-y-1 text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-medium text-navy-900">{prov.label}</span>
                              <span className="shrink-0 tabular-nums text-[11px] text-navy-700">
                                <strong className="text-navy-900">{fmtPct(prov.pct)}</strong> ({fmtInt(prov.count)})
                              </span>
                            </div>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-cream-200">
                              <div className="h-full rounded-full bg-navy-700" style={{ width: `${widthPct}%` }} />
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {/* Kewarganegaraan & Jejak periode sinkron */}
                <div className="space-y-2 border-t border-cream-200 pt-3 text-[11px]">
                  <p className="font-semibold text-navy-800">Kewarganegaraan Tamu Check-In</p>
                  {vhpDemographics.nationalities.length === 0 ? (
                    <p className="text-navy-500">Belum ada data</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {vhpDemographics.nationalities.slice(0, 6).map((nat) => (
                        <span
                          key={nat.label}
                          className="rounded-full border border-cream-300 bg-cream-50 px-2.5 py-0.5 font-medium tabular-nums text-navy-800"
                        >
                          {nat.label} {fmtPct(nat.pct)} ({fmtInt(nat.count)})
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="pt-1 text-navy-500">
                    Cakupan periode terbaca:{" "}
                    {vhpDemographics.coveredDateFrom && vhpDemographics.coveredDateTo
                      ? `${formatDateID(vhpDemographics.coveredDateFrom)} - ${formatDateID(vhpDemographics.coveredDateTo)} (${vhpDemographics.daysWithData} hari aktif)`
                      : "Belum ada data"}
                    {vhpDemographics.syncedBusinessDate
                      ? ` · Tanggal bisnis VHP ${formatDateID(vhpDemographics.syncedBusinessDate)}`
                      : ""}
                  </p>
                </div>
              </div>
            </div>
          </div>
        )
      )}
    </section>
  );
}

export interface VhpResortDemographicsPanelProps {
  startDate: string;
  endDate: string;
  isCustomRange?: boolean;
  vhpDemographics: VhpResortDemographicsSummary | null | undefined;
  readOnly?: boolean;
  onPickVhpTopic?: (topic: VhpContentSeed) => void;
}

/**
 * Pembungkus interaktif untuk Strategy > Kamar & Resort:
 * menerima agregat demografi tamu VHP (sesuai filter tanggal custom) dari server,
 * dan memuat demografi audiens Media Sosial (`outlet=resort`) untuk perbandingan langsung.
 */
export function VhpResortDemographicsPanel({
  startDate,
  endDate,
  isCustomRange = false,
  vhpDemographics,
  readOnly = false,
  onPickVhpTopic,
}: VhpResortDemographicsPanelProps) {
  const [selectedCohort, setSelectedCohort] = useState<SocialComparisonCohort>("ig_followers");
  const [socialInsights, setSocialInsights] = useState<SocialDemographicsSource | null>(null);
  const [socialLoading, setSocialLoading] = useState(true);
  const [socialError, setSocialError] = useState<string | null>(null);

  // Demografi IG (jendela 30 hari berjalan Meta) & ekspor TikTok Studio tidak bergantung pada filter tanggal VHP;
  // muat 1x lewat scope=demographics agar ganti rentang tanggal custom instan tanpa panggilan GA4/komentar berulang.
  useEffect(() => {
    let live = true;
    fetch("/api/marketing-sosmed/insights?outlet=resort&scope=demographics", { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as (SocialDemographicsSource & { error?: string }) | null;
        if (!res.ok || !json || !json.instagram) {
          throw new Error(json?.error || `HTTP ${res.status}`);
        }
        return json;
      })
      .then((json) => {
        if (!live) return;
        setSocialInsights(json);
        setSocialError(null);
      })
      .catch((err: unknown) => {
        if (!live) return;
        setSocialError(err instanceof Error ? err.message : "gagal memuat data");
      })
      .finally(() => {
        if (live) setSocialLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);

  return (
    <VhpResortDemographicsPanelContent
      startDate={startDate}
      endDate={endDate}
      isCustomRange={isCustomRange}
      vhpDemographics={vhpDemographics}
      socialInsights={socialInsights}
      socialLoading={socialLoading}
      socialError={socialError}
      selectedCohort={selectedCohort}
      onSelectCohort={setSelectedCohort}
      readOnly={readOnly}
      onPickVhpTopic={onPickVhpTopic}
    />
  );
}
