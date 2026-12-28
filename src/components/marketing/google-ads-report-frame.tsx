"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { announceUnifiedRefreshEnded, subscribeUnifiedRefreshEnded } from "@/lib/sync/client-poll";

function withRefreshParam(src: string, tick: number): string {
  if (tick <= 0) return src;
  const sep = src.includes("?") ? "&" : "?";
  const hasRefresh = /(?:^|[?&])refresh=1(?:&|$)/.test(src);
  return hasRefresh ? src : `${src}${sep}refresh=1`;
}

/**
 * Pembungkus iframe laporan Google Ads (`/marketing/laporan`) agar otomatis memuat ulang
 * saat "Perbarui Semua Data" atau "Tarik Data Sekarang" selesai, serta menyegarkan saldo & tab lain
 * ketika pengguna menekan "Ambil ulang data" di dalam iframe.
 */
export function GoogleAdsReportFrame({ src, title }: { src: string; title: string }) {
  const router = useRouter();
  const [reloadTick, setReloadTick] = useState(0);
  const selfAnnouncedRef = useRef(false);
  const externalReloadPendingRef = useRef(false);

  useEffect(() => {
    return subscribeUnifiedRefreshEnded(() => {
      if (selfAnnouncedRef.current) {
        selfAnnouncedRef.current = false;
        return;
      }
      externalReloadPendingRef.current = true;
      setReloadTick((t) => t + 1);
    });
  }, []);

  const effectiveSrc = withRefreshParam(src, reloadTick);

  return (
    <iframe
      key={`${src}|${reloadTick}`}
      src={effectiveSrc}
      title={title}
      onLoad={(e) => {
        if (externalReloadPendingRef.current) {
          externalReloadPendingRef.current = false;
          return;
        }
        try {
          const search = e.currentTarget.contentWindow?.location.search ?? "";
          if (new URLSearchParams(search).get("refresh") === "1") {
            selfAnnouncedRef.current = true;
            announceUnifiedRefreshEnded();
            router.refresh();
          }
        } catch {
          // Abaikan bila peramban membatasi akses location iframe.
        }
      }}
      className="h-[calc(100vh-14rem)] min-h-[600px] w-full rounded-xl border border-cream-300 bg-white"
    />
  );
}
