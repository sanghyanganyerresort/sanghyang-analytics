import "server-only";

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { getDatabaseTarget } from "@/lib/db";
import { getVhpCloudSyncOverview, type VhpCloudSyncOverview } from "./ingest";

const execFileAsync = promisify(execFile);

export const VHP_STREAM_WORKFLOW_FILE = "vhp-cloud-stream.yml";
/** Daftar penuh 12 stream VHP Cloud untuk tarikan tombol "Tarik Data Sekarang" di produksi (GitHub Actions, timeout 60 mnt). */
export const VHP_FULL_SYNC_STREAMS =
  "fo-turnover,pos-journal,fo-journal,receiving,occupancy,finance,pnl,report-archive,inventory-master,pos-recipes,inventory-transfers,inventory-audit";
/** Daftar 12 stream tarikan tombol "Tarik Data Sekarang" pada worker lokal (memakai report-archive-daily agar selesai < 180 dtk). */
export const VHP_MANUAL_SYNC_STREAMS =
  "fo-turnover,pos-journal,fo-journal,receiving,inventory-transfers,inventory-master,pos-recipes,occupancy,finance,pnl,report-archive-daily,inventory-audit";
/** Jeda singkat anti klik ganda khusus antar tarikan manual (`workflow_dispatch`); tidak pernah menahan tarikan pasca-cron terjadwal. */
export const MIN_SECONDS_BETWEEN_VHP_DISPATCH = 30;
/** Batas waktu worker lokal (di bawah lease data_pull_begin 240 dtk) agar tarikan penuh akhir bulan tidak putus dini. */
export const LOCAL_WORKER_TIMEOUT_MS = 220_000;
/** Jendela tenggang eventual consistency GitHub Actions agar putaran rerun dalam proses yang sama tidak mengirim dispatch ganda. */
export const RECENT_VHP_DISPATCH_GRACE_MS = 30_000;

export interface RecentVhpDispatchContext {
  beforeRunId: number | null;
  dispatchedAtMs: number;
  beforeLastSyncedAt: string | null;
}

export interface VhpWorkflowRunInfo {
  id: number;
  status: string;
  conclusion: string | null;
  event: string;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
}

export interface VhpSyncDispatchState {
  state: "completed" | "queued" | "in_progress" | "not_configured" | "error";
  workflowUrl?: string;
  beforeLastSyncedAt?: string | null;
  beforeRunId?: number | null;
  runId?: number;
}

export interface VhpCloudSyncTriggerOutcome {
  result: {
    source: "vhp_cloud";
    label: string;
    status: "changed" | "unchanged" | "error" | "not_configured";
    message: string;
  };
  vhpSync: VhpSyncDispatchState;
}

type Env = Record<string, string | undefined>;

function repoFromEnv(env: Env): string | undefined {
  return (
    env.GITHUB_REPO?.trim() ||
    (env.VERCEL_GIT_REPO_OWNER && env.VERCEL_GIT_REPO_SLUG
      ? `${env.VERCEL_GIT_REPO_OWNER}/${env.VERCEL_GIT_REPO_SLUG}`
      : undefined)
  );
}

function resolveLocalPythonBin(): string | null {
  const cwd = process.cwd();
  const venvPy = path.join(cwd, "vhp-linux", ".venv", "bin", "python");
  if (fs.existsSync(venvPy)) return venvPy;
  const candidates = ["/usr/bin/python3", "/usr/local/bin/python3"];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function defaultLocalWorkerAvailable(): boolean {
  const cwd = process.cwd();
  const pyBin = resolveLocalPythonBin();
  const jar = path.join(cwd, "vhp-linux", "runtime", "openedge", "o4glrt.jar");
  const script = path.join(cwd, "scripts", "ops", "vhp-cloud-sync-worker.py");
  return Boolean(pyBin) && fs.existsSync(jar) && fs.existsSync(script);
}

function resolveLoopbackIngestUrl(env: Env): string | null {
  const localExplicit = env.VHP_LOCAL_INGEST_URL?.trim();
  if (localExplicit) {
    try {
      const parsed = new URL(localExplicit);
      return ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname.toLowerCase()) ? parsed.toString() : null;
    } catch {
      return null;
    }
  }
  const explicit = env.VHP_VERCEL_INGEST_URL?.trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (["127.0.0.1", "localhost", "::1"].includes(parsed.hostname.toLowerCase())) {
        return parsed.toString();
      }
      // Abaikan URL remote (.env.local) saat database target lokal; lanjut ke NEXT_PUBLIC_APP_URL / 127.0.0.1.
    } catch {
      // Abaikan URL tidak sah dan gunakan URL loopback lokal.
    }
  }
  const base = env.NEXT_PUBLIC_APP_URL?.trim();
  if (base) {
    try {
      const parsed = new URL(base);
      if (["127.0.0.1", "localhost", "::1"].includes(parsed.hostname.toLowerCase())) {
        return `${parsed.origin}/api/ingest/vhp-cloud`;
      }
    } catch {
      // Abaikan URL non-loopback pada env pengembangan lokal; fallback aman ke port lokal.
    }
  }
  const port = env.PORT?.trim() || "3001";
  return `http://127.0.0.1:${port}/api/ingest/vhp-cloud`;
}

