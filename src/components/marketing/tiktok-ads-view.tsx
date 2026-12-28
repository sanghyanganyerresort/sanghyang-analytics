"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, RefreshCw, Upload } from "lucide-react";
import { StatusPill } from "@/components/skeuo/ui";
import { syncTikTokAdsFromApi, uploadTikTokAdsReport } from "@/lib/actions/tiktok-ads";
import { formatRp } from "@/lib/format-currency";
import { formatDateID, formatDateTimeID, rangeText } from "@/lib/format-date";
import type { Ga4SourceQuality } from "@/lib/marketing/ga4";
import type { TikTokAdsDashboardData, TikTokCampaignPeriodStat } from "@/lib/marketing/tiktok-ads";
import {
  announceUnifiedRefreshEnded,
  startVhpBackgroundPolling,
  subscribeUnifiedRefreshEnded,
} from "@/lib/sync/client-poll";
import { cn } from "@/lib/utils";

const fmtInt = (n: number) => Math.round(n).toLocaleString("id-ID");

function campaignStatusBadge(c: TikTokCampaignPeriodStat): { label: string; tone: "green" | "amber" | "muted" } {
  if (c.status === "ENABLE" && !c.hasAds) {
    return { label: "Aktif, belum ada iklan", tone: "amber" };
  }
  if (c.status === "ENABLE") {
    return { label: "Aktif", tone: "green" };
  }
  return { label: "Mati", tone: "muted" };
}

function budgetModeLabel(mode: string): string {
  if (mode === "BUDGET_MODE_TOTAL") return "Total periode";
  if (mode === "BUDGET_MODE_DYNAMIC_DAILY_BUDGET" || mode === "BUDGET_MODE_DAY") return "Harian";
  return "";
}

function scheduleLabel(start: string | null, end: string | null): string | null {
  if (start && end) return `${formatDateID(start)} s.d. ${formatDateID(end)}`;
  if (start) return `Mulai ${formatDateID(start)}`;
  if (end) return `Sampai ${formatDateID(end)}`;
  return null;
}

type WebsiteQuality = { data: Ga4SourceQuality } | { error: string } | null;

/** TikTok counts clicks; the website's own Analytics says whether those visitors stayed and got in touch. */
function WebsiteFromTikTok({ website, period }: { website: WebsiteQuality; period: string }) {
  if (!website) return null;
  return (
    <section className="border-t border-cream-200 pt-4">
      <h3 className="text-lg font-semibold text-navy-900">Pengunjung iklan TikTok di website</h3>
      <p className="text-sm text-navy-600">Dicatat Google Analytics website sanghyang.com, {period}.</p>
      {"error" in website ? (
        <p role="alert" className="mt-3 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">
          Data website belum bisa dibaca: {website.error}
        </p>
      ) : website.data.sessions === 0 ? (
        <p className="mt-3 text-base font-semibold text-navy-500">Belum ada data</p>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-cream-200 bg-cream-50 p-3.5">
            <p className="text-xs font-medium text-navy-600">Kunjungan ke website</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-navy-900">{fmtInt(website.data.sessions)}</p>
          </div>
          <div className="rounded-xl border border-cream-200 bg-cream-50 p-3.5">
            <p className="text-xs font-medium text-navy-600">Rata-rata lama di website</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-navy-900">
              {website.data.avgSessionSeconds === null ? "-" : `${fmtInt(website.data.avgSessionSeconds)} detik`}
            </p>
          </div>
          <div className="rounded-xl border border-cream-200 bg-cream-50 p-3.5">
            <p className="text-xs font-medium text-navy-600">Klik WhatsApp + telepon</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-navy-900">{fmtInt(website.data.whatsapp + website.data.phone)}</p>
          </div>
          <div className="rounded-xl border border-cream-200 bg-cream-50 p-3.5">
            <p className="text-xs font-medium text-navy-600">Mulai pesan kamar</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-navy-900">{fmtInt(website.data.checkout)}</p>
          </div>
        </div>
      )}
    </section>
  );
}

