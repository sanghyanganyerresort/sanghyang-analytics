import { isDashboardOnlyUser, isDataSheetsOnlyUser, isStrictDataSheetsOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { reportPeriods } from "@/lib/marketing/ads-report";
import { resortReportPage } from "@/lib/resort/resort-data";

export const dynamic = "force-dynamic";

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "private, no-store",
  // Shown in an iframe of the Sanghyang Analytics Laporan Resort page: only this app itself may frame it.
  "content-security-policy": "frame-ancestors 'self'; form-action 'self'",
  "x-frame-options": "SAMEORIGIN",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
};

const ERROR_HEADERS = {
  "content-type": "text/plain; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
};

/** Laporan Resort, print-ready: ?mode=bulan|minggu|hari|bebas and the same dates as the Google Ads report. */
export async function GET(request: Request) {
  const me = await currentUser();
  if (!me) return new Response("Silakan login.", { status: 401, headers: ERROR_HEADERS });
  if (isDataSheetsOnlyUser(me.username) || isStrictDataSheetsOnlyUser(me.username) || isDashboardOnlyUser(me.username)) {
    return new Response("Anda tidak memiliki izin untuk mengakses fitur ini.", { status: 403, headers: ERROR_HEADERS });
  }
  const q = new URL(request.url).searchParams;
  const query = Object.fromEntries(
    ["mode", "since", "until", "since2", "until2", "bulan", "bulan2", "pekan", "pekan2", "hari", "hari2"].map((k) => [
      k,
      q.get(k) || undefined,
    ]),
  );
  try {
    reportPeriods({ ...query, mode: query.mode || "bulan" });
  } catch (error) {
    return new Response(`Parameter periode tidak valid: ${(error as Error).message}`, {
      status: 400,
      headers: ERROR_HEADERS,
    });
  }
  try {
    return new Response(await resortReportPage(query), { headers: HEADERS });
  } catch (error) {
    console.error("[laporan-resort/lihat] Galat memuat Laporan Resort:", error);
    return new Response("Laporan Resort gagal dimuat. Coba ulangi beberapa saat lagi.", {
      status: 500,
      headers: ERROR_HEADERS,
    });
  }
}