/** Merangkum stdout JSON worker sinkron VHP lokal menjadi kalimat status ringkas untuk tombol "Tarik Data Sekarang". */
export function formatLocalWorkerSyncSummary(stdout: string): string {
  const trimmed = stdout.trim();
  if (!trimmed) return "Data VHP Cloud berhasil ditarik ke aplikasi lokal.";
  try {
    const parsed = JSON.parse(trimmed) as {
      ok?: boolean;
      chunks?: Array<{ response?: { counts?: { auditNewItemsPulled?: number; auditOpeningUpdated?: number; transfersPosted?: number } } }>;
      results?: Array<{ response?: { counts?: { auditNewItemsPulled?: number; auditOpeningUpdated?: number; transfersPosted?: number } } }>;
    };
    const chunkList = parsed.chunks ?? parsed.results ?? [];
    const newItems = chunkList.reduce((s, r) => s + Number(r.response?.counts?.auditNewItemsPulled ?? 0), 0);
    const openingUpdated = chunkList.reduce((s, r) => s + Number(r.response?.counts?.auditOpeningUpdated ?? 0), 0);
    const transfers = chunkList.reduce((s, r) => s + Number(r.response?.counts?.transfersPosted ?? 0), 0);
    if (newItems > 0 || openingUpdated > 0 || transfers > 0) {
      const parts: string[] = [];
      if (newItems > 0) parts.push(`+${newItems} barang baru`);
      if (openingUpdated > 0) parts.push(`${openingUpdated} stok awal disesuaikan`);
      if (transfers > 0) parts.push(`+${transfers} transfer`);
      return `Sinkron VHP lokal selesai (${parts.join(", ")}).`;
    }
  } catch {
    // Abaikan format stdout non-JSON bila worker sudah selesai dengan kode keluar 0.
  }
  return "Data VHP Cloud berhasil disinkronkan ke aplikasi lokal.";
}

async function defaultRunLocalWorker(args: string[], env: Env): Promise<{ ok: boolean; summary: string }> {
  const pyBin = resolveLocalPythonBin() ?? "python3";
  const script = path.join(process.cwd(), "scripts", "ops", "vhp-cloud-sync-worker.py");
  const vhpLinuxDir = path.join(process.cwd(), "vhp-linux");
  const existingPyPath = env.PYTHONPATH?.trim() || process.env.PYTHONPATH?.trim() || "";
  const combinedPyPath = existingPyPath ? `${vhpLinuxDir}:${existingPyPath}` : vhpLinuxDir;
  const { stdout } = await execFileAsync(pyBin, [script, ...args], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...env,
      // Pertahanan berlapis: worker tarikan dari aplikasi web wajib 100% baca-saja terhadap VHP Cloud.
      VHP_DATA_MODE: "cloud_readonly_pure",
      VHP_CLOUD_READONLY: "true",
      VHP_CLOUD_RECIPE_WRITE_ENABLED: "false",
      PYTHONPATH: combinedPyPath,
    },
    timeout: LOCAL_WORKER_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
  });
  return { ok: true, summary: formatLocalWorkerSyncSummary(stdout) };
}

export async function getLatestVhpWorkflowRun({
  env = process.env,
  fetchImpl = fetch,
}: { env?: Env; fetchImpl?: typeof fetch } = {}): Promise<VhpWorkflowRunInfo | null> {
  const token = env.GITHUB_DISPATCH_TOKEN?.trim();
  const repo = repoFromEnv(env);
  if (!token || !repo) return null;
  const res = await fetchImpl(
    `https://api.github.com/repos/${repo}/actions/workflows/${VHP_STREAM_WORKFLOW_FILE}/runs?per_page=1`,
    {
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "sanghyang-analytics-panel",
      },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!res.ok) {
    throw new Error(`GitHub Actions menjawab HTTP ${res.status}`);
  }
  const body = (await res.json()) as {
    workflow_runs?: Array<{
      id: number;
      status: string;
      conclusion: string | null;
      event: string;
      created_at: string;
      updated_at: string;
      html_url: string;
    }>;
  };
  const run = body.workflow_runs?.[0];
  if (!run) return null;
  return {
    id: run.id,
    status: run.status,
    conclusion: run.conclusion,
    event: run.event,
    createdAt: run.created_at,
    updatedAt: run.updated_at,
    htmlUrl: run.html_url,
  };
}

