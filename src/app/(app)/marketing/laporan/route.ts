import { isReadOnlyUser } from "@/lib/auth/capabilities";
import { fullMarketingAccess, fullMarketingMutationAccess } from "@/lib/auth/rbac";
import { currentUser } from "@/lib/auth/role";
import { chatReturnUrl, reportRefreshReturnUrl, sameOrigin } from "@/lib/marketing/ads-report";
import { HTML_HEADERS, importWaBookings, weeklyReportPage } from "@/lib/marketing/web";
import { runUnifiedDataSync, type UnifiedSyncOutcome } from "@/lib/sync/unified-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const ERROR_HEADERS = {
  "content-type": "text/plain; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
};

export interface MarketingLaporanRouteDeps {
  checkGetAccess?: typeof fullMarketingAccess;
  checkPostAccess?: typeof fullMarketingMutationAccess;
  getUser?: typeof currentUser;
  renderWeeklyReport?: typeof weeklyReportPage;
  importBookings?: typeof importWaBookings;
  runSyncAll?: (params: { propertyId: string; actorUsername: string; scope: "all" }) => Promise<UnifiedSyncOutcome>;
}

export function createMarketingLaporanHandlers(deps: MarketingLaporanRouteDeps = {}) {
  const checkGetAccess = deps.checkGetAccess ?? fullMarketingAccess;
  const checkPostAccess = deps.checkPostAccess ?? fullMarketingMutationAccess;
  const getUser = deps.getUser ?? currentUser;
  const renderWeeklyReport = deps.renderWeeklyReport ?? weeklyReportPage;
  const importBookings = deps.importBookings ?? importWaBookings;
  const runSyncAll = deps.runSyncAll ?? runUnifiedDataSync;

  return {
    /** Google Ads report, print-ready: ?mode=minggu|bulan|bebas, since/until (A), since2/until2 (B), bulan=YYYY-MM. */
    async GET(request: Request) {
      const refused = await checkGetAccess();
      if (refused) return refused;
      const me = await getUser();
      const readOnly = isReadOnlyUser(me?.username);
      const q = new URL(request.url).searchParams;
      try {
        return new Response(
          await renderWeeklyReport(
            Object.fromEntries(
              ["mode", "since", "until", "since2", "until2", "bulan", "bulan2", "pekan", "pekan2", "hari", "hari2", "refresh", "waError"].map((k) => [
                k,
                q.get(k) || undefined,
              ]),
            ),
            { readOnly },
          ),
          { headers: HTML_HEADERS },
        );
      } catch (error) {
        console.error("[marketing/laporan] Galat memuat Laporan Google Ads:", error);
        return new Response("Laporan Google Ads gagal dimuat. Coba ulangi beberapa saat lagi.", {
          status: 500,
          headers: ERROR_HEADERS,
        });
      }
    },

    /**
     * Menangani dua aksi mutasi same-origin:
     * 1) Tombol "Ambil ulang data" (`refresh=1` tanpa unggahan file) -> memicu sinkronisasi terpadu seluruh sumber
     *    (VHP Cloud 12 stream baca-saja, DML, Jadwal Marketing, Market Intelligence, TikTok Ads) lalu redirect 303 ke `?refresh=1`.
     * 2) Import file CS BOOKING BY WA (.xlsx) lalu kembali ke laporan yang sama.
     */
    async POST(request: Request) {
      const refused = await checkPostAccess();
      if (refused) return refused;
      if (!sameOrigin(request)) {
        return new Response("Permintaan ditolak. Buka halaman Marketing lalu isi lagi.", {
          status: 403,
          headers: ERROR_HEADERS,
        });
      }
      const redirect303 = (location: string) =>
        new Response(null, {
          status: 303,
          headers: {
            location,
            "cache-control": "no-store",
            "x-robots-tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
          },
        });
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        return redirect303(`/marketing/laporan?waError=${encodeURIComponent("Data unggahan tidak valid. Pilih ulang file BOOKING BY WA.xlsx.")}`);
      }

      const bookingEntry = form.get("booking");
      const hasBookingUpload = bookingEntry instanceof File && bookingEntry.size > 0;
      if (form.get("refresh") === "1" && !hasBookingUpload) {
        const me = await getUser().catch(() => null);
        const propertyId =
          me?.propertyId ?? process.env.MARKETING_PROPERTY_ID?.trim() ?? process.env.SHEETS_PROPERTY_ID?.trim() ?? null;
        if (propertyId && me?.username?.trim()) {
          try {
            await runSyncAll({
              propertyId,
              actorUsername: me.username.trim().toLowerCase(),
              scope: "all",
            });
          } catch (error) {
            console.error(
              "[marketing/laporan] Galat sinkronisasi terpadu saat Ambil ulang data:",
              error instanceof Error ? error.message : String(error),
            );
          }
        }
        return redirect303(reportRefreshReturnUrl(form));
      }

      const problem = await importBookings(form);
      if (problem) return redirect303(chatReturnUrl(form, { waError: problem }));
      return redirect303(chatReturnUrl(form));
    },
  };
}

const handlers = createMarketingLaporanHandlers();
export const GET = handlers.GET;
export const POST = handlers.POST;
