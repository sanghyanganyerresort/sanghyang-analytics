import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  configured: true,
  user: { id: "u-1", username: "devita", role: "staff", propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1" } as {
    id: string;
    username: string;
    role: string;
    propertyId: string | null;
  } | null,
  access: { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: true, canView: true },
  bappRow: null as { photo_before_path?: string | null; photo_after_path?: string | null } | null,
  dbError: null as { message: string } | null,
  drivePhoto: { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer, contentType: "image/jpeg" } as {
    bytes: ArrayBuffer;
    contentType: string;
  } | null,
  driveError: null as Error | null,
  downloadCalls: [] as [string, string, string][],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: () => state.configured }));
vi.mock("@/lib/auth/role", () => ({ currentUser: async () => state.user }));
vi.mock("@/lib/engineering/queries", () => ({ getEngAccess: async () => state.access }));
vi.mock("@/lib/engineering/gdrive", async () => {
  const actual = await vi.importActual<typeof import("@/lib/engineering/gdrive")>("@/lib/engineering/gdrive");
  return {
    ...actual,
    downloadBappPhotoFromGoogleDrive: async (fileId: string, propId: string, jobId: string) => {
      state.downloadCalls.push([fileId, propId, jobId]);
      if (state.driveError) throw state.driveError;
      return state.drivePhoto;
    },
  };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({ data: state.bappRow, error: state.dbError }),
      };
      return chain;
    },
  }),
}));

import { GET } from "./route";

const PROP = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
const JOB_ID = "55555555-5555-4555-8555-555555555551";

describe("GET /api/engineering/photo/[id]/[slot]", () => {
  beforeEach(() => {
    state.configured = true;
    state.user = { id: "u-devita", username: "devita", role: "staff", propertyId: PROP };
    state.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: true, canView: true };
    state.bappRow = {
      photo_before_path: `gdrive:${PROP}/${JOB_ID}/1DriveBeforeFile12345`,
      photo_after_path: `gdrive:${PROP}/${JOB_ID}/1DriveAfterFile67890`,
    };
    state.dbError = null;
    state.drivePhoto = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer, contentType: "image/jpeg" };
    state.driveError = null;
    state.downloadCalls = [];
  });

  it("menolak sesi kosong (401), Direksi (403), dan akun tanpa canView (403)", async () => {
    state.user = null;
    const unauth = await GET(new Request("http://localhost:3001"), {
      params: Promise.resolve({ id: JOB_ID, slot: "before" }),
    });
    expect(unauth.status).toBe(401);

    for (const direksi of ["owner", "direksi"]) {
      state.user = { id: `u-${direksi}`, username: direksi, role: "admin", propertyId: PROP };
      const res = await GET(new Request("http://localhost:3001"), {
        params: Promise.resolve({ id: JOB_ID, slot: "before" }),
      });
      expect(res.status, direksi).toBe(403);
    }

    state.user = { id: "u-gita", username: "gita", role: "staff", propertyId: PROP };
    state.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
    const noView = await GET(new Request("http://localhost:3001"), {
      params: Promise.resolve({ id: JOB_ID, slot: "before" }),
    });
    expect(noView.status).toBe(403);
    expect(state.downloadCalls).toHaveLength(0);
  });

  it("mengalirkan foto BAPP dari Google Drive dengan header keamanan untuk Engineering, Pak Trian, dan GM", async () => {
    for (const viewer of ["devita", "farhan", "trian", "gm", "demon", "farras"]) {
      state.downloadCalls = [];
      state.user = { id: `u-${viewer}`, username: viewer, role: "staff", propertyId: PROP };
      state.access = { schemaReady: true, isAdmin: viewer === "demon" || viewer === "farras", canCreateWo: viewer !== "gm", canEngineer: viewer === "devita" || viewer === "farhan", canView: true };
      const res = await GET(new Request("http://localhost:3001"), {
        params: Promise.resolve({ id: JOB_ID, slot: "before" }),
      });
      expect(res.status, viewer).toBe(200);
      expect(res.headers.get("content-type"), viewer).toBe("image/jpeg");
      expect(res.headers.get("cache-control"), viewer).toBe("private, max-age=3600");
      expect(res.headers.get("x-content-type-options"), viewer).toBe("nosniff");
      expect(res.headers.get("x-robots-tag"), viewer).toBe("noindex, nofollow, noarchive, nosnippet, noimageindex");
      expect(res.headers.get("cross-origin-resource-policy"), viewer).toBe("same-origin");
      expect(res.headers.get("content-security-policy"), viewer).toBe("default-src 'none'; sandbox");
      expect(res.headers.get("content-disposition"), viewer).toBe('inline; filename="bapp-before.jpg"');
      expect(state.downloadCalls, viewer).toEqual([["1DriveBeforeFile12345", PROP, JOB_ID]]);
    }
  });

  it("menolak slot/UUID tidak valid, jalur bukan milik pekerjaan ini (404), dan melaporkan 502 saat Google Drive gagal", async () => {
    const badSlot = await GET(new Request("http://localhost:3001"), {
      params: Promise.resolve({ id: JOB_ID, slot: "middle" }),
    });
    expect(badSlot.status).toBe(404);

    const badId = await GET(new Request("http://localhost:3001"), {
      params: Promise.resolve({ id: "not-a-uuid", slot: "before" }),
    });
    expect(badId.status).toBe(404);

    state.bappRow = { photo_before_path: `gdrive:${PROP}/99999999-9999-4999-8999-999999999999/1OtherJobFile12345` };
    const wrongJob = await GET(new Request("http://localhost:3001"), {
      params: Promise.resolve({ id: JOB_ID, slot: "before" }),
    });
    expect(wrongJob.status).toBe(404);

    state.bappRow = { photo_after_path: `gdrive:${PROP}/${JOB_ID}/1DriveAfterFile67890` };
    state.driveError = new Error("Google Drive internal secret token expired");
    const errRes = await GET(new Request("http://localhost:3001"), {
      params: Promise.resolve({ id: JOB_ID, slot: "after" }),
    });
    expect(errRes.status).toBe(502);
    const errBody = (await errRes.json()) as { error: string };
    expect(errBody.error).not.toContain("secret token");
  });
});
