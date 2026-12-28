"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, Copy, Lightbulb, Loader2, Sparkles, X } from "lucide-react";
import {
  OUTLET_TABS,
  formatMarketingClientError,
  isOutletKey,
  marketingApiErrorFromResponse,
  promoMatchesOutletKey,
  sanitizeStrategyText,
  type OutletChoice,
  type SnGeneratedDraft,
  type SnRadarPromo,
  type SnSummary,
} from "@/lib/marketing/market-intelligence-types";
import { REVENUE_OUTLET, type OutletPromoAuditData } from "@/lib/marketing/outlet-promo-audit";
import { subscribeUnifiedRefreshEnded } from "@/lib/sync/client-poll";
import type { VhpResortDemographicsSummary } from "@/lib/marketing/resort-demographics";
import { cn } from "@/lib/utils";
import { SnKnowledgeRecommendations } from "./sn-knowledge-recommendations";
import { SnOutletSelector } from "./sn-outlet-selector";
import {
  SnVhpStrategyCharts,
  extractVhpContentSeeds,
  type VhpContentSeed,
} from "./sn-vhp-strategy-charts";
import { SocialPromoAuditView } from "./social-promo-audit";
import { VhpResortDemographicsPanel } from "./vhp-resort-demographics-panel";

export type StrategySubTab = "semua" | "rekomendasi" | "radar";
export type ContentDraftFormat = "reels" | "tiktok";

export interface StrategyViewProps {
  startDate: string;
  endDate: string;
  isCustomRange: boolean;
  /** Dipertahankan opsional untuk kompatibilitas tautan lama; seluruh fokus tampil ringkas dalam 1 halaman. */
  activeSubTab?: StrategySubTab;
  initialOutlet?: string;
  outletPromo?: OutletPromoAuditData;
  /** Agregat demografi tamu menginap Kamar & Resort dari VHP (baca-saja, sesuai rentang tanggal filter). */
  resortDemographics?: VhpResortDemographicsSummary;
  /** True untuk akun baca-saja (gm/direksi): menyembunyikan panel Buat Draf Konten dan tombol Buat promo. */
  readOnly?: boolean;
  /** Slot bilah tab Marketing (SnUnderlineTabs) agar posisinya seragam di bawah pemilih outlet & judul. */
  tabsSlot?: ReactNode;
  /** Slot tombol aksi di pojok kanan atas header (mis. Perbarui Semua Data untuk akun non-read-only). */
  actionsSlot?: ReactNode;
}

const FORMAT_OPTIONS: readonly { key: ContentDraftFormat; label: string }[] = [
  { key: "reels", label: "Instagram Reels" },
  { key: "tiktok", label: "TikTok Video" },
] as const;

const EMPTY_OUTLET_PROMO: OutletPromoAuditData = { panels: [], dataUntil: null, problem: null };

function filterOutletPromoForSelection(
  outletPromo: OutletPromoAuditData | undefined,
  selectedOutlet: OutletChoice,
): OutletPromoAuditData {
  if (!outletPromo) return EMPTY_OUTLET_PROMO;
  if (selectedOutlet === "all" || !isOutletKey(selectedOutlet)) return outletPromo;
  const targetRev = REVENUE_OUTLET[selectedOutlet];
  const matched = outletPromo.panels.filter((p) => p.revenueOutlet === targetRev);
  return matched.length > 0 ? { ...outletPromo, panels: matched } : outletPromo;
}

type OutletAnalysisEntry = NonNullable<NonNullable<SnSummary["outletAnalyses"]>[string]>;

