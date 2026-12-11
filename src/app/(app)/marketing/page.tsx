import Link from "next/link";
import { redirect } from "next/navigation";
import { MarketingFilterBar } from "@/components/marketing/marketing-filter-bar";
import { InsightPasarView, type InsightSubTab } from "@/components/marketing/insight-pasar-view";
import { MediaSosialView } from "@/components/marketing/media-sosial-view";
import { SnUnderlineTabs } from "@/components/marketing/sn-underline-tabs";
import { StrategyView } from "@/components/marketing/strategy-view";
import { TikTokAdsView } from "@/components/marketing/tiktok-ads-view";
import {
  canAccessRestrictedMarketing,
  isDashboardOnlyUser,
  isDataSheetsOnlyUser,
  isReadOnlyUser,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { rangeText, todayISO } from "@/lib/format-date";
import {
  buildMarketingQueryHref,
  buildUnifiedMarketingTabs,
  legacyMarketingHref,
  restrictedMarketingFallbackHref,
} from "@/lib/marketing/marketing-nav";
import { OUTLET_TABS, type OutletChoice } from "@/lib/marketing/market-intelligence-types";
import { PageHeader, SkeuoCard } from "@/components/skeuo/ui";
import { loadTikTokAdsDashboardData } from "@/lib/marketing/tiktok-ads-data";
import { ga4SourceQuality, type Ga4SourceQuality } from "@/lib/marketing/ga4";
import { adsBalanceData, marketingAccess } from "@/lib/marketing/web";
import { loadOutletPromoAudit } from "@/lib/marketing/outlet-promo-audit-data";
import { dayLabel } from "@/lib/marketing/ads-report";
import { addDays } from "@/lib/marketing/metrics";
import { cn } from "@/lib/utils";

export const metadata = { title: "Marketing - Sanghyang Analytics" };
export const dynamic = "force-dynamic";

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

type ActiveSection = "insight-pasar" | "media-sosial" | "iklan" | "strategy";
type AdsChannelView = "google" | "tiktok";

const IKLAN_VIEWS: readonly { id: AdsChannelView; label: string }[] = [
  { id: "google", label: "Google Ads" },
  { id: "tiktok", label: "TikTok Ads" },
] as const;

// Satu laporan Google Ads mingguan dengan tombol Bandingkan; tautan lama lihat=harian tetap membuka tampilan harian.
const REPORT = { minggu: "/marketing/laporan", hari: "/marketing/laporan?mode=hari" } as const;

const INSIGHT_VIEWS: readonly { id: InsightSubTab; label: string }[] = [
  { id: "ringkasan", label: "Ringkasan" },
  { id: "kata-tamu", label: "Kata Tamu" },
  { id: "kompetitor", label: "Kompetitor" },
  { id: "harga", label: "Harga" },
  { id: "promo", label: "Promo & Event" },
  { id: "berita", label: "Berita" },
] as const;

const MEDIA_SOSIAL_VIEWS: readonly { id: OutletChoice; label: string }[] = OUTLET_TABS.map((t) => ({
  id: t.key,
  label: t.label,
}));

function resolveActiveSection(bagian: string | undefined): ActiveSection {
  if (bagian === "media-sosial" || bagian === "strategy" || bagian === "insight-pasar") return bagian;
  if (bagian === "iklan" || bagian === "google" || bagian === "tiktok") return "iklan";
  return "insight-pasar";
}

function resolveAdsChannel(bagian: string | undefined, lihat: string | undefined): AdsChannelView {
  if (bagian === "tiktok") return "tiktok";
  if (bagian === "google") return "google";
  return lihat === "tiktok" ? "tiktok" : "google";
}

function resolveInsightView(lihat: string | undefined): InsightSubTab {
  if (lihat === "langkah" || lihat === "berita") return "berita";
  return INSIGHT_VIEWS.some((v) => v.id === lihat) ? (lihat as InsightSubTab) : "ringkasan";
}

const rupiah = (v: number) => `Rp${Math.round(v).toLocaleString("id-ID")}`;

/** Sisa saldo iklan Google di atas laporan Google Ads. Berwarna kuning saat sisa 7 hari atau kurang. */
async function AdsBalanceLine() {
  const data = await adsBalanceData();
  if ("error" in data) return <p className="rounded-xl bg-red-50 px-4 py-3 text-base text-red-800">{data.error}</p>;
  const b = data.balance;
  if (!b) return <p className="rounded-xl bg-cream-100 px-4 py-3 text-base text-navy-700">Sisa saldo iklan: Belum ada data (akun tidak memakai saldo prabayar).</p>;
  const low = b.daysLeft !== null && b.daysLeft <= 7;
  const today = todayISO();
  const runsOut = b.daysLeft !== null ? addDays(today, b.daysLeft) : null;
  const at = new Date(data.at).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <div className={cn("rounded-xl px-4 py-3 text-base", low ? "bg-amber-50 text-amber-900" : "bg-cream-100 text-navy-800")}>
      <p>
        <span className="font-semibold">Sisa saldo iklan Google: {rupiah(b.remaining)}</span>
        {b.daysLeft !== null && (
          <>
            {" "}
            · cukup ±{b.daysLeft} hari dengan biaya rata-rata {rupiah(b.avgDaily7)}/hari ({rangeText(b.since7, b.until7)})
          </>
        )}
        {runsOut && (
          <span className="font-semibold">
            {" "}
            · habis sekitar {dayLabel(runsOut)} · isi saldo paling lambat {dayLabel(addDays(runsOut, -1))}
          </span>
        )}
        {low && <span className="font-semibold"> · perlu isi saldo</span>}
      </p>
      <p className="text-sm opacity-80">
        Perkiraan dari Google Ads {at} WIB (sama dengan &quot;Dana yang tersedia&quot; di Penagihan, selisih beberapa ribu karena jeda pencatatan biaya).
      </p>
    </div>
  );
}

