import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  syncAllSheets: vi.fn(),
  triggerVhpCloudSyncForDataSheets: vi.fn(),
  invalidateTags: vi.fn(),
  clearKnowledgeGraphGroundingMemo: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock("@/lib/auth/role", () => ({
  currentUser: mocks.currentUser,
}));

vi.mock("@/lib/cache/cached", () => ({
  invalidateTags: mocks.invalidateTags,
}));

vi.mock("@/lib/knowledge-graph/ai-grounding", () => ({
  clearKnowledgeGraphGroundingMemo: mocks.clearKnowledgeGraphGroundingMemo,
}));

vi.mock("@/lib/sheets/sync", () => ({
  syncAllSheets: mocks.syncAllSheets,
}));

vi.mock("@/lib/vhp-cloud/sync-trigger", () => ({
  triggerVhpCloudSyncForDataSheets: mocks.triggerVhpCloudSyncForDataSheets,
}));

import { syncSheetsNow } from "./sheets";

describe("syncSheetsNow server action", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SHEETS_PROPERTY_ID = "prop-1";
    mocks.triggerVhpCloudSyncForDataSheets.mockResolvedValue({
      result: {
        source: "vhp_cloud",
        label: "Stok & Transaksi VHP Cloud",
        status: "changed",
        message: "Penarikan VHP Cloud dimulai di latar.",
      },
      vhpSync: { state: "queued", beforeLastSyncedAt: "2026-12-10T04:01:00Z" },
    });
  });

  it("menolak devita, staf_baru, dan fadil agar tidak dapat memicu sinkronisasi seluruh Google Sheets", async () => {
    for (const blocked of ["devita", "staf_baru", "fadil"]) {
      mocks.currentUser.mockResolvedValue({
        id: `u-${blocked}`,
        role: "staff",
        propertyId: "prop-1",
        username: blocked,
      });
      const res = await syncSheetsNow();
      expect(res.ok, blocked).toBe(false);
      if (!res.ok) expect(res.error).toMatch(/Trian, Demon, dan Farras/i);
    }
    expect(mocks.syncAllSheets).not.toHaveBeenCalled();
    expect(mocks.triggerVhpCloudSyncForDataSheets).not.toHaveBeenCalled();
  });

  it("mengizinkan trian, demon, dan farras menjalankan syncAllSheets sekaligus memicu sinkronisasi VHP Cloud", async () => {
    for (const editor of ["trian", "demon", "farras"]) {
      mocks.currentUser.mockResolvedValue({
        id: `u-${editor}`,
        role: editor === "trian" ? "staff" : "admin",
        propertyId: "prop-1",
        username: editor,
      });
      mocks.syncAllSheets.mockResolvedValueOnce([
        { source: "hk", label: "HK", status: "unchanged", message: "ok" },
      ]);
      const res = await syncSheetsNow();
      expect(res.ok, editor).toBe(true);
      if (res.ok) {
        expect(res.results.some((r) => r.source === "vhp_cloud")).toBe(true);
        expect(res.vhpSync.state).toBe("queued");
      }
    }
    expect(mocks.syncAllSheets).toHaveBeenCalledTimes(3);
    expect(mocks.triggerVhpCloudSyncForDataSheets).toHaveBeenCalledTimes(3);
  });
});