function sanitizeOutletAnalysisForStrategy(
  analysis: OutletAnalysisEntry | null | undefined,
): OutletAnalysisEntry | null | undefined {
  if (!analysis || !analysis.periodRecommendations) return analysis;
  return {
    ...analysis,
    periodRecommendations: analysis.periodRecommendations.map((rec) => {
      const cleanedSources: string[] = [];
      const seen = new Set<string>();
      for (const src of rec.evidenceSources) {
        if (/\bbps\b|\bmarket\s*cap\b|\bpangsa\s+pasar\b/i.test(src)) continue;
        const clean = sanitizeStrategyText(src);
        if (!clean || /\bbps\b/i.test(clean)) continue;
        const key = clean.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        cleanedSources.push(clean);
      }
      return {
        ...rec,
        evidenceSources: cleanedSources,
      };
    }),
  };
}

export interface StrategyViewContentProps {
  startDate: string;
  endDate: string;
  isCustomRange?: boolean;
  selectedOutlet: OutletChoice;
  outletLabel: string;
  summary: SnSummary | null;
  loading: boolean;
  error: string | null;
  outletPromo?: OutletPromoAuditData;
  resortDemographics?: VhpResortDemographicsSummary;
  onSelectOutlet: (key: OutletChoice) => void;
  selectedSeedId: string | null;
  promoTitle: string;
  promoCategory: string;
  promoAngle: string;
  competitorContextId: string;
  preferredFormat: ContentDraftFormat;
  generating: boolean;
  draftError: string | null;
  draftModal: { title: string; draft: SnGeneratedDraft } | null;
  draftTab: ContentDraftFormat;
  copiedId: string | null;
  onPickSeed: (seed: VhpContentSeed) => void;
  onClearSeed: () => void;
  onChangePromoTitle: (value: string) => void;
  onChangePromoAngle: (value: string) => void;
  onChangeCompetitorContextId: (value: string) => void;
  onChangePreferredFormat: (fmt: ContentDraftFormat) => void;
  onSubmitGenerate: () => void;
  onCloseModal: () => void;
  onChangeDraftTab: (fmt: ContentDraftFormat) => void;
  onCopyText: (text: string, id: string) => void;
  readOnly?: boolean;
  tabsSlot?: ReactNode;
  actionsSlot?: ReactNode;
}

/**
 * Tampilan presentasi murni tab Strategy (KISS & YAGNI):
 * 1) Chart & Insight VHP Kita (menu terlaris vs kurang laku/mati, tipe kamar & segmen, promo berhasil vs tidak naik,
 *    serta grafik Audit Promo Outlet kasir VHP).
 * 2) Rekomendasi Prioritas & Panel Buat Konten Promo Sanghyang berbasis sinyal VHP.
 */