const Frame = ({ src, title }: { src: string; title: string }) => (
  <iframe src={src} title={title} className="h-[calc(100vh-14rem)] min-h-[600px] w-full rounded-xl border border-cream-300 bg-white" />
);

function googleReportSrc(lihat: string | undefined, isCustomRange: boolean, startDate: string, endDate: string): string {
  if (isCustomRange) {
    if (startDate === endDate) return `/marketing/laporan?mode=hari&hari=${encodeURIComponent(startDate)}`;
    return `/marketing/laporan?mode=bebas&since=${encodeURIComponent(startDate)}&until=${encodeURIComponent(endDate)}`;
  }
  return lihat === "harian" ? REPORT.hari : REPORT.minggu;
}

/** Marketing terpadu Sanghyang Analytics: 9 tab (Insight Pasar, Media Sosial, Iklan Google/TikTok, dan Strategy VHP). */
export default async function MarketingPage({
  searchParams,
}: {
  searchParams: Promise<{ bagian?: string; lihat?: string; outlet?: string; tab?: string; startDate?: string; endDate?: string; refresh?: string }>;
}) {
  const meCheck = await currentUser();
  if (isDataSheetsOnlyUser(meCheck?.username)) redirect("/data-sheets");
  if (isDashboardOnlyUser(meCheck?.username)) redirect("/");
  const refused = await marketingAccess();
  if (refused) return <p className="rounded-xl border border-cream-300 bg-white p-6 text-base text-navy-700">{await refused.text()}</p>;
  const [q, me] = await Promise.all([searchParams, currentUser()]);
  const allowRestrictedTabs = canAccessRestrictedMarketing(me?.username);
  const readOnly = isReadOnlyUser(me?.username);

  const restrictedFallback = restrictedMarketingFallbackHref(q, allowRestrictedTabs);
  if (restrictedFallback) redirect(restrictedFallback);

  const legacy = legacyMarketingHref(q);
  if (legacy) redirect(legacy);

  const rawSection = resolveActiveSection(q.bagian);
  const section: ActiveSection =
    !allowRestrictedTabs && (rawSection === "iklan" || rawSection === "strategy")
      ? "insight-pasar"
      : rawSection;
  const adsView = resolveAdsChannel(q.bagian, q.lihat);
  const rawInsightView = resolveInsightView(q.lihat);
  const insightView: InsightSubTab =
    !allowRestrictedTabs &&
    (rawInsightView === "kompetitor" || rawInsightView === "berita" || rawInsightView === "langkah")
      ? "ringkasan"
      : rawInsightView;
  const mediaSosialView: OutletChoice = MEDIA_SOSIAL_VIEWS.some((v) => v.id === q.lihat) ? (q.lihat as OutletChoice) : "all";
  const mediaSosialTab: "akun" | "kompetitor" = q.tab === "kompetitor" ? "kompetitor" : "akun";
  const validOutlet: OutletChoice | undefined = OUTLET_TABS.some((t) => t.key === q.outlet)
    ? (q.outlet as OutletChoice)
    : undefined;
  const carriedOutlet: OutletChoice | undefined =
    validOutlet ?? (section === "media-sosial" ? mediaSosialView : undefined);

  const today = todayISO();
  const monthStart = `${today.slice(0, 7)}-01`;
  const hasValidRange = Boolean(
    q.startDate && q.endDate && ISO_DAY.test(q.startDate) && ISO_DAY.test(q.endDate) && q.startDate <= q.endDate,
  );
  const startDate = hasValidRange ? q.startDate! : monthStart;
  const endDate = hasValidRange ? q.endDate! : today;
  const rangeState = { isCustomRange: hasValidRange, startDate, endDate };
  const reportSrc = googleReportSrc(q.bagian === "google" ? q.lihat : undefined, hasValidRange, startDate, endDate);

  const activeSubView =
    section === "insight-pasar"
      ? insightView
      : section === "media-sosial"
        ? mediaSosialView
        : section === "iklan"
          ? adsView
          : undefined;

  const strategyOutlet: OutletChoice = validOutlet ?? "resort";
  const outletPromo =
    allowRestrictedTabs && section === "strategy" && me?.propertyId
      ? await loadOutletPromoAudit(me.propertyId, startDate, endDate, strategyOutlet)
      : { panels: [], dataUntil: null, problem: null };
  const tiktokPropertyId = allowRestrictedTabs && section === "iklan" && adsView === "tiktok" ? me?.propertyId : undefined;
  const [tiktokAdsData, tiktokWebsite] = tiktokPropertyId
    ? await Promise.all([
        loadTikTokAdsDashboardData(tiktokPropertyId, startDate, endDate),
        // The TikTok utm on the ad is tiktok / paid; a GA4 failure is shown on the tab, not hidden.
        ga4SourceQuality(process.env, "tiktok / paid", startDate, endDate).then(
          (data): { data: Ga4SourceQuality } | { error: string } => ({ data }),
          (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
        ),
      ])
    : [null, null];

  const unifiedTabs = buildUnifiedMarketingTabs({
    outlet: carriedOutlet,
    allowRestrictedTabs,
    ...rangeState,
  });
  const periodLabel = rangeText(startDate, endDate);

  return (
    <div className="w-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageHeader title="Marketing" subtitle="Insight pasar, media sosial, iklan berbayar, dan strategi pemasaran Sanghyang" />

        <MarketingFilterBar
          key={`${section}|${activeSubView ?? ""}|${section === "media-sosial" ? mediaSosialTab : ""}|${startDate}|${endDate}|${hasValidRange ? "1" : "0"}`}
          section={section}
          view={activeSubView}
          outlet={validOutlet}
          tab={section === "media-sosial" ? mediaSosialTab : undefined}
          activeStartDate={startDate}
          activeEndDate={endDate}
          isCustomRange={hasValidRange}
          maxDate={today}
          compact
        />
      </div>

      {allowRestrictedTabs && section === "iklan" && (
        <SkeuoCard className="min-w-0 space-y-5 p-4 sm:p-5">
          <header className="min-w-0 space-y-3">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-navy-500">
              <nav aria-label="Jejak lokasi Iklan" className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span>Marketing</span>
                <span aria-hidden>/</span>
                <span>Iklan</span>
                <span aria-hidden>/</span>
                <span className="font-semibold text-navy-900">{adsView === "google" ? "Google Ads" : "TikTok Ads"}</span>
              </nav>
              <span className="rounded-full border border-cream-300 bg-white px-2.5 py-0.5 text-[11px] font-medium text-navy-700">
                Periode: <strong className="font-semibold text-navy-900">{periodLabel}</strong>
              </span>
            </div>
            <div className="border-t border-cream-200 pt-3">
              <h2 className="text-xl font-semibold tracking-tight text-navy-900 sm:text-2xl">
                {adsView === "google" ? "Iklan: Google Ads" : "Iklan: TikTok Ads"}
              </h2>
              <p className="mt-0.5 text-xs text-navy-600">
                {adsView === "google"
                  ? "Saldo prabayar dan perbandingan kinerja kampanye iklan Google Sanghyang."
                  : readOnly
                    ? "Ringkasan kampanye dan biaya iklan TikTok Ads Manager."
                    : "Ringkasan kampanye, biaya iklan, dan unggah laporan TikTok Ads Manager."}
              </p>
            </div>
            <SnUnderlineTabs items={unifiedTabs} activeKey="iklan" ariaLabel="Navigasi Marketing" />
            <nav
              aria-label="Pilih kanal iklan"
              className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 whitespace-nowrap"
            >
              {IKLAN_VIEWS.map((view) => {
                const active = view.id === adsView;
                return (
                  <Link
                    key={view.id}
                    prefetch={false}
                    href={buildMarketingQueryHref({ bagian: "iklan", lihat: view.id }, rangeState)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "shrink-0 rounded-full border px-3 py-1 text-xs font-semibold transition-colors whitespace-nowrap",
                      active
                        ? "border-navy-900 bg-navy-900 text-white"
                        : "border-cream-300 bg-white text-navy-700 hover:border-navy-600 hover:text-navy-900",
                    )}
                  >
                    {view.label}
                  </Link>
                );
              })}
            </nav>
          </header>

          {adsView === "google" ? (
            <div className="space-y-4">
              <AdsBalanceLine />
              <Frame src={reportSrc} title="Perbandingan iklan Google" />
            </div>
          ) : (
            tiktokAdsData && <TikTokAdsView data={tiktokAdsData} website={tiktokWebsite} readOnly={readOnly} />
          )}
        </SkeuoCard>
      )}

      {section === "insight-pasar" && (
        <InsightPasarView
          startDate={startDate}
          endDate={endDate}
          isCustomRange={hasValidRange}
          activeSubTab={insightView}
          initialOutlet={validOutlet}
          allowRestrictedTabs={allowRestrictedTabs}
          readOnly={readOnly}
        />
      )}

      {section === "media-sosial" && (
        <MediaSosialView
          startDate={startDate}
          endDate={endDate}
          isCustomRange={hasValidRange}
          activeOutlet={mediaSosialView}
          initialTab={mediaSosialTab}
          allowRestrictedTabs={allowRestrictedTabs}
          readOnly={readOnly}
        />
      )}

      {allowRestrictedTabs && section === "strategy" && (
        <SkeuoCard className="min-w-0 space-y-5 p-4 sm:p-5">
          <header className="min-w-0 space-y-3">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-navy-500">
              <nav aria-label="Jejak lokasi Strategy" className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span>Marketing</span>
                <span aria-hidden>/</span>
                <span className="font-semibold text-navy-900">Strategy</span>
              </nav>
              <span className="rounded-full border border-cream-300 bg-white px-2.5 py-0.5 text-[11px] font-medium text-navy-700">
                Periode: <strong className="font-semibold text-navy-900">{periodLabel}</strong>
              </span>
            </div>
            <div className="border-t border-cream-200 pt-3">
              <h2 className="text-xl font-semibold tracking-tight text-navy-900 sm:text-2xl">Strategy Pemasaran</h2>
              <p className="mt-0.5 text-xs text-navy-600">
                {readOnly
                  ? "Kinerja menu dan promo VHP serta rekomendasi prioritas pemasaran Sanghyang."
                  : "Kinerja menu dan promo VHP, rekomendasi prioritas, serta generator konten promo Sanghyang."}
              </p>
            </div>
            <SnUnderlineTabs items={unifiedTabs} activeKey="strategy" ariaLabel="Navigasi Marketing" />
          </header>

          <StrategyView
            startDate={startDate}
            endDate={endDate}
            isCustomRange={hasValidRange}
            initialOutlet={validOutlet}
            outletPromo={outletPromo}
            readOnly={readOnly}
          />
        </SkeuoCard>
      )}
    </div>
  );
}
