import { isRefreshEnded, REFRESH_CHANNEL, type RefreshEnded } from "@/lib/marketing/refresh-follow";

/** Nama CustomEvent lokal dalam tab yang sama sebagai pendamping BroadcastChannel (bekerja meski BroadcastChannel diblokir). */
export const UNIFIED_REFRESH_WINDOW_EVENT = "sanghyang:refresh-ended";

/** Jeda polling status workflow VHP Cloud di latar (10 dtk agar ramah kuota GitHub Actions API & Vercel). */
export const VHP_POLL_INTERVAL_MS = 10_000;
/** 210 * 10 dtk = 35 menit: cukup menampung tarikan penuh 12 stream + rekonsiliasi bulan lalu di GitHub Actions (18–24 mnt) beserta antrean. */
export const MAX_POLL_TICKS = 210;

export interface VhpSyncPollEvaluation {
  done: boolean;
  ok: boolean;
  conclusion: string | null;
}

export interface VhpWorkflowRunSummary {
  id?: number;
  status?: string;
  conclusion?: string | null;
}

/**
 * Menentukan apakah polling sinkronisasi VHP Cloud sudah benar-benar selesai:
 * - Menolak run lama yang sudah completed sebelum dispatch baru (`id === beforeRunId`).
 * - Tetap menunggu selama run target masih `queued` / `in_progress` walau POST pertama sudah memajukan `lastSyncedAt`.
 * - Jika GitHub Actions API tidak mengembalikan status run (`workflowRun === null`), jatuh balik ke perubahan `lastSyncedAt` DB.
 */
export function evaluateVhpSyncPollStatus(params: {
  baselineSyncAt: string | null;
  beforeRunId: number | null;
  activeRunId: number | null;
  lastSyncedAt: string | null | undefined;
  workflowRun: VhpWorkflowRunSummary | null | undefined;
}): VhpSyncPollEvaluation {
  const { baselineSyncAt, beforeRunId, activeRunId, lastSyncedAt, workflowRun } = params;
  const advancedSync = Boolean(lastSyncedAt && lastSyncedAt !== baselineSyncAt);

  if (workflowRun && typeof workflowRun.id === "number") {
    if (activeRunId !== null) {
      if (workflowRun.id < activeRunId) {
        return { done: false, ok: false, conclusion: null };
      }
      if (workflowRun.status === "completed") {
        const conclusion = workflowRun.conclusion ?? null;
        return { done: true, ok: conclusion === "success", conclusion };
      }
      return { done: false, ok: false, conclusion: null };
    }

    if (beforeRunId !== null && workflowRun.id === beforeRunId) {
      return { done: false, ok: false, conclusion: null };
    }

    if (workflowRun.status === "completed") {
      const conclusion = workflowRun.conclusion ?? null;
      return { done: true, ok: conclusion === "success", conclusion };
    }
    return { done: false, ok: false, conclusion: null };
  }

  if (advancedSync) {
    return { done: true, ok: true, conclusion: null };
  }
  return { done: false, ok: false, conclusion: null };
}

/**
 * Mengirim sinyal selesai ke seluruh tab terbuka (`/data-sheets`, `/jadwal-marketing`, `/marketing`, `/knowledge-graph`)
 * melalui BroadcastChannel DAN CustomEvent same-tab agar seluruh layar otomatis memuat data terbaru.
 */
export function announceUnifiedRefreshEnded(opts?: {
  startedAt?: string;
  failed?: boolean;
  lost?: boolean;
}): void {
  const nowIso = new Date().toISOString();
  const payload: RefreshEnded = {
    type: "pembaruan-berakhir",
    startedAt: opts?.startedAt ?? nowIso,
    finishedAt: nowIso,
    failed: opts?.failed ?? false,
    lost: opts?.lost ?? false,
  };
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(REFRESH_CHANNEL);
      channel.postMessage(payload);
      channel.close();
    } catch {
      // Abaikan jika peramban memblokir BroadcastChannel di mode privat ketat.
    }
  }
  if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent<RefreshEnded>(UNIFIED_REFRESH_WINDOW_EVENT, { detail: payload }));
    } catch {
      // Abaikan jika lingkungan headless tidak mendukung dispatchEvent.
    }
  }
}

/**
 * Berlangganan sinyal selesai pembaruan lintas tab (BroadcastChannel) dan satu tab (CustomEvent)
 * dengan deduplikasi `startedAt` agar satu siklus selesai tidak memicu muat ulang ganda.
 */
