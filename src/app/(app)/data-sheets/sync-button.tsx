"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { dataPullQueueStatus, syncSheetsNow, type DataPullVhpSyncSnapshot } from "@/lib/actions/sheets";
import type { SourceSyncResult } from "@/lib/sheets/sync";
import {
  announceUnifiedRefreshEnded,
  evaluateVhpSyncPollStatus,
  MAX_POLL_TICKS,
  subscribeUnifiedRefreshEnded,
  VHP_POLL_INTERVAL_MS,
  type VhpSyncPollEvaluation,
} from "@/lib/sync/client-poll";
import { cn } from "@/lib/utils";

export { evaluateVhpSyncPollStatus, MAX_POLL_TICKS, VHP_POLL_INTERVAL_MS, type VhpSyncPollEvaluation };

type SyncPopoverRow = {
  source: string;
  label: string;
  status: SourceSyncResult["status"];
  message: string;
};

const STATUS_TEXT: Record<SourceSyncResult["status"], string> = {
  changed: "diperbarui",
  unchanged: "tidak berubah",
  error: "gagal",
  not_configured: "belum diatur",
};

const QUEUE_POLL_INTERVAL_MS = 4000;
/** Kunci tarikan dianggap macet sesudah 240 detik (0122), jadi menunggu sedikit lebih lama dari itu sudah cukup. */
const MAX_QUEUE_TICKS = 75;
const MAX_QUEUE_RETRIES = 3;

function mapUnifiedStatusToPopoverStatus(status: string): SourceSyncResult["status"] {
  if (status === "error") return "error";
  if (status === "not_configured") return "not_configured";
  if (status === "completed" || status === "queued" || status === "in_progress") return "changed";
  return "unchanged";
}

/**
 * Langkah berikut bagi akun yang mengantre: tunggu selama tarikan lain berjalan; bila kunci sudah lepas dan antrean
 * sudah dilayani tarikan itu, muat ulang; bila kunci lepas tetapi antrean masih tercatat (tarikan lain gagal atau
 * batas putarannya habis), tekan ulang sendiri.
 */
export function nextQueueStep(status: { running: boolean; pending: boolean }): "wait" | "served" | "retry" {
  if (status.running) return "wait";
  return status.pending ? "retry" : "served";
}

export type ServedVhpFollowUp =
  | { action: "poll_vhp"; activeRunId: number | null; beforeRunId: number | null; baselineSyncAt: string | null }
  | { action: "refresh_now" };

/**
 * Menentukan tindak lanjut setelah antrean `data_pull_queue` dinyatakan terlayani oleh tarikan akun lain:
 * - Jika workflow VHP Cloud di latar masih berjalan/mengantre (`status !== "completed"`), lanjutkan polling `activeRunId`.
 * - Jika GitHub Actions belum mengindeks run yang baru saja di-dispatch (`lastVhpSync` dari `data_pull_queue`),
 *   lanjutkan polling dengan `beforeRunId`/`runId` agar akun antrean tidak menyegarkan halaman dengan stok lama.
 */