export function StrategyViewContent({
  startDate,
  endDate,
  isCustomRange = false,
  selectedOutlet,
  outletLabel,
  summary,
  loading,
  error,
  outletPromo,
  resortDemographics,
  onSelectOutlet,
  selectedSeedId,
  promoTitle,
  promoCategory,
  promoAngle,
  competitorContextId,
  preferredFormat,
  generating,
  draftError,
  draftModal,
  draftTab,
  copiedId,
  onPickSeed,
  onClearSeed,
  onChangePromoTitle,
  onChangePromoAngle,
  onChangeCompetitorContextId,
  onChangePreferredFormat,
  onSubmitGenerate,
  onCloseModal,
  onChangeDraftTab,
  onCopyText,
  readOnly = false,
  tabsSlot,
  actionsSlot,
}: StrategyViewContentProps) {
  const seeds = extractVhpContentSeeds(summary?.internalSignals, selectedOutlet);
  const activeSeed = seeds.find((s) => s.id === selectedSeedId) ?? null;

  const competitorOptions: SnRadarPromo[] = (summary?.competitorSocialRadar ?? []).filter(
    (p) => !p.isOwn && p.status !== "expired" && promoMatchesOutletKey(p, selectedOutlet),
  );

  const hasPromoAuditSection = Boolean(outletPromo);
  const scopedOutletPromo = filterOutletPromoForSelection(outletPromo, selectedOutlet);

  return (
    <div className="space-y-6">
      {/* Header seragam dengan Insight Pasar & Media Sosial: outlet selector di atas, lalu judul dan SnUnderlineTabs */}
      <header className="min-w-0 space-y-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <nav aria-label="Jejak lokasi Strategy" className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-navy-500">
            <span>Marketing</span>
            <span aria-hidden>/</span>
            <span>Strategy</span>
            <span aria-hidden>/</span>
            <span className="font-semibold text-navy-900">{outletLabel}</span>
          </nav>
          {actionsSlot}
        </div>

        <SnOutletSelector
          variant="compact"
          selectedOutlet={selectedOutlet}
          outlets={summary?.outlets ?? []}
          summary={summary}
          onSelectOutlet={onSelectOutlet}
          ariaLabel="Pilih unit bisnis untuk Strategy"
        />

        <div className="border-t border-cream-200 pt-3">
          <h2 className="text-xl font-semibold tracking-tight text-navy-900 sm:text-2xl">Strategy Pemasaran</h2>
          <p className="mt-0.5 text-xs text-navy-600">
            {readOnly
              ? "Kinerja menu dan promo VHP serta rekomendasi prioritas pemasaran Sanghyang."
              : "Kinerja menu dan promo VHP, rekomendasi prioritas, serta generator konten promo Sanghyang."}
          </p>
        </div>

        {tabsSlot}
      </header>

      {error && (
        <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-medium text-red-800">
          {error}
        </div>
      )}

      {loading && !summary && (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-cream-300 bg-white py-10 text-sm text-navy-600">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Memuat data strategi dan sinyal VHP...
        </div>
      )}

      {/* FOKUS 1: CHART & INSIGHT VHP KITA + GRAFIK AUDIT PROMO OUTLET */}
      {summary && (
        <section aria-labelledby="fokus-vhp-heading" className="space-y-4">
          <div>
            <h3 id="fokus-vhp-heading" className="text-lg font-semibold text-navy-900">
              Chart &amp; Insight VHP ({outletLabel})
            </h3>
            <p className="mt-0.5 text-xs text-navy-600">
              Performa menu kasir POS, sebaran kamar, dan efektivitas promo Sanghyang dari data VHP.
            </p>
          </div>

          <SnVhpStrategyCharts
            selectedOutlet={selectedOutlet}
            outletLabel={outletLabel}
            internalSignals={summary.internalSignals}
            onPickVhpTopic={readOnly ? undefined : onPickSeed}
            onSelectOutlet={onSelectOutlet}
          />

          {selectedOutlet === "resort" && resortDemographics !== undefined && (
            <VhpResortDemographicsPanel
              startDate={startDate}
              endDate={endDate}
              isCustomRange={isCustomRange}
              vhpDemographics={resortDemographics}
              readOnly={readOnly}
              onPickVhpTopic={readOnly ? undefined : onPickSeed}
            />
          )}

          {hasPromoAuditSection && (
            <SocialPromoAuditView
              dataUntil={scopedOutletPromo.dataUntil}
              startDate={startDate}
              endDate={endDate}
              outletLabel={outletLabel}
              outletPromo={scopedOutletPromo}
            />
          )}
        </section>
      )}

      {!summary && !loading && selectedOutlet === "resort" && resortDemographics !== undefined && (
        <VhpResortDemographicsPanel
          startDate={startDate}
          endDate={endDate}
          isCustomRange={isCustomRange}
          vhpDemographics={resortDemographics}
          readOnly={readOnly}
          onPickVhpTopic={readOnly ? undefined : onPickSeed}
        />
      )}

      {/* FOKUS 2: REKOMENDASI PRIORITAS + PANEL BUAT KONTEN PROMO SANGHYANG */}
      {summary && readOnly && selectedOutlet === "all" && (
        <section
          aria-label="Catatan rekomendasi strategi"
          className="rounded-2xl border border-cream-300 bg-cream-50/70 px-4 py-3 text-sm text-navy-700"
        >
          Pilih salah satu outlet di atas untuk melihat rincian rekomendasi strategi.
        </section>
      )}
      {summary && (selectedOutlet !== "all" || !readOnly) && (
        <section
          aria-labelledby={readOnly ? undefined : "fokus-aksi-heading"}
          aria-label={readOnly ? `Rekomendasi ${outletLabel}` : undefined}
          className="space-y-5 border-t border-cream-200 pt-5"
        >
          {selectedOutlet !== "all" && (
            <SnKnowledgeRecommendations
              analysis={sanitizeOutletAnalysisForStrategy(summary.outletAnalyses?.[selectedOutlet])}
              outletLabel={outletLabel}
            />
          )}

          {/* Panel Buat Konten Promo Kita (berbasis sinyal VHP nyata + opsi celah kompetitor opsional) */}
          {!readOnly && (
          <div id="buat-konten-promo" className="space-y-4 rounded-2xl border border-cream-300 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-cream-200 pb-3">
              <div>
                <h3 id="fokus-aksi-heading" className="text-lg font-semibold text-navy-900">
                  Buat Konten Promo Sanghyang ({outletLabel})
                </h3>
                <p className="mt-0.5 text-xs text-navy-600">
                  Pilih cepat temuan VHP nyata di bawah atau tulis topik sendiri untuk menyusun draf Reels dan TikTok.
                </p>
              </div>
              {activeSeed && (
                <button
                  type="button"
                  onClick={onClearSeed}
                  className="rounded-full border border-cream-300 bg-cream-50 px-3 py-1 text-xs font-semibold text-navy-700 hover:border-navy-600"
                >
                  Reset pilihan VHP
                </button>
              )}
            </div>

            {/* Chip pilihan cepat dari data VHP asli */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-navy-800">Pilih cepat dari data VHP nyata</p>
              {seeds.length === 0 ? (
                <p className="rounded-xl bg-cream-50 px-3 py-2 text-xs text-navy-600">
                  Belum ada data VHP siap pilih untuk {outletLabel}. Isi judul dan arahan promo Sanghyang secara manual di bawah.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2" role="group" aria-label="Pilihan cepat data VHP">
                  {seeds.map((seed) => {
                    const selected = seed.id === selectedSeedId;
                    return (
                      <button
                        key={seed.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => onPickSeed(seed)}
                        className={cn(
                          "inline-flex flex-wrap items-center gap-1.5 rounded-full px-3 py-1.5 text-left text-xs font-semibold transition-colors",
                          selected
                            ? "skeuo-pill-dark"
                            : "border border-cream-300 bg-cream-50 text-navy-800 hover:border-navy-600 hover:bg-white",
                        )}
                      >
                        <span
                          className={cn(
                            "rounded-full px-1.5 py-0.5 text-[10px] font-bold",
                            selected ? "bg-lemon text-navy-900" : "bg-cream-200 text-navy-700",
                          )}
                        >
                          {seed.badge}
                        </span>
                        <span>{seed.itemName}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {activeSeed && (
                <p className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-xs text-emerald-950">
                  <strong className="font-semibold text-emerald-900">Dasar data VHP ({activeSeed.outletLabel}):</strong>{" "}
                  {activeSeed.insight}
                </p>
              )}
            </div>

            {draftError && (
              <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-800">
                {draftError}
              </p>
            )}

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="strategy-promo-title" className="block text-xs font-semibold text-navy-800">
                  Topik atau judul promo Sanghyang
                </label>
                <input
                  id="strategy-promo-title"
                  type="text"
                  value={promoTitle}
                  onChange={(e) => onChangePromoTitle(e.target.value)}
                  placeholder={`Contoh: Paket Sore ${outletLabel} + Voucher Hot Spring`}
                  className="w-full rounded-xl border border-cream-300 bg-white px-3 py-2 text-sm text-navy-900"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="strategy-competitor-context" className="block text-xs font-semibold text-navy-800">
                  Konteks celah kompetitor (opsional)
                </label>
                <select
                  id="strategy-competitor-context"
                  value={competitorContextId}
                  onChange={(e) => onChangeCompetitorContextId(e.target.value)}
                  className="w-full rounded-xl border border-cream-300 bg-white px-3 py-2 text-sm text-navy-900"
                >
                  <option value="">Tanpa acuan kompetitor (fokus promo Sanghyang)</option>
                  {competitorOptions.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.competitorName}: {item.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="strategy-promo-angle" className="block text-xs font-semibold text-navy-800">
                Arahan penawaran &amp; nilai tambah (kategori: {promoCategory})
              </label>
              <textarea
                id="strategy-promo-angle"
                rows={3}
                value={promoAngle}
                onChange={(e) => onChangePromoAngle(e.target.value)}
                placeholder="Tulis bundling menu, keunggulan fasilitas resmi (mis. Hot Spring Aquamedic, sunset dermaga), atau target kunjungan hari biasa."
                className="w-full rounded-xl border border-cream-300 bg-white px-3 py-2 text-sm text-navy-900"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-navy-700">Format utama:</span>
                <div className="skeuo-inset flex gap-1 p-1 text-xs" role="group" aria-label="Pilih format konten utama">
                  {FORMAT_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={preferredFormat === opt.key}
                      onClick={() => onChangePreferredFormat(opt.key)}
                      className={cn(
                        "rounded-full px-3 py-1 font-semibold",
                        preferredFormat === opt.key ? "skeuo-pill-dark" : "text-navy-600 hover:text-navy-900",
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                disabled={generating}
                onClick={onSubmitGenerate}
                className="skeuo-pill-dark inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-xs font-semibold disabled:opacity-50"
              >
                {generating ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <Sparkles className="h-4 w-4" aria-hidden />
                )}
                {generating ? "Menyusun draf..." : "Buat Draf Konten"}
              </button>
            </div>
          </div>
          )}
        </section>
      )}

      {/* Modal Draf Konten 2 Format (Reels, TikTok) */}
      {!readOnly && draftModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) onCloseModal();
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
        >
          <div className="skeuo-card max-h-[88vh] w-full max-w-2xl space-y-4 overflow-y-auto p-6">
            <div className="flex items-start justify-between gap-3 border-b border-cream-300 pb-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-navy-500">Draf Konten Promo Sanghyang</p>
                <h3 className="text-lg font-semibold text-navy-900">{draftModal.title}</h3>
              </div>
              <button
                type="button"
                onClick={onCloseModal}
                aria-label="Tutup dialog"
                className="rounded-full p-1 text-navy-600 hover:bg-cream-200"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>

            <div className="skeuo-inset flex gap-1 p-1 text-xs">
              {FORMAT_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => onChangeDraftTab(opt.key)}
                  className={cn(
                    "flex-1 rounded-full py-1.5 font-semibold",
                    draftTab === opt.key ? "skeuo-pill-dark" : "text-navy-600 hover:text-navy-900",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {draftTab === "reels" && draftModal.draft.reels && (
              <div className="space-y-3 rounded-xl border border-cream-300 bg-white p-4 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-bold text-navy-900">{draftModal.draft.reels.headline}</p>
                  <button
                    type="button"
                    onClick={() => onCopyText(draftModal.draft.reels!.caption, "modal-reels")}
                    className="skeuo-pill-light inline-flex items-center gap-1 rounded-full px-3 py-1 font-semibold"
                  >
                    {copiedId === "modal-reels" ? <Check className="h-3 w-3 text-emerald-700" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
                    {copiedId === "modal-reels" ? "Tersalin" : "Salin caption"}
                  </button>
                </div>
                <div className="rounded-xl bg-cream-50 p-3">
                  <p className="font-bold text-navy-900">Hook 3 detik:</p>
                  <p className="mt-0.5 text-navy-800">&ldquo;{draftModal.draft.reels.hook3Sec}&rdquo;</p>
                </div>
                <p className="whitespace-pre-line rounded-xl border border-cream-200 bg-cream-50 p-3 text-sm leading-relaxed text-navy-900">
                  {draftModal.draft.reels.caption}
                </p>
                <p className="text-navy-700">
                  <strong className="text-navy-900">CTA:</strong> {draftModal.draft.reels.callToAction}
                </p>
                <div className="rounded-xl bg-cream-50 p-3 text-navy-700">
                  <p className="flex items-center gap-1 font-bold text-navy-900">
                    <Lightbulb className="h-3.5 w-3.5 text-amber-700" aria-hidden /> Panduan Visual &amp; Audio
                  </p>
                  <p className="mt-0.5">
                    {draftModal.draft.reels.visualDirection} · Audio: {draftModal.draft.reels.audioRecommendation}
                  </p>
                </div>
              </div>
            )}

            {draftTab === "tiktok" && draftModal.draft.tiktok && (
              <div className="space-y-3 rounded-xl border border-cream-300 bg-white p-4 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-bold text-navy-900">{draftModal.draft.tiktok.headline}</p>
                  <button
                    type="button"
                    onClick={() => onCopyText(draftModal.draft.tiktok!.caption, "modal-tiktok")}
                    className="skeuo-pill-light inline-flex items-center gap-1 rounded-full px-3 py-1 font-semibold"
                  >
                    {copiedId === "modal-tiktok" ? <Check className="h-3 w-3 text-emerald-700" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
                    {copiedId === "modal-tiktok" ? "Tersalin" : "Salin caption"}
                  </button>
                </div>
                <div className="rounded-xl bg-cream-50 p-3">
                  <p className="font-bold text-navy-900">Hook POV:</p>
                  <p className="mt-0.5 text-navy-800">&ldquo;{draftModal.draft.tiktok.hookPOV}&rdquo;</p>
                </div>
                {draftModal.draft.tiktok.storyline && draftModal.draft.tiktok.storyline.length > 0 && (
                  <div className="rounded-xl bg-cream-50 p-3">
                    <p className="font-bold text-navy-900">Alur Cerita:</p>
                    <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-navy-700">
                      {draftModal.draft.tiktok.storyline.map((step, i) => (
                        <li key={i}>{step}</li>
                      ))}
                    </ol>
                  </div>
                )}
                <p className="whitespace-pre-line rounded-xl border border-cream-200 bg-cream-50 p-3 text-sm leading-relaxed text-navy-900">
                  {draftModal.draft.tiktok.caption}
                </p>
                <p className="text-navy-700">
                  <strong className="text-navy-900">CTA:</strong> {draftModal.draft.tiktok.callToAction} ·{" "}
                  <strong className="text-navy-900">Tren Audio:</strong> {draftModal.draft.tiktok.soundTrend}
                </p>
              </div>
            )}

            <div className="flex justify-end border-t border-cream-200 pt-3">
              <button
                type="button"
                onClick={onCloseModal}
                className="skeuo-pill-dark rounded-full px-5 py-2 text-xs font-semibold"
              >
                Selesai
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Tab Strategy Sanghyang Analytics (KISS & YAGNI):
 * Chart & insight operasional VHP, grafik Audit Promo Outlet kasir VHP, rekomendasi prioritas,
 * dan pembuat draf konten promo Sanghyang sendiri (tanpa nominal omset di API ringkasan & tanpa Market Cap/BPS).
 */
export function StrategyView({
  startDate,
  endDate,
  isCustomRange,
  initialOutlet,
  outletPromo,
  resortDemographics,
  readOnly = false,
  tabsSlot,
  actionsSlot,
}: StrategyViewProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlOutletRaw = searchParams.get("outlet") ?? initialOutlet;
  const urlOutlet: OutletChoice = OUTLET_TABS.some((t) => t.key === urlOutletRaw)
    ? (urlOutletRaw as OutletChoice)
    : "resort";

  const [outletOverride, setOutletOverride] = useState<{ base: OutletChoice; value: OutletChoice } | null>(null);
  const selectedOutlet: OutletChoice =
    outletOverride && outletOverride.base === urlOutlet ? outletOverride.value : urlOutlet;

  const [summary, setSummary] = useState<SnSummary | null>(null);
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [selectedSeed, setSelectedSeed] = useState<VhpContentSeed | null>(null);
  const [promoTitle, setPromoTitle] = useState("");
  const [promoCategory, setPromoCategory] = useState("Promo Sanghyang");
  const [promoAngle, setPromoAngle] = useState("");
  const [competitorContextId, setCompetitorContextId] = useState("");
  const [preferredFormat, setPreferredFormat] = useState<ContentDraftFormat>("reels");

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [draftModal, setDraftModal] = useState<{ title: string; draft: SnGeneratedDraft } | null>(null);
  const [draftHeadlines, setDraftHeadlines] = useState<Record<string, string[]>>({});
  const [draftTab, setDraftTab] = useState<ContentDraftFormat>("reels");
  const [draftError, setDraftError] = useState<string | null>(null);

  useEffect(() => {
    if (!draftModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDraftModal(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draftModal]);

  const queryKey = isCustomRange
    ? `period=30d&from=${encodeURIComponent(startDate)}&to=${encodeURIComponent(endDate)}`
    : "period=30d";
  const effectiveQueryKey = `${queryKey}|${reloadTick}`;
  const loading = loadedQuery !== effectiveQueryKey;

  useEffect(() => {
    return subscribeUnifiedRefreshEnded(() => {
      setReloadTick((t) => t + 1);
      router.refresh?.();
    });
  }, [router]);

  useEffect(() => {
    let live = true;
    fetch(`/api/market-intelligence/summary?${queryKey}&segment=all`, { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as (SnSummary & { error?: string }) | null;
        if (!res.ok || !json || !Array.isArray(json.outlets)) {
          throw marketingApiErrorFromResponse(res.status, json?.error);
        }
        return json;
      })
      .then((json) => {
        if (!live) return;
        setSummary(json);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!live) return;
        setError(
          formatMarketingClientError(
            err,
            (detail) => `Data Strategy tidak dapat dimuat (${detail}). Coba muat ulang halaman beberapa saat lagi.`,
          ),
        );
      })
      .finally(() => {
        if (live) setLoadedQuery(effectiveQueryKey);
      });
    return () => {
      live = false;
    };
  }, [queryKey, effectiveQueryKey]);

  const outletLabel = OUTLET_TABS.find((t) => t.key === selectedOutlet)?.label ?? "Semua Outlet";

  const activeCompetitorOptions = useMemo(
    () =>
      (summary?.competitorSocialRadar ?? []).filter(
        (p) => !p.isOwn && p.status !== "expired" && promoMatchesOutletKey(p, selectedOutlet),
      ),
    [summary?.competitorSocialRadar, selectedOutlet],
  );

  const handleSelectOutlet = (key: OutletChoice) => {
    setOutletOverride({ base: urlOutlet, value: key });
    setSelectedSeed(null);
    setCompetitorContextId("");
    setDraftError(null);
    const next = new URLSearchParams(searchParams.toString());
    next.set("bagian", "strategy");
    next.delete("lihat");
    next.set("outlet", key);
    if (isCustomRange) {
      next.set("startDate", startDate);
      next.set("endDate", endDate);
    }
    router.replace(`/marketing?${next.toString()}`, { scroll: false });
  };

  const handlePickSeed = (seed: VhpContentSeed) => {
    if (readOnly) return;
    setSelectedSeed(seed);
    setPromoTitle(seed.promoTitle);
    setPromoCategory(seed.promoCategory);
    setPromoAngle(seed.suggestedAngle);
    setDraftError(null);
    if (typeof document !== "undefined") {
      document.getElementById("buat-konten-promo")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };

  const handleClearSeed = () => {
    setSelectedSeed(null);
    setPromoTitle("");
    setPromoCategory("Promo Sanghyang");
    setPromoAngle("");
    setDraftError(null);
  };

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 2000);
    } catch {
      setDraftError("Teks tidak dapat disalin otomatis. Salin secara manual.");
    }
  };

  const handleSubmitGenerate = async () => {
    if (readOnly) return;
    const cleanTitle = promoTitle.trim();
    const cleanAngle = promoAngle.trim();
    if (!cleanTitle || !cleanAngle) {
      setDraftError("Pilih salah satu temuan VHP atau isi judul promo dan arahan penawaran lebih dulu.");
      return;
    }

    const chosenCompetitor = activeCompetitorOptions.find((item) => item.id === competitorContextId);
    const topicKey = `${selectedOutlet}|${selectedSeed?.id ?? cleanTitle.toLowerCase()}`;

    setGenerating(true);
    setDraftError(null);
    try {
      const res = await fetch("/api/market-intelligence/generate-content", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(chosenCompetitor ? { competitorName: `${chosenCompetitor.competitorName} (${chosenCompetitor.title})` } : {}),
          promoTitle: cleanTitle,
          promoCategory,
          counterStrategy: cleanAngle,
          outletName: selectedSeed?.outletLabel ?? outletLabel,
          ...(selectedSeed
            ? {
                vhpContext: {
                  focusKind: selectedSeed.focusKind,
                  itemName: selectedSeed.itemName,
                  insight: selectedSeed.insight,
                },
              }
            : {}),
          previousHeadlines: draftHeadlines[topicKey] ?? [],
        }),
      });

      const json = (await res.json().catch(() => null)) as { data?: SnGeneratedDraft; error?: string } | null;
      if (!res.ok || !json?.data) {
        throw marketingApiErrorFromResponse(res.status, json?.error);
      }

      setDraftTab(preferredFormat);
      setDraftModal({ title: cleanTitle, draft: json.data });
      const made = [
        json.data.reels?.headline,
        json.data.tiktok?.headline,
      ].filter((h): h is string => Boolean(h));
      setDraftHeadlines((prev) => ({
        ...prev,
        [topicKey]: [...(prev[topicKey] ?? []), ...made].slice(-9),
      }));
    } catch (err) {
      setDraftError(formatMarketingClientError(err, (detail) => `Draf konten belum bisa dibuat: ${detail}`));
    } finally {
      setGenerating(false);
    }
  };

  return (
    <StrategyViewContent
      startDate={startDate}
      endDate={endDate}
      isCustomRange={isCustomRange}
      selectedOutlet={selectedOutlet}
      outletLabel={outletLabel}
      summary={summary}
      loading={loading}
      error={error}
      outletPromo={outletPromo}
      resortDemographics={resortDemographics}
      onSelectOutlet={handleSelectOutlet}
      selectedSeedId={selectedSeed?.id ?? null}
      promoTitle={promoTitle}
      promoCategory={promoCategory}
      promoAngle={promoAngle}
      competitorContextId={competitorContextId}
      preferredFormat={preferredFormat}
      generating={generating}
      draftError={draftError}
      draftModal={draftModal}
      draftTab={draftTab}
      copiedId={copiedId}
      onPickSeed={handlePickSeed}
      onClearSeed={handleClearSeed}
      onChangePromoTitle={setPromoTitle}
      onChangePromoAngle={setPromoAngle}
      onChangeCompetitorContextId={setCompetitorContextId}
      onChangePreferredFormat={setPreferredFormat}
      onSubmitGenerate={() => void handleSubmitGenerate()}
      onCloseModal={() => setDraftModal(null)}
      onChangeDraftTab={setDraftTab}
      onCopyText={(text, id) => void handleCopy(text, id)}
      readOnly={readOnly}
      tabsSlot={tabsSlot}
      actionsSlot={actionsSlot}
    />
  );
}
