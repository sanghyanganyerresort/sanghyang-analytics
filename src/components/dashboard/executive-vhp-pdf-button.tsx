"use client";

import { useState } from "react";
import { FileDown, Loader2 } from "lucide-react";

function parseDownloadFilename(contentDisposition: string | null, fallback: string): string {
  if (!contentDisposition) return fallback;
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/i.exec(contentDisposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      // Abaikan encoding rusak, lanjut ke filename="..."
    }
  }
  const plainMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i.exec(contentDisposition);
  const candidate = (plainMatch?.[1] ?? plainMatch?.[2] ?? "").trim();
  return candidate || fallback;
}

/**
 * Tombol "Unduh laporan" khusus akun GM dan Direksi:
 * mengunduh langsung berkas PDF Marked VHP Report (99 entri, 14 modul) dari server
 * sesuai rentang tanggal custom (`startDate..endDate`) yang sedang aktif.
 */
export function ExecutiveVhpPdfButton({ startDate, endDate }: { startDate: string; endDate: string }) {
  const periodKey = `${startDate}|${endDate}`;
  const [loading, setLoading] = useState(false);
  const [errorState, setErrorState] = useState<{ periodKey: string; message: string } | null>(null);
  const errorMsg = errorState && errorState.periodKey === periodKey ? errorState.message : null;

  async function handleDownload() {
    if (loading) return;
    setLoading(true);
    setErrorState(null);
    try {
      const qs = new URLSearchParams({ startDate, endDate });
      const res = await fetch(`/api/dashboard/export-vhp-pdf?${qs.toString()}`, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!res.ok) {
        let message = `Gagal mengunduh PDF (HTTP ${res.status}).`;
        try {
          const data = (await res.json()) as { error?: unknown };
          if (typeof data.error === "string" && data.error.trim()) {
            message = data.error.trim();
          }
        } catch {
          // Respons bukan JSON
        }
        setErrorState({ periodKey, message });
        return;
      }

      const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
      if (!contentType.includes("application/pdf")) {
        setErrorState({ periodKey, message: "Server mengembalikan format tidak valid (bukan PDF)." });
        return;
      }

      const blob = await res.blob();
      if (blob.size === 0) {
        setErrorState({ periodKey, message: "Berkas PDF kosong. Silakan coba lagi." });
        return;
      }
      const fallbackName = `Marked VHP Report ${startDate} sd ${endDate}.pdf`;
      const filename = parseDownloadFilename(res.headers.get("content-disposition"), fallbackName);
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 5_000);
      }
    } catch (err) {
      setErrorState({
        periodKey,
        message: err instanceof Error ? err.message : "Koneksi terputus saat membuat laporan PDF.",
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative inline-flex flex-col items-end">
      <button
        type="button"
        onClick={handleDownload}
        disabled={loading}
        aria-busy={loading}
        title={`Unduh Marked VHP Report PDF (${startDate} s.d. ${endDate})`}
        className="skeuo-pill-light inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold hover:brightness-[1.02] disabled:cursor-wait disabled:opacity-70 print:hidden"
      >
        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
        {loading ? "Menyiapkan PDF..." : "Unduh laporan"}
      </button>
      {errorMsg && (
        <div
          role="alert"
          className="mt-1.5 max-w-xs rounded-xl border border-ember-400 bg-white px-3 py-1.5 text-xs font-medium text-ember-700 shadow-sm"
        >
          {errorMsg}
        </div>
      )}
    </div>
  );
}