export function resolveServedVhpFollowUp(
  data: {
    ok?: boolean;
    lastSyncedAt?: string | null;
    workflowRun?: { id?: number; status?: string; conclusion?: string | null } | null;
  } | null,
  lastVhpSync?: DataPullVhpSyncSnapshot | null,
): ServedVhpFollowUp {
  const wf = data?.ok ? data.workflowRun : null;
  if (wf && typeof wf.id === "number" && wf.status && wf.status !== "completed") {
    return {
      action: "poll_vhp",
      activeRunId: wf.id,
      beforeRunId: null,
      baselineSyncAt: data?.lastSyncedAt ?? null,
    };
  }

  if (lastVhpSync && (lastVhpSync.state === "queued" || lastVhpSync.state === "in_progress")) {
    const baselineSyncAt = lastVhpSync.beforeLastSyncedAt ?? data?.lastSyncedAt ?? null;
    if (typeof lastVhpSync.runId === "number") {
      if (wf && typeof wf.id === "number" && wf.id >= lastVhpSync.runId && wf.status === "completed") {
        return { action: "refresh_now" };
      }
      return {
        action: "poll_vhp",
        activeRunId: lastVhpSync.runId,
        beforeRunId: null,
        baselineSyncAt,
      };
    }
    if (typeof lastVhpSync.beforeRunId === "number") {
      if (wf && typeof wf.id === "number" && wf.id > lastVhpSync.beforeRunId && wf.status === "completed") {
        return { action: "refresh_now" };
      }
      return {
        action: "poll_vhp",
        activeRunId: null,
        beforeRunId: lastVhpSync.beforeRunId,
        baselineSyncAt,
      };
    }
    const syncAdvanced = Boolean(
      data?.ok && data.lastSyncedAt && lastVhpSync.beforeLastSyncedAt && data.lastSyncedAt !== lastVhpSync.beforeLastSyncedAt,
    );
    if ((wf && wf.status === "completed") || syncAdvanced) {
      return { action: "refresh_now" };
    }
    return {
      action: "poll_vhp",
      activeRunId: null,
      beforeRunId: null,
      baselineSyncAt,
    };
  }

  return { action: "refresh_now" };
}