export function TikTokAdsView({
  data,
  website = null,
  readOnly = false,
}: {
  data: TikTokAdsDashboardData;
  website?: WebsiteQuality;
  /** True untuk akun baca-saja (gm/direksi): menyembunyikan tombol tarik API dan formulir unggah laporan. */
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [vhpPolling, setVhpPolling] = useState(false);
  const [feedback, setFeedback] = useState<{ ok?: string; error?: string } | null>(null);
  const [selectedFile, setSelectedFile] = useState<string>("");
  const stopVhpPollRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);
  const selfAnnouncedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopVhpPollRef.current?.();
      stopVhpPollRef.current = null;
    };
  }, []);

  useEffect(() => {
    return subscribeUnifiedRefreshEnded(() => {
      if (selfAnnouncedRef.current) {
        selfAnnouncedRef.current = false;
        return;
      }
      router.refresh();
    });
  }, [router]);

  const { account, summary } = data;
  const totals = summary.totals;
  const lowBalance = account !== null && account.balance !== null && account.balance <= 0;
  const activeNoAdsCount = summary.campaignStats.filter((c) => c.status === "ENABLE" && !c.hasAds).length;
  const hasCampaignData =
    summary.campaignStats.length > 0 || summary.dailyInPeriod.length > 0 || Boolean(data.latestDataDay);

  function handleUpload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readOnly) return;
    const formEl = e.currentTarget;
    const formData = new FormData(formEl);
    setFeedback(null);
    startTransition(async () => {
      const res = await uploadTikTokAdsReport(undefined, formData);
      if (res) setFeedback(res);
      if (res?.ok) {
        formEl.reset();
        setSelectedFile("");
        router.refresh();
      }
    });
  }

  function handleApiSync() {
    if (readOnly || pending || vhpPolling) return;
    stopVhpPollRef.current?.();
    stopVhpPollRef.current = null;
    setFeedback(null);
    startTransition(async () => {
      const res = await syncTikTokAdsFromApi();
      const tiktokError = res?.error ?? null;
      let combined = res;
      let vhpBg: {
        beforeLastSyncedAt?: string | null;
        beforeRunId?: number | null;
        runId?: number;
      } | null = null;
      // Sekalian tarik seluruh sumber lain (VHP Cloud, DML, Jadwal Marketing, & data pasar) agar tetap sinkron.
      if (typeof window !== "undefined") {
        try {
          const allRes = await fetch("/api/sync/all", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope: "all", skipTiktok: true }),
            cache: "no-store",
          });
          const allJson = (await allRes.json().catch(() => null)) as {
            ok?: boolean;
            hasErrors?: boolean;
            error?: string;
            summaryText?: string;
            sources?: Array<{ source: string; status: string; message: string }>;
            vhpSync?: {
              state?: string;
              runId?: number;
              beforeRunId?: number | null;
              beforeLastSyncedAt?: string | null;
            };
          } | null;
          if (allRes.ok && allJson?.ok) {
            const summary = allJson.summaryText;
            const otherHasErrors = Boolean(
              allJson.hasErrors || allJson.sources?.some((s) => s.status === "error"),
            );
            if (summary) {
              if (tiktokError) {
                combined = { error: `${tiktokError} · ${summary}` };
              } else if (otherHasErrors) {
                combined = { error: res?.ok ? `${res.ok} · ${summary}` : summary };
              } else {
                combined = res?.ok ? { ok: `${res.ok} ${summary}` } : { ok: summary };
              }
            }
            if (allJson.vhpSync?.state === "queued" || allJson.vhpSync?.state === "in_progress") {
              vhpBg = allJson.vhpSync;
            } else {
              selfAnnouncedRef.current = true;
              announceUnifiedRefreshEnded({ failed: Boolean(tiktokError) || otherHasErrors });
            }
          } else {
            const syncErr = allJson?.error ?? allJson?.summaryText ?? `HTTP ${allRes.status}`;
            combined = res?.ok
              ? { error: `${res.ok} · Sinkronisasi sumber lain gagal: ${syncErr}` }
              : { error: tiktokError ? `${tiktokError} · Sinkronisasi sumber lain: ${syncErr}` : syncErr };
          }
        } catch (err) {
          const netErr = err instanceof Error ? err.message : "koneksi terputus";
          combined = res?.ok
            ? { error: `${res.ok} · Sinkronisasi sumber lain gagal: ${netErr}` }
            : { error: tiktokError ? `${tiktokError} · Sinkronisasi sumber lain: ${netErr}` : netErr };
        }
      }
      if (!mountedRef.current) return;
      if (combined) setFeedback(combined);
      if (vhpBg) {
        setVhpPolling(true);
        stopVhpPollRef.current = startVhpBackgroundPolling({
          endpoint: "/api/sync/all",
          context: {
            baselineSyncAt: vhpBg.beforeLastSyncedAt ?? null,
            beforeRunId: vhpBg.beforeRunId ?? null,
            activeRunId: typeof vhpBg.runId === "number" ? vhpBg.runId : null,
          },
          onDone: (pollRes) => {
            if (!mountedRef.current) return;
            stopVhpPollRef.current = null;
            setVhpPolling(false);
            if (pollRes.timedOut) {
              setFeedback(
                tiktokError
                  ? { error: `${tiktokError} · Penarikan VHP Cloud masih berjalan di latar; muat ulang beberapa saat lagi.` }
                  : { ok: "Penarikan VHP Cloud masih berjalan di latar; muat ulang halaman beberapa saat lagi." },
              );
              return;
            }
            if (pollRes.ok) {
              setFeedback(
                tiktokError
                  ? { error: `VHP Cloud (12 stream) selesai, tetapi TikTok Ads gagal: ${tiktokError}` }
                  : { ok: "Sinkronisasi TikTok Ads & VHP Cloud (12 stream) selesai; data terbaru dimuat." },
              );
              selfAnnouncedRef.current = true;
              announceUnifiedRefreshEnded({ failed: Boolean(tiktokError) });
              router.refresh();
            } else {
              setFeedback({
                error: tiktokError
                  ? `TikTok Ads gagal (${tiktokError}) · Sinkronisasi VHP Cloud berakhir dengan status ${pollRes.conclusion ?? "gagal"}.`
                  : `Sinkronisasi VHP Cloud berakhir dengan status ${pollRes.conclusion ?? "gagal"}.`,
              });
            }
          },
        });
      } else if (res?.ok || combined?.ok) {
        router.refresh();
      }
    });
  }

  const uploadFormBody = (
    <>
      <p className="text-sm text-navy-600">
        Ekspor laporan harian per kampanye (.csv atau .xlsx, maks 5 MB) dari TikTok Ads Manager. Tanggal yang sudah ada otomatis
        diperbarui tanpa dobel.
      </p>

      <form onSubmit={handleUpload} className="mt-3 flex flex-wrap items-center gap-3">
        <label className="flex min-h-11 flex-1 cursor-pointer items-center justify-between gap-2 rounded-xl border border-cream-300 bg-cream-50 px-3 text-sm text-navy-800">
          <span className="truncate">{selectedFile || "Pilih file laporan (.csv / .xlsx)..."}</span>
          <input
            type="file"
            name="report"
            accept=".csv,.xlsx"
            className="sr-only"
            onChange={(e) => setSelectedFile(e.target.files?.[0]?.name ?? "")}
          />
        </label>
        <button
          type="submit"
          disabled={pending || !data.schemaReady}
          className="skeuo-pill-dark inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold hover:brightness-110 disabled:opacity-60"
        >
          <Upload className="h-4 w-4" aria-hidden />
          {pending ? "Menyimpan..." : "Unggah laporan"}
        </button>
      </form>

      {feedback?.ok && (
        <p role="status" className="mt-3 flex items-center gap-2 text-sm font-medium text-emerald-700">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
          {feedback.ok}
        </p>
      )}
      {feedback?.error && (
        <p role="alert" className="mt-3 flex items-center gap-2 text-sm font-medium text-red-700">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
          {feedback.error}
        </p>
      )}
    </>
  );

  return (
    <div className="space-y-5">
      {!data.schemaReady && data.schemaMessage && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4">
          <div className="flex items-start gap-2.5 text-amber-950">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden />
            <div>
              <p className="text-base font-semibold">Tabel database TikTok Ads belum terpasang</p>
              <p className="mt-1 text-sm">{data.schemaMessage}</p>
            </div>
          </div>
        </div>
      )}

      {/* Baris status akun & saldo, selaras dengan AdsBalanceLine di Google Ads */}
      <div
        className={cn(
          "rounded-xl px-4 py-3 text-base",
          lowBalance || account?.phone_verified === false ? "bg-amber-50 text-amber-950" : "bg-cream-100 text-navy-800",
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold">
              {account ? `Akun iklan TikTok: ${account.advertiser_name}` : "Akun iklan TikTok"}
              {account?.balance !== null && account?.balance !== undefined ? ` · Saldo ${formatRp(account.balance)}` : " · Saldo belum tercatat"}
              {lowBalance ? " (perlu isi saldo)" : ""}
            </p>
            <p className="mt-0.5 text-sm opacity-85">
              {data.latestObservedAt
                ? `Data terakhir diperbarui: ${formatDateTimeID(data.latestObservedAt)}`
                : "Belum ada laporan yang tersimpan."}
              {account?.phone_verified === false ? " · Nomor HP di Ads Manager belum diverifikasi." : ""}
              {activeNoAdsCount > 0 ? ` · ${activeNoAdsCount} kampanye aktif belum punya iklan.` : ""}
            </p>
          </div>
          {!readOnly &&
            (data.apiConfigured ? (
              <button
                type="button"
                onClick={handleApiSync}
                disabled={pending || vhpPolling}
                className="skeuo-pill-dark inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold hover:brightness-110 disabled:opacity-60"
              >
                <RefreshCw className={cn("h-4 w-4", (pending || vhpPolling) && "animate-spin")} aria-hidden />
                {vhpPolling ? "Menarik VHP Cloud…" : "Tarik langsung dari TikTok"}
              </button>
            ) : (
              <span className="inline-flex items-center rounded-full border border-cream-300 bg-white px-3 py-1 text-xs font-medium text-navy-700">
                Pembaruan via unggah laporan
              </span>
            ))}
        </div>
      </div>

      {/* Ringkasan KPI periode */}
      <section className="border-t border-cream-200 pt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-xl font-semibold text-navy-900">Ringkasan TikTok Ads</h2>
            <p className="text-sm text-navy-600">Periode dipilih: {rangeText(summary.periodStart, summary.periodEnd)}</p>
          </div>
          {data.latestDataDay && (
            <span className="text-xs font-medium text-navy-600">Tanggal data harian terakhir: {formatDateID(data.latestDataDay)}</span>
          )}
        </div>

        {!summary.hasPeriodActivity ? (
          <div className="mt-4 rounded-xl border border-cream-200 bg-cream-50 p-4">
            <p className="text-xl font-semibold text-navy-500">Belum ada data</p>
            <p className="mt-1 text-sm text-navy-700">
              {data.latestDataDay
                ? readOnly
                  ? `Belum ada tayangan atau biaya iklan TikTok pada rentang ${rangeText(summary.periodStart, summary.periodEnd)}. Geser periode tanggal ke sekitar ${formatDateID(data.latestDataDay)} untuk melihat hasil kampanye terakhir yang tercatat.`
                  : `Belum ada tayangan atau biaya iklan TikTok pada rentang ${rangeText(summary.periodStart, summary.periodEnd)}. Unggah file ekspor laporan harian dari TikTok Ads Manager di bawah, atau geser periode tanggal ke sekitar ${formatDateID(data.latestDataDay)} untuk melihat hasil kampanye terakhir yang tercatat.`
                : readOnly
                  ? `Belum ada tayangan atau biaya iklan TikTok yang tercatat pada rentang ${rangeText(summary.periodStart, summary.periodEnd)}.`
                  : `Belum ada tayangan atau biaya iklan TikTok pada rentang ${rangeText(summary.periodStart, summary.periodEnd)}. Unggah file ekspor laporan harian dari TikTok Ads Manager di bawah untuk mulai mencatat kinerja iklan.`}
            </p>
          </div>
        ) : (
          <>
            <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-xl border border-cream-200 bg-cream-50 p-3.5">
                <p className="text-xs font-medium text-navy-600">Biaya Iklan</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-navy-900">{formatRp(totals.spend)}</p>
                <p className="mt-1 text-xs text-navy-600">
                  {totals.cpc !== null ? `CPC ${formatRp(totals.cpc)}` : "CPC -"} · {totals.cpm !== null ? `CPM ${formatRp(totals.cpm)}` : "CPM -"}
                </p>
              </div>
              <div className="rounded-xl border border-cream-200 bg-cream-50 p-3.5">
                <p className="text-xs font-medium text-navy-600">Tayangan</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-navy-900">{fmtInt(totals.impressions)}</p>
                <p className="mt-1 text-xs text-navy-600">
                  {totals.reach > 0 ? `Jangkauan ${fmtInt(totals.reach)}` : `${fmtInt(totals.videoViews)} putar video`}
                </p>
              </div>
              <div className="rounded-xl border border-cream-200 bg-cream-50 p-3.5">
                <p className="text-xs font-medium text-navy-600">Klik Tujuan</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-navy-900">{fmtInt(totals.clicks)}</p>
                <p className="mt-1 text-xs text-navy-600">
                  CTR {totals.ctrPct !== null ? `${totals.ctrPct.toFixed(2).replace(".", ",")}%` : "-"}
                </p>
              </div>
              <div className="rounded-xl border border-cream-200 bg-cream-50 p-3.5">
                <p className="text-xs font-medium text-navy-600">Hasil / Konversi</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-navy-900">{fmtInt(totals.conversions)}</p>
                <p className="mt-1 text-xs text-navy-600">
                  {totals.costPerConversion !== null ? `Biaya/hasil ${formatRp(totals.costPerConversion)}` : "Belum ada hasil"}
                </p>
              </div>
            </div>

            {(totals.follows > 0 || totals.profileVisits > 0 || totals.likes > 0 || totals.videoViews > 0) && (
              <p className="mt-3 text-sm text-navy-700">
                Efek tambahan selama iklan: {fmtInt(totals.follows)} pengikut baru · {fmtInt(totals.profileVisits)} kunjungan profil ·{" "}
                {fmtInt(totals.likes)} suka · {fmtInt(totals.comments)} komentar · {fmtInt(totals.shares)} dibagikan.
              </p>
            )}
          </>
        )}
      </section>

      <WebsiteFromTikTok website={website} period={rangeText(summary.periodStart, summary.periodEnd)} />

      {/* Daftar kampanye */}
      <section className="border-t border-cream-200 pt-4">
        <h3 className="text-lg font-semibold text-navy-900">Daftar Kampanye TikTok</h3>
        {summary.campaignStats.length === 0 ? (
          <p className="mt-2 text-sm text-navy-600">Belum ada data kampanye tersimpan.</p>
        ) : (
          <>
            {/* Tampilan ponsel */}
            <div className="mt-3 space-y-2.5 md:hidden">
              {summary.campaignStats.map((c) => {
                const badge = campaignStatusBadge(c);
                const sched = scheduleLabel(c.scheduleStart, c.scheduleEnd);
                const bMode = budgetModeLabel(c.budgetMode);
                return (
                  <div key={c.campaignId} className="rounded-xl border border-cream-200 bg-cream-50 p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="font-semibold text-navy-900">{c.campaignName}</p>
                      <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                    </div>
                    {(c.destination || sched) && (
                      <p className="mt-1 text-xs text-navy-600">
                        {[c.destination, sched].filter(Boolean).join(" · ")}
                      </p>
                    )}
                    <div className="mt-2 grid grid-cols-2 gap-2 text-sm">
                      <div>
                        <span className="text-xs text-navy-500">Anggaran</span>
                        <p className="font-medium text-navy-900">
                          {c.budget > 0 ? `${formatRp(c.budget)}${bMode ? ` (${bMode})` : ""}` : "-"}
                        </p>
                      </div>
                      <div>
                        <span className="text-xs text-navy-500">Biaya periode ini</span>
                        <p className="font-medium text-navy-900">{formatRp(c.spend)}</p>
                      </div>
                      <div>
                        <span className="text-xs text-navy-500">Klik (CTR)</span>
                        <p className="font-medium text-navy-900">
                          {fmtInt(c.clicks)} {c.ctrPct !== null ? `(${c.ctrPct.toFixed(2).replace(".", ",")}%)` : ""}
                        </p>
                      </div>
                      <div>
                        <span className="text-xs text-navy-500">Konversi</span>
                        <p className="font-medium text-navy-900">
                          {fmtInt(c.conversions)}
                          {c.costPerConversion !== null ? ` (${formatRp(c.costPerConversion)})` : ""}
                        </p>
                      </div>
                    </div>
                    {c.note && <p className="mt-2 text-xs text-navy-600">{c.note}</p>}
                  </div>
                );
              })}
            </div>

            {/* Tampilan desktop */}
            <div className="mt-3 hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-cream-300 text-xs font-semibold text-navy-600">
                    <th className="py-2 pr-3">Kampanye</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Anggaran</th>
                    <th className="px-3 py-2 text-right">Biaya</th>
                    <th className="px-3 py-2 text-right">Tayangan</th>
                    <th className="px-3 py-2 text-right">Klik (CTR)</th>
                    <th className="pl-3 py-2 text-right">Hasil</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-cream-200">
                  {summary.campaignStats.map((c) => {
                    const badge = campaignStatusBadge(c);
                    const sched = scheduleLabel(c.scheduleStart, c.scheduleEnd);
                    const bMode = budgetModeLabel(c.budgetMode);
                    return (
                      <tr key={c.campaignId}>
                        <td className="py-2.5 pr-3 align-top">
                          <p className="font-semibold text-navy-900">{c.campaignName}</p>
                          {(c.destination || sched || c.note) && (
                            <p className="mt-0.5 text-xs text-navy-600">
                              {[c.destination, sched, c.note].filter(Boolean).join(" · ")}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                        </td>
                        <td className="px-3 py-2.5 align-top tabular-nums text-navy-800">
                          {c.budget > 0 ? (
                            <>
                              <p>{formatRp(c.budget)}</p>
                              {bMode && <p className="text-xs text-navy-500">{bMode}</p>}
                            </>
                          ) : (
                            "-"
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right align-top font-medium tabular-nums text-navy-900">
                          {formatRp(c.spend)}
                        </td>
                        <td className="px-3 py-2.5 text-right align-top tabular-nums text-navy-800">
                          {fmtInt(c.impressions)}
                        </td>
                        <td className="px-3 py-2.5 text-right align-top tabular-nums text-navy-800">
                          {fmtInt(c.clicks)}
                          {c.ctrPct !== null ? <span className="block text-xs text-navy-500">{c.ctrPct.toFixed(2).replace(".", ",")}%</span> : null}
                        </td>
                        <td className="pl-3 py-2.5 text-right align-top tabular-nums text-navy-900">
                          <span className="font-semibold">{fmtInt(c.conversions)}</span>
                          {c.costPerConversion !== null ? (
                            <span className="block text-xs text-navy-500">{formatRp(c.costPerConversion)}/hasil</span>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Rincian harian bila ada aktivitas pada rentang terpilih */}
      {summary.dailyInPeriod.length > 0 && (
        <section className="border-t border-cream-200 pt-4">
          <h3 className="text-lg font-semibold text-navy-900">Rincian Harian TikTok Ads</h3>
          <div className="mt-3 space-y-2 md:hidden">
            {summary.dailyInPeriod.map((d) => {
              const ctr = d.impressions > 0 ? (d.clicks / d.impressions) * 100 : null;
              return (
                <div key={`${d.campaign_id}|${d.ad_date}`} className="rounded-xl border border-cream-200 bg-cream-50 p-3 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-navy-900">{formatDateID(d.ad_date)}</span>
                    <span className="font-semibold tabular-nums text-navy-900">{formatRp(d.spend)}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-navy-600">{d.campaign_name}</p>
                  <p className="mt-1.5 text-xs text-navy-700">
                    {fmtInt(d.impressions)} tayangan · {fmtInt(d.clicks)} klik
                    {ctr !== null ? ` (${ctr.toFixed(2).replace(".", ",")}%)` : ""} · {fmtInt(d.conversions)} hasil
                  </p>
                </div>
              );
            })}
          </div>
          <div className="mt-3 hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-cream-300 text-xs font-semibold text-navy-600">
                  <th className="py-2 pr-3">Tanggal</th>
                  <th className="px-3 py-2">Kampanye</th>
                  <th className="px-3 py-2 text-right">Biaya</th>
                  <th className="px-3 py-2 text-right">Tayangan</th>
                  <th className="px-3 py-2 text-right">Klik</th>
                  <th className="px-3 py-2 text-right">CTR</th>
                  <th className="px-3 py-2 text-right">Hasil</th>
                  <th className="pl-3 py-2 text-right">Biaya/Hasil</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cream-200">
                {summary.dailyInPeriod.map((d) => {
                  const ctr = d.impressions > 0 ? (d.clicks / d.impressions) * 100 : null;
                  const cpa = d.conversions > 0 ? d.spend / d.conversions : null;
                  return (
                    <tr key={`${d.campaign_id}|${d.ad_date}`}>
                      <td className="py-2 pr-3 font-medium tabular-nums text-navy-900">{formatDateID(d.ad_date)}</td>
                      <td className="px-3 py-2 text-navy-800">{d.campaign_name}</td>
                      <td className="px-3 py-2 text-right font-medium tabular-nums text-navy-900">{formatRp(d.spend)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-navy-800">{fmtInt(d.impressions)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-navy-800">{fmtInt(d.clicks)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-navy-700">
                        {ctr !== null ? `${ctr.toFixed(2).replace(".", ",")}%` : "-"}
                      </td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums text-navy-900">{fmtInt(d.conversions)}</td>
                      <td className="pl-3 py-2 text-right tabular-nums text-navy-800">{cpa !== null ? formatRp(cpa) : "-"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Formulir unggah laporan ekspor TikTok Ads Manager: terlipat saat data kampanye sudah ada */}
      {!readOnly && (
        <section className="border-t border-cream-200 pt-4">
          {hasCampaignData ? (
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-navy-900">
                <span className="inline-flex items-center gap-2">
                  <Upload className="h-4 w-4 text-navy-700" aria-hidden />
                  Unggah Laporan TikTok Ads Manager
                </span>
                <span className="text-xs font-medium text-navy-600 underline-offset-2 group-hover:underline">
                  Buka formulir (.csv / .xlsx)
                </span>
              </summary>
              <div className="mt-3">{uploadFormBody}</div>
            </details>
          ) : (
            <div>
              <h3 className="text-lg font-semibold text-navy-900">Unggah Laporan TikTok Ads Manager</h3>
              <div className="mt-1">{uploadFormBody}</div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
