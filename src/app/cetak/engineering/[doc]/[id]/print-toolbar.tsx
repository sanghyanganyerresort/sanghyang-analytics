"use client";

import { Printer } from "lucide-react";

export function PrintToolbar({ backHref, title }: { backHref: string; title: string }) {
  return (
    <div className="mx-auto mb-4 flex w-full max-w-[210mm] flex-wrap items-center justify-between gap-3 print:hidden">
      <a href={backHref} className="text-sm font-semibold text-navy-600 underline-offset-4 hover:underline">
        Kembali
      </a>
      <p className="text-sm text-navy-600">{title}</p>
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