export function subscribeUnifiedRefreshEnded(onEnded: (ended: RefreshEnded) => void): () => void {
  const seen = new Set<string>();
  const deliver = (raw: unknown) => {
    if (!isRefreshEnded(raw)) return;
    if (seen.has(raw.startedAt)) return;
    seen.add(raw.startedAt);
    // Jaga agar Set tidak tumbuh tanpa batas pada tab yang terbuka berhari-hari.
    if (seen.size > 100) {
      const first = seen.values().next().value;
      if (first !== undefined) seen.delete(first);
    }
    onEnded(raw);
  };

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(REFRESH_CHANNEL);
      channel.onmessage = (message: MessageEvent<unknown>) => deliver(message.data);
    } catch {
      channel = null;
    }
  }

  const onWindowEvent = (event: Event) => {
    deliver((event as CustomEvent<unknown>).detail);
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener(UNIFIED_REFRESH_WINDOW_EVENT, onWindowEvent);
  }

  return () => {
    channel?.close();
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener(UNIFIED_REFRESH_WINDOW_EVENT, onWindowEvent);
    }
  };
}

export interface UnifiedSyncPollContext {
  baselineSyncAt: string | null;
  beforeRunId: number | null;
  activeRunId: number | null;
}

export interface UnifiedSyncStatusResponse {
  ok?: boolean;
  vhp?: {
    lastSyncedAt?: string | null;
    workflowRun?: VhpWorkflowRunSummary | null;
  } | null;
  /** Kompatibilitas respons datar (`/api/data-sheets/vhp-sync`). */
  lastSyncedAt?: string | null;
  workflowRun?: VhpWorkflowRunSummary | null;
}

/** Mengekstrak status VHP dari respons `/api/sync/all` maupun `/api/data-sheets/vhp-sync`. */
export function extractVhpPollFields(data: UnifiedSyncStatusResponse | null | undefined): {
  lastSyncedAt: string | null;
  workflowRun: VhpWorkflowRunSummary | null;
} {
  if (!data?.ok) return { lastSyncedAt: null, workflowRun: null };
  if (data.vhp) {
    return {
      lastSyncedAt: data.vhp.lastSyncedAt ?? null,
      workflowRun: data.vhp.workflowRun ?? null,
    };
  }
  return {
    lastSyncedAt: data.lastSyncedAt ?? null,
    workflowRun: data.workflowRun ?? null,
  };
}

/**
 * Menjalankan polling latar status VHP Cloud terhadap `/api/sync/all` (atau endpoint status kompatibel)
 * hingga seluruh 12 stream selesai atau mencapai batas MAX_POLL_TICKS (35 menit).
 * Mengembalikan fungsi pembatalan untuk dipanggil saat unmount atau penarikan baru.
 */
export function startVhpBackgroundPolling(params: {
  endpoint?: string;
  context: UnifiedSyncPollContext;
  intervalMs?: number;
  maxTicks?: number;
  onDone: (result: { ok: boolean; conclusion: string | null; timedOut: boolean }) => void;
}): () => void {
  const endpoint = params.endpoint ?? "/api/sync/all";
  const intervalMs = params.intervalMs ?? VHP_POLL_INTERVAL_MS;
  const maxTicks = params.maxTicks ?? MAX_POLL_TICKS;
  let cancelled = false;
  let inFlight = false;
  let ticks = 0;

  const timer = setInterval(async () => {
    if (inFlight || cancelled) return;
    inFlight = true;
    ticks += 1;
    try {
      const resp = await fetch(endpoint, { cache: "no-store" });
      if (cancelled) return;
      if (resp.ok) {
        const json = (await resp.json().catch(() => null)) as UnifiedSyncStatusResponse | null;
        if (cancelled) return;
        if (json?.ok) {
          const fields = extractVhpPollFields(json);
          const evalRes = evaluateVhpSyncPollStatus({
            baselineSyncAt: params.context.baselineSyncAt,
            beforeRunId: params.context.beforeRunId,
            activeRunId: params.context.activeRunId,
            lastSyncedAt: fields.lastSyncedAt,
            workflowRun: fields.workflowRun,
          });
          if (evalRes.done) {
            if (evalRes.ok) {
              const sep = endpoint.includes("?") ? "&" : "?";
              await fetch(`${endpoint}${sep}revalidate=1`, { cache: "no-store" }).catch(() => undefined);
            }
            if (cancelled) return;
            clearInterval(timer);
            params.onDone({ ok: evalRes.ok, conclusion: evalRes.conclusion, timedOut: false });
            return;
          }
        }
      }
    } catch {
      // Biarkan tick berikutnya mencoba ulang hingga batas maxTicks.
    } finally {
      inFlight = false;
    }

    if (ticks >= maxTicks && !cancelled) {
      clearInterval(timer);
      params.onDone({ ok: false, conclusion: null, timedOut: true });
    }
  }, intervalMs);

  return () => {
    cancelled = true;
    clearInterval(timer);
  };
}
