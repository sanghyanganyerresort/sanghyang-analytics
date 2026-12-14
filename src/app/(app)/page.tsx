import { Suspense } from "react";
import { redirect } from "next/navigation";
import { isSupabaseConfigured } from "@/lib/config";
import { SetupNeeded } from "@/components/setup-needed";
import { DashboardFilterBar } from "@/components/dashboard-filter-bar";
import { dashboardFilterKey } from "@/lib/dashboard/filter-range";
import { PageHeader, SkeuoCard } from "@/components/skeuo/ui";
import { NeedsBell, NeedsBellLoading } from "@/components/dashboard/needs-box";
import { DataBanner } from "@/components/dashboard/upload-reminder";
import { ReportButton } from "@/components/dashboard/report-sheet";
import { ExecutiveVhpPdfButton } from "@/components/dashboard/executive-vhp-pdf-button";
import { buildReportSheet } from "@/lib/dashboard/report-sheet";
import { SkeuoDashboard } from "@/components/dashboard/skeuo-dashboard";
import { ExecutivePnlDashboard } from "@/components/dashboard/executive-pnl-dashboard";
import { formatDateID, rangeText } from "@/lib/format-date";
import { canViewDashboard, canViewForecast, defaultHomePathForUser, isExecutivePnlUser, isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { getUnifiedDashboardData } from "@/lib/dashboard/dashboard-data";
import { getExecutivePnlData } from "@/lib/dashboard/executive-pnl-query";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ meeting?: string; mode?: string; startDate?: string; endDate?: string; month?: string }>;
}) {
  if (!isSupabaseConfigured()) return <SetupNeeded />;

  const [params, me] = await Promise.all([searchParams, currentUser()]);
  const homePath = defaultHomePathForUser(me?.username);
  if (me && !canViewDashboard(me.username) && homePath !== "/") redirect(homePath);
  const allowForecast = canViewForecast(me?.username);
  const readOnly = isReadOnlyUser(me?.username);
  const executivePnlMode = isExecutivePnlUser(me?.username);
  const d = await getUnifiedDashboardData({
    mode: params.mode,
    meetingId: params.meeting,
    startDate: params.startDate,
    endDate: params.endDate,
    month: params.month,
  });
  const { query } = d;

  if (query.allMeetings.length === 0) {
    return (
      <div className="mx-auto max-w-2xl py-10 text-center">
        <PageHeader title="Belum ada data VHP" />
        <p className="mt-3 text-navy-500">
          Data revenue, penjualan, F/O Journal, dan pembelian ditarik otomatis dari VHP Cloud setelah tutup hari selesai.
        </p>
      </div>
    );
  }

  const filter = (
    <DashboardFilterBar
      key={dashboardFilterKey(query.mode, query.startDate, query.endDate)}
      activeMode={query.mode}
      activeStartDate={query.startDate}
      activeEndDate={query.endDate}
    />
  );

  const notices = d.sourceErrors.length > 0 && (
    <div role="alert" className="skeuo-inset px-4 py-3 text-sm text-ember-700">
      <p className="font-semibold">
        {executivePnlMode
          ? "Sebagian status data VHP gagal dibaca:"
          : "Sebagian data Google Sheets gagal dibaca; angkanya tidak ditampilkan sebagai 0:"}
      </p>
      <ul className="mt-1 list-disc pl-5">
        {d.sourceErrors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    </div>
  );

  if (!query.data) {
    // Akun GM & Direksi tetap dapat membaca bulan tutup buku lama dari vhp_pnl_entries (closed_gl)
    // meskipun rentang tersebut belum memiliki baris weekly_meetings harian.
    if (executivePnlMode && me?.propertyId && query.startDate && query.endDate) {
      const pnl = await getExecutivePnlData(me.propertyId, query.startDate, query.endDate);
      if (pnl.totals.operatingRevenue !== 0 || pnl.totals.totalOperatingCost !== 0) {
        return (
          <ExecutivePnlDashboard
            pnl={pnl}
            subtitle={`Periode ${rangeText(query.startDate, query.endDate)}`}
            headerActions={
              <>
                <Suspense fallback={<NeedsBellLoading />}>
                  <NeedsBell reminders={d.reminders} readOnly={readOnly} />
                </Suspense>
                <ExecutiveVhpPdfButton
                  key={`${query.startDate}:${query.endDate}`}
                  startDate={query.startDate}
                  endDate={query.endDate}
                />
              </>
            }
            filter={filter}
            notices={notices}
          />
        );
      }
    }
    return (
      <div className="space-y-4">
        <PageHeader title="Dashboard Sanghyang Analytics" />
        {filter}
        <SkeuoCard className="py-10 text-center">
          <p className="text-xl font-semibold text-navy-800">
            Tidak ada data pada rentang {query.startDate ? formatDateID(query.startDate) : "-"} s.d. {query.endDate ? formatDateID(query.endDate) : "-"}
          </p>
          <p className="mt-2 text-navy-400">Pilih tanggal lain atau Reset untuk kembali ke sesi terbaru.</p>
        </SkeuoCard>
      </div>
    );
  }

  const { meeting } = query.data;
  if (executivePnlMode && me?.propertyId) {
    const pnl = await getExecutivePnlData(me.propertyId, meeting.period_start, meeting.period_end);
    return (
      <ExecutivePnlDashboard
        pnl={pnl}
        subtitle={`Periode ${rangeText(meeting.period_start, meeting.period_end)}`}
        headerActions={
          <>
            <Suspense fallback={<NeedsBellLoading />}>
              <NeedsBell reminders={d.reminders} readOnly={readOnly} />
            </Suspense>
            <ExecutiveVhpPdfButton
              key={`${meeting.period_start}:${meeting.period_end}`}
              startDate={meeting.period_start}
              endDate={meeting.period_end}
            />
          </>
        }
        filter={filter}
        notices={notices}
      />
    );
  }

  const purchaseNotes = query.data.range?.purchaseNotes ?? [];
  const purchaseGroups = query.data.purchaseGroups ?? [];
  const purchaseSum = query.data.purchaseGroups
    ? purchaseGroups.reduce((s, g) => s + g.total, 0)
    : meeting.total_purchase;
  const purchaseMissingAll = purchaseNotes.length > 0 && purchaseSum === 0 && purchaseGroups.length === 0;
  const reportSheet = buildReportSheet({
    from: meeting.period_start,
    to: meeting.period_end,
    outlets: query.data.outlets,
    totalPurchase: purchaseMissingAll ? null : purchaseSum,
    purchaseGroups,
    suppliers: query.data.suppliers,
    purchaseNotes,
    inventory: d.inventory.departments,
    outletItems: query.data.outletItems ?? [],
    menuActivity: d.menuActivity,
  });

  const headerActions = (
    <>
      <Suspense fallback={<NeedsBellLoading />}>
        <NeedsBell reminders={d.reminders} readOnly={readOnly} />
      </Suspense>
      <ReportButton sheet={reportSheet} />
    </>
  );

  return (
    <SkeuoDashboard
      subtitle={`Periode ${rangeText(meeting.period_start, meeting.period_end)}`}
      headerActions={headerActions}
      banner={<DataBanner reminders={d.reminders} />}
      filter={filter}
      notices={notices}
      data={query.data}
      hkLedger={d.hkLedger}
      hkLocations={d.hkLocations}
      hkUnpricedEntries={d.hkUnpricedEntries}
      hkSyncedAt={d.hkSyncedAt}
      dmlPurchases={d.dmlPurchases}
      dmlTotalAmount={d.dmlTotalAmount}
      dmlSheetsUsed={d.dmlSheetsUsed}
      revenueMerged={d.revenueMerged}
      monthToDate={d.monthToDate}
      outletTargets={d.outletTargets}
      divisionBudgets={d.divisionBudgets}
      roomTypes={d.roomTypes}
      dbarSplit={d.dbarSplit}
      revenueCharts={d.revenueCharts}
      revenueForecast={allowForecast ? d.revenueForecast : null}
      allowForecast={allowForecast}
      purchaseCharts={d.purchaseCharts}
      previousRevenue={d.previousRevenue}
      roomSegments={d.roomSegments}
      occupancy={d.occupancy}
      menuActivity={d.menuActivity}
      inventory={d.inventory}
    />
  );
}
