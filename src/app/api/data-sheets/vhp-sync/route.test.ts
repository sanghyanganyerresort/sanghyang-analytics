import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  getVhpCloudSyncOverview: vi.fn(),
  getLatestVhpWorkflowRun: vi.fn(),
  invalidateTags: vi.fn(),
  revalidatePath: vi.fn(),
  clearKnowledgeGraphGroundingMemo: vi.fn(),
}));

vi.mock("@/lib/auth/role", () => ({
  currentUser: mocks.currentUser,
}));

vi.mock("@/lib/vhp-cloud/ingest", () => ({
  getVhpCloudSyncOverview: mocks.getVhpCloudSyncOverview,
}));

vi.mock("@/lib/vhp-cloud/sync-trigger", () => ({
  getLatestVhpWorkflowRun: mocks.getLatestVhpWorkflowRun,
}));

vi.mock("@/lib/cache/cached", () => ({
  invalidateTags: mocks.invalidateTags,
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock("@/lib/knowledge-graph/ai-grounding", () => ({
  clearKnowledgeGraphGroundingMemo: mocks.clearKnowledgeGraphGroundingMemo,
}));

import { GET } from "./route";

describe("GET /api/data-sheets/vhp-sync RBAC & status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SHEETS_PROPERTY_ID = "prop-1";
  });

  it("menolak unauthenticated (401) dan akun tanpa tombol Tarik Data: fadil/gm/owner/direksi (403)", async () => {
    mocks.currentUser.mockResolvedValueOnce(null);
    const r401 = await GET(new NextRequest("http://127.0.0.1:3001/api/data-sheets/vhp-sync"));
    expect(r401.status).toBe(401);

    for (const denied of ["fadil", "gm", "owner", "direksi"]) {
      mocks.currentUser.mockResolvedValueOnce({
        id: `u-${denied}`,
        role: denied === "gm" || denied === "owner" ? "manager" : "staff",
        propertyId: "prop-1",
        username: denied,
      });
      const res = await GET(new NextRequest("http://127.0.0.1:3001/api/data-sheets/vhp-sync"));
      expect(res.status, denied).toBe(403);
    }
    expect(mocks.getVhpCloudSyncOverview).not.toHaveBeenCalled();
  });

  it("mengembalikan status VHP overview + workflow run untuk semua akun Daily Inventory dengan no-store", async () => {
    mocks.getVhpCloudSyncOverview.mockResolvedValue({
      propertyId: "prop-1",
      source: "vhp_cloud_readonly",
      status: "ok",
      version: 21,
      businessDate: "2026-12-10",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-09",
      lastSyncedAt: "2026-12-10T06:00:00Z",
      lastChangedAt: "2026-12-10T06:00:00Z",
      error: null,
      streams: {},
    });
    mocks.getLatestVhpWorkflowRun.mockResolvedValue({
      id: 999,
      status: "completed",
      conclusion: "success",
      event: "workflow_dispatch",
      createdAt: "2026-12-10T05:59:00Z",
      updatedAt: "2026-12-10T06:00:01Z",
      htmlUrl: "https://github.com/org/repo/actions/runs/999",
    });

    for (const editor of ["awi", "trian", "demon", "farras", "devita", "ajo", "ridwan", "staf_baru"]) {
      mocks.currentUser.mockResolvedValueOnce({
        id: `u-${editor}`,
        role: editor === "demon" || editor === "farras" ? "admin" : "staff",
        propertyId: "prop-1",
        username: editor,
      });
      const res = await GET(new NextRequest("http://127.0.0.1:3001/api/data-sheets/vhp-sync?revalidate=1"));
      expect(res.status, editor).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { ok: boolean; version: number; workflowRun: { id: number } };
      expect(body.ok).toBe(true);
      expect(body.version).toBe(21);
      expect(body.workflowRun.id).toBe(999);
    }
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/data-sheets");
  });
});