export async function triggerVhpCloudSyncForDataSheets(
  propertyId: string,
  deps: {
    env?: Env;
    fetchImpl?: typeof fetch;
    getOverview?: (propertyId: string) => Promise<VhpCloudSyncOverview>;
    localWorkerAvailable?: () => boolean;
    runLocalWorker?: (args: string[], env: Env) => Promise<{ ok: boolean; summary: string }>;
    now?: () => Date;
    recentDispatch?: RecentVhpDispatchContext | null;
  } = {},
): Promise<VhpCloudSyncTriggerOutcome> {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const getOverview = deps.getOverview ?? ((id: string) => getVhpCloudSyncOverview(id));
  const now = deps.now ?? (() => new Date());
  const label = "Stok & Transaksi VHP Cloud";

  const isLocalTarget = getDatabaseTarget(env) === "lokal" && env.VERCEL !== "1";
  const hasLocalCreds = Boolean(
    env.VHP_CLOUD_USERNAME?.trim() &&
      env.VHP_CLOUD_PASSWORD?.trim() &&
      (env.VHP_INGEST_SECRET?.trim() || env.CRON_SECRET?.trim()),
  );
  const localWorkerReady =
    isLocalTarget &&
    !env.VITEST &&
    hasLocalCreds &&
    (deps.localWorkerAvailable ?? defaultLocalWorkerAvailable)();

  if (localWorkerReady) {
    const ingestUrl = resolveLoopbackIngestUrl(env);
    if (!ingestUrl) {
      return {
        result: {
          source: "vhp_cloud",
          label,
          status: "error",
          message: "URL ingest lokal harus menunjuk host loopback saat menjalankan worker lokal.",
        },
        vhpSync: { state: "error" },
      };
    }
    try {
      const before = await getOverview(propertyId);
      const runner = deps.runLocalWorker ?? defaultRunLocalWorker;
      const workerRes = await runner(
        [
          "--streams",
          VHP_MANUAL_SYNC_STREAMS,
          "--target-url",
          ingestUrl,
          "--property-id",
          propertyId,
          "--chunk-by-month",
          "--no-proxy",
          "--retries",
          "2",
        ],
        env,
      );
      if (!workerRes.ok) {
        return {
          result: { source: "vhp_cloud", label, status: "error", message: workerRes.summary },
          vhpSync: { state: "error", beforeLastSyncedAt: before.lastSyncedAt },
        };
      }
      const after = await getOverview(propertyId);
      return {
        result: {
          source: "vhp_cloud",
          label,
          status: "changed",
          message: workerRes.summary,
        },
        vhpSync: {
          state: "completed",
          beforeLastSyncedAt: after.lastSyncedAt ?? before.lastSyncedAt,
        },
      };
    } catch (err) {
      return {
        result: {
          source: "vhp_cloud",
          label,
          status: "error",
          message: err instanceof Error ? err.message : "Gagal menjalankan sinkronisasi VHP Cloud lokal.",
        },
        vhpSync: { state: "error" },
      };
    }
  }

  const token = env.GITHUB_DISPATCH_TOKEN?.trim();
  const repo = repoFromEnv(env);
  if (!token || !repo) {
    return {
      result: {
        source: "vhp_cloud",
        label,
        status: "not_configured",
        message: "Token pemicu GitHub Actions (GITHUB_DISPATCH_TOKEN) belum diisi di server.",
      },
      vhpSync: { state: "not_configured" },
    };
  }

  let overviewBefore: VhpCloudSyncOverview | null = null;
  try {
    overviewBefore = await getOverview(propertyId);
  } catch (err) {
    return {
      result: {
        source: "vhp_cloud",
        label,
        status: "error",
        message: err instanceof Error ? err.message : "Gagal membaca status sinkronisasi VHP Cloud.",
      },
      vhpSync: { state: "error" },
    };
  }

  try {
    const latestRun = await getLatestVhpWorkflowRun({ env, fetchImpl });
    // A run that is already executing may have read VHP before this press, so a new run is dispatched and GitHub holds
    // it behind the running one (`concurrency: vhp-cloud-stream`, cancel-in-progress false). A run that is still
    // waiting to start will read the latest data anyway, so the press simply joins it.
    const runningRun = latestRun?.status === "in_progress" ? latestRun : null;
    if (latestRun && latestRun.status !== "completed" && !runningRun) {
      return {
        result: {
          source: "vhp_cloud",
          label,
          status: "unchanged",
          message: "Sinkronisasi VHP Cloud sedang berjalan di latar; halaman akan diperbarui otomatis setelah selesai.",
        },
        vhpSync: {
          // `!runningRun` memastikan status bukan `in_progress` (melainkan queued/waiting/requested/pending).
          state: "queued",
          workflowUrl: latestRun.htmlUrl,
          beforeLastSyncedAt: overviewBefore.lastSyncedAt,
          runId: latestRun.id,
        },
      };
    }

    if (!runningRun && deps.recentDispatch) {
      const elapsedMs = now().getTime() - deps.recentDispatch.dispatchedAtMs;
      if (
        elapsedMs >= 0 &&
        elapsedMs < RECENT_VHP_DISPATCH_GRACE_MS &&
        (latestRun?.id ?? null) === deps.recentDispatch.beforeRunId
      ) {
        return {
          result: {
            source: "vhp_cloud",
            label,
            status: "unchanged",
            message: "Penarikan VHP Cloud baru saja dipicu di latar; halaman akan diperbarui otomatis setelah selesai.",
          },
          vhpSync: {
            state: "queued",
            beforeLastSyncedAt: deps.recentDispatch.beforeLastSyncedAt ?? overviewBefore.lastSyncedAt,
            beforeRunId: deps.recentDispatch.beforeRunId,
          },
        };
      }
    }

    const secondsSince = latestRun ? (now().getTime() - Date.parse(latestRun.updatedAt)) / 1000 : Infinity;
    if (
      latestRun?.event === "workflow_dispatch" &&
      latestRun.conclusion === "success" &&
      secondsSince < MIN_SECONDS_BETWEEN_VHP_DISPATCH
    ) {
      return {
        result: {
          source: "vhp_cloud",
          label,
          status: "unchanged",
          message: `Baru selesai diperbarui ${Math.max(1, Math.floor(secondsSince))} detik lalu.`,
        },
        vhpSync: {
          state: "completed",
          workflowUrl: latestRun.htmlUrl,
          beforeLastSyncedAt: overviewBefore.lastSyncedAt,
          runId: latestRun.id,
        },
      };
    }

    const ref = env.GITHUB_DISPATCH_REF?.trim() || "main";
    const dispatchRes = await fetchImpl(
      `https://api.github.com/repos/${repo}/actions/workflows/${VHP_STREAM_WORKFLOW_FILE}/dispatches`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "sanghyang-analytics-panel",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ref,
          inputs: {
            streams: VHP_FULL_SYNC_STREAMS,
            chunk_by_month: "true",
            force_full: "true",
            dry_run: "false",
          },
        }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (dispatchRes.status === 401 || dispatchRes.status === 403 || dispatchRes.status === 404) {
      return {
        result: {
          source: "vhp_cloud",
          label,
          status: "error",
          message: `GitHub menolak token pemicu VHP (HTTP ${dispatchRes.status}).`,
        },
        vhpSync: { state: "error", beforeLastSyncedAt: overviewBefore.lastSyncedAt },
      };
    }
    if (!dispatchRes.ok) {
      return {
        result: {
          source: "vhp_cloud",
          label,
          status: "error",
          message: `GitHub Actions gagal dipicu (HTTP ${dispatchRes.status}).`,
        },
        vhpSync: { state: "error", beforeLastSyncedAt: overviewBefore.lastSyncedAt },
      };
    }

    return {
      result: {
        source: "vhp_cloud",
        label,
        status: "changed",
        message: runningRun
          ? "Penarikan VHP Cloud lain sedang berjalan; permintaan ini masuk antrean dan otomatis jalan sesudahnya."
          : "Penarikan penuh VHP Cloud dimulai di latar (±15–25 menit); halaman akan diperbarui otomatis setelah selesai.",
      },
      vhpSync: {
        state: "queued",
        beforeLastSyncedAt: overviewBefore.lastSyncedAt,
        beforeRunId: latestRun?.id ?? null,
      },
    };
  } catch (err) {
    return {
      result: {
        source: "vhp_cloud",
        label,
        status: "error",
        message: err instanceof Error ? err.message : "Gagal menghubungi GitHub Actions untuk sinkron VHP Cloud.",
      },
      vhpSync: { state: "error", beforeLastSyncedAt: overviewBefore.lastSyncedAt },
    };
  }
}