export function SyncButton({ enableCompanionSync = true }: { enableCompanionSync?: boolean } = {}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [results, setResults] = useState<SyncPopoverRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vhpPolling, setVhpPolling] = useState(false);
  const [companionPending, setCompanionPending] = useState(false);
  const [queuedBehind, setQueuedBehind] = useState<string | null | false>(false);
  const waiting = queuedBehind !== false;
  const [notice, setNotice] = useState<string | null>(null);
  const [pollContext, setPollContext] = useState<{
    baselineSyncAt: string | null;
    beforeRunId: number | null;
    activeRunId: number | null;
  }>({ baselineSyncAt: null, beforeRunId: null, activeRunId: null });
  const wrapRef = useRef<HTMLDivElement>(null);
  const resultsOpenRef = useRef(false);
  const busyRef = useRef(false);
  const selfAnnouncedRef = useRef(false);
  useEffect(() => {
    resultsOpenRef.current = Boolean(results);
  }, [results]);
  useEffect(() => {
    busyRef.current = pending || vhpPolling || waiting || companionPending;
  }, [pending, vhpPolling, waiting, companionPending]);
  useEffect(() => {
    return subscribeUnifiedRefreshEnded(() => {
      if (selfAnnouncedRef.current) {
        selfAnnouncedRef.current = false;
        return;
      }
      if (busyRef.current) return;
      router.refresh();
    });
  }, [router]);
  const hasPopover = Boolean(error || results || waiting || notice);

  function closePopover() {
    resultsOpenRef.current = false;
    setResults(null);
    setError(null);
    setNotice(null);
  }

  useEffect(() => {
    if (!hasPopover) return;
    // Menutup popover hanya menyembunyikan kartu status; polling VHP Cloud di latar tetap berjalan hingga selesai.
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        closePopover();
      }
    }
    function onClickOutside(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        closePopover();
      }
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClickOutside);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClickOutside);
    };
  }, [hasPopover]);

  useEffect(() => {
    if (!vhpPolling) return;
    let cancelled = false;
    let inFlight = false;
    let ticks = 0;

    const timer = setInterval(async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      ticks += 1;
      try {
        const resp = await fetch("/api/data-sheets/vhp-sync", { cache: "no-store" });
        if (cancelled) return;
        if (resp.ok) {
          const data = (await resp.json()) as {
            ok?: boolean;
            lastSyncedAt?: string | null;
            workflowRun?: { id?: number; status?: string; conclusion?: string | null } | null;
          };
          if (cancelled) return;
          if (data.ok) {
            const evalRes = evaluateVhpSyncPollStatus({
              baselineSyncAt: pollContext.baselineSyncAt,
              beforeRunId: pollContext.beforeRunId,
              activeRunId: pollContext.activeRunId,
              lastSyncedAt: data.lastSyncedAt,
              workflowRun: data.workflowRun,
            });
            if (evalRes.done) {
              if (evalRes.ok) {
                await fetch("/api/data-sheets/vhp-sync?revalidate=1", { cache: "no-store" }).catch(() => undefined);
              }
              if (cancelled) return;
              setVhpPolling(false);
              clearInterval(timer);
              const doneMessage = evalRes.ok
                ? "Sinkronisasi VHP Cloud selesai; data terbaru dimuat ke halaman."
                : `Sinkronisasi VHP Cloud berakhir dengan status ${evalRes.conclusion ?? "gagal"}.`;
              if (resultsOpenRef.current) {
                setResults((prev) =>
                  prev
                    ? prev.map((r) =>
                        r.source === "vhp_cloud"
                          ? {
                              ...r,
                              status: evalRes.ok ? "changed" : "error",
                              message: doneMessage,
                            }
                          : r,
                      )
                    : prev,
                );
              } else if (evalRes.ok) {
                setNotice(doneMessage);
              } else {
                setError(doneMessage);
              }
              if (evalRes.ok) {
                selfAnnouncedRef.current = true;
                announceUnifiedRefreshEnded();
                router.refresh();
              }
              return;
            }
          }
        }
      } catch {
        // Biarkan poll berikutnya mencoba ulang sampai batas MAX_POLL_TICKS.
      } finally {
        inFlight = false;
      }
      if (ticks >= MAX_POLL_TICKS && !cancelled) {
        setVhpPolling(false);
        clearInterval(timer);
        const timeoutMessage = "Penarikan VHP Cloud masih berjalan di latar; muat ulang halaman beberapa saat lagi.";
        if (resultsOpenRef.current) {
          setResults((prev) =>
            prev
              ? prev.map((r) =>
                  r.source === "vhp_cloud"
                    ? {
                        ...r,
                        status: "unchanged",
                        message: timeoutMessage,
                      }
                    : r,
                )
              : prev,
          );
        } else {
          setNotice(timeoutMessage);
        }
      }
    }, VHP_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [vhpPolling, pollContext, router]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** Menarik sumber pendamping (Jadwal Marketing, Data Pasar, TikTok Ads) dan melapor jujur meski popover sudah ditutup. */
  function triggerCompanionSync(bgActive: boolean) {
    if (!enableCompanionSync || typeof window === "undefined") return;
    setCompanionPending(true);
    void fetch("/api/sync/all", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: "companion" }),
      cache: "no-store",
    })
      .then(async (compRes) => {
        const body = (await compRes.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
          sources?: Array<{ source: string; label: string; status: string; message: string }>;
        } | null;
        if (body?.sources?.length) {
          return body.sources.map((s): SyncPopoverRow => ({
            source: s.source,
            label: s.label,
            status: mapUnifiedStatusToPopoverStatus(s.status),
            message: s.message,
          }));
        }
        if (!compRes.ok || body?.ok === false) {
          return [
            {
              source: "unified_companion",
              label: "Jadwal Marketing & Data Pasar",
              status: "error",
              message: body?.error ?? `Gagal menyinkronkan sumber pendamping (HTTP ${compRes.status}).`,
            },
          ] satisfies SyncPopoverRow[];
        }
        return [] as SyncPopoverRow[];
      })
      .catch((err: unknown): SyncPopoverRow[] => [
        {
          source: "unified_companion",
          label: "Jadwal Marketing & Data Pasar",
          status: "error",
          message:
            err instanceof Error
              ? err.message
              : "Koneksi terputus saat menyinkronkan Jadwal Marketing & Data Pasar.",
        },
      ])
      .then((extraRows) => {
        if (!mountedRef.current) return;
        setCompanionPending(false);
        if (extraRows.length === 0) return;
        const failedRows = extraRows.filter((r) => r.status === "error");
        if (resultsOpenRef.current) {
          setResults((prev) => {
            if (!prev) return prev;
            const seen = new Set(prev.map((r) => r.source));
            return [...prev, ...extraRows.filter((r) => !seen.has(r.source))];
          });
        } else if (failedRows.length > 0) {
          // ZERO-FALLBACK: jika popover sudah ditutup sebelum sumber pendamping selesai dan terjadi galat, tampilkan jujur.
          setError(failedRows.map((r) => `${r.label}: ${r.message}`).join(" · "));
        }
        if (!bgActive) {
          selfAnnouncedRef.current = true;
          announceUnifiedRefreshEnded();
        }
      });
  }

  /** Menunggu tarikan akun lain selesai, lalu memuat ulang atau menekan ulang sendiri (lihat nextQueueStep). */
  async function waitInQueue(runningBy: string | null, retryDepth = 0) {
    setQueuedBehind(runningBy);
    for (let tick = 0; tick < MAX_QUEUE_TICKS; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, QUEUE_POLL_INTERVAL_MS));
      if (!mountedRef.current) return;
      let res: Awaited<ReturnType<typeof dataPullQueueStatus>>;
      try {
        res = await dataPullQueueStatus();
      } catch {
        continue;
      }
      if (!mountedRef.current) return;
      if (!res.ok) {
        setQueuedBehind(false);
        setError(res.error);
        return;
      }
      const step = nextQueueStep(res.status);
      if (step === "wait") {
        if (res.status.runningBy) setQueuedBehind(res.status.runningBy);
        continue;
      }
      setQueuedBehind(false);
      if (step === "served") {
        let vhpData: {
          ok?: boolean;
          lastSyncedAt?: string | null;
          workflowRun?: { id?: number; status?: string; conclusion?: string | null } | null;
        } | null = null;
        try {
          const resp = await fetch("/api/data-sheets/vhp-sync", { cache: "no-store" });
          if (resp.ok) vhpData = (await resp.json()) as typeof vhpData;
        } catch {
          // Abaikan galat sementara dan lanjutkan refresh halaman.
        }
        if (!mountedRef.current) return;
        const followUp = resolveServedVhpFollowUp(vhpData, res.status.lastVhpSync);
        if (followUp.action === "poll_vhp") {
          setResults([
            {
              source: "vhp_cloud",
              label: "Stok & Transaksi VHP Cloud",
              status: "changed",
              message: "Antrean tarikan selesai; menunggu sinkronisasi VHP Cloud di latar selesai…",
            },
          ]);
          setPollContext({
            baselineSyncAt: followUp.baselineSyncAt,
            beforeRunId: followUp.beforeRunId,
            activeRunId: followUp.activeRunId,
          });
          setVhpPolling(true);
          triggerCompanionSync(true);
        } else {
          await fetch("/api/data-sheets/vhp-sync?revalidate=1", { cache: "no-store" }).catch(() => undefined);
          if (!mountedRef.current) return;
          setNotice("Tarikan dari akun lain sudah ikut menarik data untuk Anda. Halaman dimuat ulang dengan data terbaru.");
          selfAnnouncedRef.current = true;
          announceUnifiedRefreshEnded();
          router.refresh();
          triggerCompanionSync(false);
        }
      } else if (retryDepth >= MAX_QUEUE_RETRIES) {
        setError("Tarikan antrean gagal beberapa kali. Muat ulang halaman, lalu tekan Tarik Data Sekarang lagi.");
      } else {
        runPull(retryDepth + 1);
      }
      return;
    }
    setQueuedBehind(false);
    setError("Antrean terlalu lama. Muat ulang halaman, lalu tekan Tarik Data Sekarang lagi.");
  }

  function onClick() {
    if (pending || vhpPolling || waiting || companionPending) return;
    runPull(0);
  }

  function runPull(retryDepth = 0) {
    setError(null);
    setNotice(null);
    setVhpPolling(false);
    startTransition(async () => {
      try {
        const res = await syncSheetsNow();
        if (res.ok && res.queued) {
          resultsOpenRef.current = false;
          setResults(null);
          void waitInQueue(res.runningBy, retryDepth);
        } else if (res.ok) {
          setError(null);
          resultsOpenRef.current = true;
          setResults(res.results);
          const bgActive = res.vhpSync?.state === "queued" || res.vhpSync?.state === "in_progress";
          if (bgActive) {
            setPollContext({
              baselineSyncAt: res.vhpSync?.beforeLastSyncedAt ?? null,
              beforeRunId: res.vhpSync?.beforeRunId ?? null,
              activeRunId: res.vhpSync?.runId ?? null,
            });
            setVhpPolling(true);
          } else {
            selfAnnouncedRef.current = true;
            announceUnifiedRefreshEnded();
            router.refresh();
          }
          // Sinkronkan juga sumber pendamping (Jadwal Marketing promo sosmed, Data Pasar 6 outlet & Knowledge Graph,
          // dan TikTok Ads API bila terpasang) agar seluruh aplikasi ikut segar dari tombol /data-sheets.
          triggerCompanionSync(bgActive);
        } else {
          setResults(null);
          setError(res.error);
        }
      } catch (err) {
        setResults(null);
        setError(err instanceof Error ? err.message : "Gagal menghubungi server saat menarik data.");
      }
    });
  }

  const busy = pending || vhpPolling || waiting || companionPending;

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={onClick}
        disabled={busy}
        className="inline-flex min-h-11 items-center gap-2 rounded-full bg-navy-700 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60"
      >
        <RefreshCw className={cn("h-4 w-4", busy && "animate-spin")} aria-hidden />
        <span className="hidden sm:inline">
          {pending
            ? "Menarik data… (±20 detik)"
            : waiting
              ? "Menunggu antrean…"
              : vhpPolling
                ? "Menarik VHP Cloud…"
                : companionPending
                  ? "Menyinkronkan sumber lain…"
                  : "Tarik Data Sekarang"}
        </span>
        <span className="sr-only sm:hidden">
          {pending || vhpPolling || companionPending ? "Menarik data" : waiting ? "Menunggu antrean" : "Tarik Data Sekarang"}
        </span>
      </button>
      {/* Results open under the button so the top bar keeps its height. */}
      <div aria-live="polite">
        {hasPopover && (
          <div className="max-sm:fixed max-sm:left-3 max-sm:right-3 max-sm:top-20 max-sm:w-auto sm:absolute sm:right-0 sm:w-[min(92vw,26rem)] z-40 mt-2 max-h-[75vh] max-sm:max-h-[min(75dvh,calc(100dvh-6.5rem))] overflow-y-auto space-y-1 rounded-2xl border border-slate-200 bg-white p-4 text-sm shadow-xl">
            {error && <p className="text-rose-700">{error}</p>}
            {notice && <p className="text-slate-600">{notice}</p>}
            {waiting && (
              <p className="text-slate-600">
                Sedang ada tarikan data{queuedBehind ? ` oleh ${queuedBehind}` : " dari akun lain"}. Permintaan Anda
                masuk antrean dan ditarik otomatis sesudahnya; halaman ini tidak perlu ditutup.
              </p>
            )}
            {results?.map((r) => (
              <p key={r.source} className={r.status === "error" ? "text-rose-700" : "text-slate-600"}>
                <span className="font-semibold">{r.label}</span>: {STATUS_TEXT[r.status]} · {r.message}
              </p>
            ))}
            {!waiting && (
              <button
                type="button"
                onClick={closePopover}
                className="mt-2 rounded-lg px-3 py-1.5 text-sm font-semibold text-navy-800 hover:bg-slate-100"
              >
                Tutup
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
