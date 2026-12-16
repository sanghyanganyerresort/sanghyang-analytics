"use client";

import { ArrowLeft, Printer } from "lucide-react";

export function PrintToolbar({ backHref, title }: { backHref: string; title: string }) {
  return (
    <div className="mx-auto mb-4 flex w-full max-w-[210mm] flex-wrap items-center justify-between gap-3 print:hidden">
      <a
        href={backHref}
        className="inline-flex min-h-11 items-center gap-2 rounded-full border border-cream-300 bg-white px-4 text-sm font-semibold text-navy-700 hover:bg-cream-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        Kembali
      </a>
      <p className="text-sm font-medium text-navy-700">{title}</p>
      <button
        type="button"
        onClick={() => window.print()}
        className="skeuo-pill-dark inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold hover:brightness-110"
      >
        <Printer className="h-4 w-4" aria-hidden />
        Cetak
      </button>
    </div>
  );
}
