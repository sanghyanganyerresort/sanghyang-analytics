import { canExportMarkedVhpReport } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { pdfContentDisposition } from "@/lib/meeting-report/download-name";
import { renderMarkedVhpPdf } from "@/lib/vhp-report/build-pdf";
import { isValidIsoDate, loadMarkedVhpReportInput } from "@/lib/vhp-report/data-loader";
import { formatPeriodShort } from "@/lib/vhp-report/render-html";

export const maxDuration = 60; // Batas eksekusi Vercel Hobby

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const MAX_RANGE_DAYS = 366;

function daysInclusive(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
}

/**
 * Mengunduh paket lengkap Marked VHP Report PDF (99 laporan lintas 14 modul e1-VHP Pro)
 * sesuai rentang tanggal custom (`startDate..endDate`).
 *
 * Keamanan ketat:
 * - Hanya akun Dashboard P&L eksekutif (Direksi/Owner) serta akun akses penuh (farras) yang diizinkan (401/403 fail-closed);
 *   GM memakai Dashboard operasional identik dengan awi sehingga tidak mengakses ekspor PDF Marked VHP.
 * - Membaca arsip privat `vhp_report_*` secara server-side (`service_role`), tanpa menyentuh VHP Cloud.
 */
export async function GET(req: Request) {
  const me = await currentUser();
  if (!me?.propertyId) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE_HEADERS });
  }
  if (!canExportMarkedVhpReport(me.username)) {
    return Response.json(
      { ok: false, error: "Anda tidak memiliki izin untuk mengunduh Marked VHP Report PDF." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const url = new URL(req.url);
  const startDate = (url.searchParams.get("startDate") ?? "").trim();
  const endDate = (url.searchParams.get("endDate") ?? "").trim();

  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
    return Response.json(
      { ok: false, error: "Parameter startDate dan endDate wajib berformat YYYY-MM-DD yang valid." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  if (endDate < startDate) {
    return Response.json(
      { ok: false, error: "Tanggal akhir (endDate) tidak boleh lebih awal dari tanggal awal (startDate)." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  const spanDays = daysInclusive(startDate, endDate);
  if (spanDays > MAX_RANGE_DAYS) {
    return Response.json(
      { ok: false, error: `Rentang periode maksimal ${MAX_RANGE_DAYS} hari.` },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const input = await loadMarkedVhpReportInput(me.propertyId, startDate, endDate);
    const rendered = await renderMarkedVhpPdf(input);
    const periodTag = formatPeriodShort(startDate, endDate).replace(/\//g, "-").replace(/\s+/g, " ");
    const fileName = `VHP Report ${periodTag}.pdf`;

    return new Response(rendered.pdf as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": pdfContentDisposition(fileName),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
      },
    });
  } catch (error) {
    console.error(
      "[export-vhp-pdf] Gagal merender Marked VHP Report PDF:",
      error instanceof Error ? error.message : String(error),
    );
    return Response.json(
      { ok: false, error: "Gagal membuat laporan Marked VHP Report PDF." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
