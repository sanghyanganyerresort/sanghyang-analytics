import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  ingestVhpCloudPayload: vi.fn(),
  getVhpCloudSyncOverview: vi.fn(),
  currentUser: vi.fn(),
  invalidateTags: vi.fn(),
  revalidatePath: vi.fn(),
  clearKnowledgeGraphGroundingMemo: vi.fn(),
}));

vi.mock("@/lib/vhp-cloud/ingest", () => ({
  ingestVhpCloudPayload: (...args: unknown[]) => mocks.ingestVhpCloudPayload(...args),
  getVhpCloudSyncOverview: (...args: unknown[]) => mocks.getVhpCloudSyncOverview(...args),
}));
vi.mock("@/lib/auth/role", () => ({
  currentUser: () => mocks.currentUser(),
}));
vi.mock("@/lib/cache/cached", () => ({
  invalidateTags: (...args: unknown[]) => mocks.invalidateTags(...args),
}));
vi.mock("next/cache", () => ({
  revalidatePath: (...args: unknown[]) => mocks.revalidatePath(...args),
}));
vi.mock("@/lib/knowledge-graph/ai-grounding", () => ({
  clearKnowledgeGraphGroundingMemo: () => mocks.clearKnowledgeGraphGroundingMemo(),
}));

import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { GET, POST } from "./route";

const VALID_PAYLOAD = {
  source: "vhp_cloud_readonly",
  readonly_enforced: true,
  period_start: "2026-11-01",
  period_end: "2026-11-30",
  business_date: "2026-12-06",
  fetched_at: "2026-12-06T02:00:00Z",
  streams: {
    fo_turnover: {
      report_date: "2026-11-30",
      grand_total_turnover: { day_net: 7_682_102, day_gross: 9_295_343, mtd_net: 835_418_895, mtd_gross: 1_010_856_863 },
      departments_turnover: [
        { dept_no: 0, name: "Front Office", day_net: 2_828_961, day_gross: 3_423_043, mtd_net: 274_356_204, mtd_gross: 331_971_003, articles: [] },
      ],
    },
  },
};

describe("/api/ingest/vhp-cloud route security, OCC, validation, and cache invalidation", () => {
  const prevIngest = process.env.VHP_INGEST_SECRET;
  const prevCron = process.env.CRON_SECRET;
  const prevProp = process.env.SHEETS_PROPERTY_ID;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.VHP_INGEST_SECRET = "dummy-ingest-value";
    process.env.CRON_SECRET = "dummy-cron-value";
    process.env.SHEETS_PROPERTY_ID = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
    mocks.currentUser.mockResolvedValue(null);
  });

  afterEach(() => {
    if (prevIngest === undefined) delete process.env.VHP_INGEST_SECRET;
    else process.env.VHP_INGEST_SECRET = prevIngest;
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
    if (prevProp === undefined) delete process.env.SHEETS_PROPERTY_ID;
    else process.env.SHEETS_PROPERTY_ID = prevProp;
  });

  it("menolak POST tanpa Bearer atau dengan token salah (HTTP 401 + Cache-Control: no-store)", async () => {
    const r1 = await POST(new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", { method: "POST", body: JSON.stringify(VALID_PAYLOAD) }));
    expect(r1.status).toBe(401);
    expect(r1.headers.get("cache-control")).toBe("no-store");

    const r2 = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { authorization: "Bearer wrong-token" },
        body: JSON.stringify(VALID_PAYLOAD),
      }),
    );
    expect(r2.status).toBe(401);
    expect(mocks.ingestVhpCloudPayload).not.toHaveBeenCalled();
  });

  it("menerima Bearer VHP_INGEST_SECRET maupun fallback CRON_SECRET secara timing-safe", async () => {
    mocks.ingestVhpCloudPayload.mockResolvedValue({
      ok: true,
      status: 200,
      propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
      source: "vhp_cloud_readonly",
      version: 2,
      idempotentHit: false,
      meetingId: "m-1",
      replacedMeetings: 1,
      streamsApplied: ["fo-turnover"],
      warnings: [],
    });

    const r1 = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { authorization: "Bearer dummy-ingest-value", "content-type": "application/json" },
        body: JSON.stringify(VALID_PAYLOAD),
      }),
    );
    expect(r1.status).toBe(200);
    expect(r1.headers.get("cache-control")).toBe("no-store");
    expect(mocks.invalidateTags).toHaveBeenCalledTimes(1);
    expect(mocks.clearKnowledgeGraphGroundingMemo).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/knowledge-graph");

    const r2 = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { authorization: "Bearer dummy-cron-value", "content-type": "application/json" },
        body: JSON.stringify(VALID_PAYLOAD),
      }),
    );
    expect(r2.status).toBe(200);
  });

  it("melewati seluruh invalidasi cache & revalidatePath pada dryRun atau idempotentHit (0 perubahan data)", async () => {
    for (const variant of [
      { dryRun: true, idempotentHit: false, meetingId: null },
      { dryRun: false, idempotentHit: true, meetingId: null },
    ]) {
      vi.clearAllMocks();
      mocks.ingestVhpCloudPayload.mockResolvedValue({
        ok: true,
        status: 200,
        propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
        source: "vhp_cloud_readonly",
        version: 4,
        contentHash: "abc",
        dryRun: variant.dryRun,
        idempotentHit: variant.idempotentHit,
        meetingId: variant.meetingId,
        replacedMeetings: 0,
        streamsApplied: ["receiving", "occupancy"],
        counts: { outlets: 0, posSalesLines: 0, foSalesLines: 0, purchaseLines: 0, excludedFixedAssets: 0 },
        warnings: [],
      });

      const res = await POST(
        new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
          method: "POST",
          headers: { authorization: "Bearer dummy-ingest-value", "content-type": "application/json" },
          body: JSON.stringify(VALID_PAYLOAD),
        }),
      );
      expect(res.status).toBe(200);
      expect(mocks.invalidateTags).not.toHaveBeenCalled();
      expect(mocks.clearKnowledgeGraphGroundingMemo).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    }
  });

  it("hanya menginvalidasi tag ringan sync-state (tanpa 6 revalidatePath penuh) saat non-idempotent tanpa mutasi weekly_* (meetingId=null)", async () => {
    const propId = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
    mocks.ingestVhpCloudPayload.mockResolvedValue({
      ok: true,
      status: 200,
      propertyId: propId,
      source: "vhp_cloud_readonly",
      version: 5,
      contentHash: "occ-change",
      dryRun: false,
      idempotentHit: false,
      meetingId: null,
      replacedMeetings: 0,
      streamsApplied: ["occupancy"],
      counts: { outlets: 0, posSalesLines: 0, foSalesLines: 0, purchaseLines: 0, excludedFixedAssets: 0 },
      warnings: [],
    });

    const res = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { authorization: "Bearer dummy-ingest-value", "content-type": "application/json" },
        body: JSON.stringify(VALID_PAYLOAD),
      }),
    );
    expect(res.status).toBe(200);
    expect(mocks.invalidateTags).toHaveBeenCalledTimes(1);
    expect(mocks.invalidateTags).toHaveBeenCalledWith(INVALIDATION_GROUPS.forVhpSyncStateOnly(propId));
    expect(mocks.clearKnowledgeGraphGroundingMemo).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/knowledge-graph");
  });

  it("menginvalidasi forVhpDailyInventoryMutation & /data-sheets saat dailyInventoryPosted > 0, catalog stream, atau posAuditMutated tanpa mutasi weekly_*", async () => {
    const propId = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
    for (const variant of [
      { dailyInventoryPosted: 12, posAuditMutated: false, streamsApplied: ["receiving"] },
      { dailyInventoryPosted: 0, posAuditMutated: true, streamsApplied: ["pos-journal"] },
      { dailyInventoryPosted: 0, posAuditMutated: false, streamsApplied: ["inventory-master"] },
    ]) {
      vi.clearAllMocks();
      mocks.ingestVhpCloudPayload.mockResolvedValue({
        ok: true,
        status: 200,
        propertyId: propId,
        source: "vhp_cloud_readonly",
        version: 6,
        contentHash: "inv-change",
        dryRun: false,
        idempotentHit: false,
        meetingId: null,
        dailyInventoryPosted: variant.dailyInventoryPosted,
        posAuditMutated: variant.posAuditMutated,
        replacedMeetings: 0,
        streamsApplied: variant.streamsApplied,
        counts: { outlets: 0, posSalesLines: 0, foSalesLines: 0, purchaseLines: 0, excludedFixedAssets: 0 },
        warnings: [],
      });

      const res = await POST(
        new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
          method: "POST",
          headers: { authorization: "Bearer dummy-ingest-value", "content-type": "application/json" },
          body: JSON.stringify(VALID_PAYLOAD),
        }),
      );
      expect(res.status).toBe(200);
      expect(mocks.invalidateTags).toHaveBeenCalledWith(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(propId));
      expect(mocks.revalidatePath).toHaveBeenCalledWith("/data-sheets");
      expect(mocks.revalidatePath).toHaveBeenCalledWith("/knowledge-graph");
      if (variant.dailyInventoryPosted > 0) {
        expect(mocks.revalidatePath).toHaveBeenCalledWith("/");
      } else {
        expect(mocks.revalidatePath).not.toHaveBeenCalledWith("/");
      }
    }
  });

  it("mengembalikan HTTP 422 pada payload tidak valid (termasuk pelanggaran PII pii_masked=false)", async () => {
    const res = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { authorization: "Bearer dummy-ingest-value", "content-type": "application/json" },
        body: JSON.stringify({
          ...VALID_PAYLOAD,
          streams: {
            occupancy: {
              pii_masked: false,
              business_date: "2026-12-06",
              summary: { total_rooms_registered: 80, sleeping_rooms: 61, room_categories: 7, active_reservations: 1, in_house: 1, reserved_future: 0 },
            },
          },
        }),
      }),
    );
    expect(res.status).toBe(422);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mocks.ingestVhpCloudPayload).not.toHaveBeenCalled();
  });

  it("mengembalikan HTTP 409 Conflict saat OCC expected_version tidak cocok dan tidak menginvalidasi cache", async () => {
    mocks.ingestVhpCloudPayload.mockResolvedValue({
      ok: false,
      status: 409,
      error: "OCC Conflict (409): versi sinkronisasi saat ini 5, bukan 2.",
      currentVersion: 5,
    });
    const res = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { authorization: "Bearer dummy-ingest-value", "content-type": "application/json" },
        body: JSON.stringify({ ...VALID_PAYLOAD, expected_version: 2 }),
      }),
    );
    expect(res.status).toBe(409);
    expect(mocks.invalidateTags).not.toHaveBeenCalled();
  });

  it("menolak HTTP 403 bila property_id payload berbeda dari SHEETS_PROPERTY_ID server (isolasi penyewa)", async () => {
    const res = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { authorization: "Bearer dummy-ingest-value", "content-type": "application/json" },
        body: JSON.stringify({ ...VALID_PAYLOAD, property_id: "11111111-1111-4111-8111-111111111111" }),
      }),
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mocks.ingestVhpCloudPayload).not.toHaveBeenCalled();
  });

  it("GET menolak permintaan tak terautentikasi (401) dan mengembalikan status sinkronisasi untuk Bearer sah", async () => {
    const unauth = await GET(new NextRequest("http://localhost:3001/api/ingest/vhp-cloud"));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("no-store");

    mocks.getVhpCloudSyncOverview.mockResolvedValue({
      propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
      source: "vhp_cloud_readonly",
      status: "ok",
      version: 3,
      businessDate: "2026-12-06",
      lastSyncedAt: "2026-12-06T02:00:00Z",
      streams: {},
    });
    const ok = await GET(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        headers: { authorization: "Bearer dummy-ingest-value" },
      }),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const body = (await ok.json()) as { ok: boolean; status: string; version: number };
    expect(body.ok).toBe(true);
    expect(body.status).toBe("ok");
    expect(body.version).toBe(3);
  });

  it("GET menolak sesi akun terbatas Data Sheets (devita) dan Direksi (owner/direksi) dengan HTTP 403 + Cache-Control: no-store", async () => {
    for (const denied of ["devita", "owner", "direksi"]) {
      mocks.getVhpCloudSyncOverview.mockClear();
      mocks.currentUser.mockResolvedValue({
        id: `u-${denied}`,
        role: "staff",
        propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
        propertyName: "Sanghyang Indah Spa Resort",
        username: denied,
      });
      const res = await GET(new NextRequest("http://localhost:3001/api/ingest/vhp-cloud"));
      expect(res.status, denied).toBe(403);
      expect(res.headers.get("cache-control"), denied).toBe("no-store");
      expect(mocks.getVhpCloudSyncOverview, denied).not.toHaveBeenCalled();
      const body = (await res.json()) as { ok: boolean; error: string };
      expect(body.ok, denied).toBe(false);
      expect(body.error, denied).toMatch(/tidak memiliki izin/i);
    }
  });

  it("GET mengizinkan sesi pengguna operasional & gm (farras, awi, gm) membaca status sinkronisasi", async () => {
    mocks.getVhpCloudSyncOverview.mockResolvedValue({
      propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
      source: "vhp_cloud_readonly",
      status: "ok",
      version: 4,
      businessDate: "2026-12-06",
      lastSyncedAt: "2026-12-06T02:00:00Z",
      streams: {},
    });
    for (const username of ["farras", "awi", "gm"]) {
      mocks.getVhpCloudSyncOverview.mockClear();
      mocks.currentUser.mockResolvedValue({
        id: "0bae28ab-7477-485b-b61c-9eebf2b1b72a",
        role: username === "farras" ? "admin" : "staff",
        propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
        propertyName: "Sanghyang Indah Spa Resort",
        username,
      });
      const res = await GET(new NextRequest("http://localhost:3001/api/ingest/vhp-cloud"));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(mocks.getVhpCloudSyncOverview).toHaveBeenCalledWith("2e439433-e59f-4e56-93eb-32f6ee129bf1");
    }
  });

  it("GET bersifat fail-closed (HTTP 403) bila username sesi kosong atau masuk override DATA_SHEETS_ONLY_USERNAMES", async () => {
    mocks.currentUser.mockResolvedValue({
      id: "00000000-0000-4000-8000-000000000099",
      role: "staff",
      propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
      propertyName: "Sanghyang Indah Spa Resort",
      username: "",
    });
    const emptyUserRes = await GET(new NextRequest("http://localhost:3001/api/ingest/vhp-cloud"));
    expect(emptyUserRes.status).toBe(403);
    expect(emptyUserRes.headers.get("cache-control")).toBe("no-store");
    expect(mocks.getVhpCloudSyncOverview).not.toHaveBeenCalled();

    const prevOverride = process.env.DATA_SHEETS_ONLY_USERNAMES;
    process.env.DATA_SHEETS_ONLY_USERNAMES = "devita,trian";
    try {
      mocks.currentUser.mockResolvedValue({
        id: "00000000-0000-4000-8000-000000000098",
        role: "staff",
        propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
        propertyName: "Sanghyang Indah Spa Resort",
        username: "trian",
      });
      const overrideRes = await GET(new NextRequest("http://localhost:3001/api/ingest/vhp-cloud"));
      expect(overrideRes.status).toBe(403);
      expect(overrideRes.headers.get("cache-control")).toBe("no-store");
      expect(mocks.getVhpCloudSyncOverview).not.toHaveBeenCalled();
    } finally {
      if (prevOverride === undefined) delete process.env.DATA_SHEETS_ONLY_USERNAMES;
      else process.env.DATA_SHEETS_ONLY_USERNAMES = prevOverride;
    }
  });

  it("GET mengembalikan HTTP 503 bersih bila migrasi 0103 belum diterapkan (42P01) dan tidak membocorkan detail SQL mentah saat 500", async () => {
    const missingTableErr = Object.assign(
      new Error('Invalid `prisma.$queryRaw()` invocation: relation "public.vhp_cloud_sync_state" does not exist'),
      { code: "P2010", meta: { code: "42P01", message: 'ERROR: relation "public.vhp_cloud_sync_state" does not exist' } },
    );
    mocks.getVhpCloudSyncOverview.mockRejectedValueOnce(missingTableErr);
    const r503 = await GET(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        headers: { authorization: "Bearer dummy-ingest-value" },
      }),
    );
    expect(r503.status).toBe(503);
    expect(r503.headers.get("cache-control")).toBe("no-store");
    const b503 = (await r503.json()) as { ok: boolean; error: string };
    expect(b503.ok).toBe(false);
    expect(b503.error).toMatch(/0103/i);
    expect(b503.error).not.toMatch(/prisma\.\$queryRaw/i);

    mocks.getVhpCloudSyncOverview.mockRejectedValueOnce(
      new Error("Invalid prisma.$queryRaw(): SELECT secret_col FROM pg_internal failed"),
    );
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const r500 = await GET(
        new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
          headers: { authorization: "Bearer dummy-ingest-value" },
        }),
      );
      expect(r500.status).toBe(500);
      expect(r500.headers.get("cache-control")).toBe("no-store");
      const b500 = (await r500.json()) as { ok: boolean; error: string };
      expect(b500.ok).toBe(false);
      expect(b500.error).not.toMatch(/SELECT secret_col|prisma\.\$queryRaw/i);
    } finally {
      errSpy.mockRestore();
    }
  });

  it("menerima payload POST terkompresi Content-Encoding: gzip & x-gzip serta tetap kompatibel dengan JSON biasa (identity)", async () => {
    mocks.ingestVhpCloudPayload.mockResolvedValue({
      ok: true,
      status: 200,
      propertyId: "2e439433-e59f-4e56-93eb-32f6ee129bf1",
      source: "vhp_cloud_readonly",
      version: 8,
      idempotentHit: true,
      dryRun: false,
      meetingId: null,
      replacedMeetings: 0,
      streamsApplied: ["fo-turnover"],
      counts: { outlets: 0, posSalesLines: 0, foSalesLines: 0, purchaseLines: 0, excludedFixedAssets: 0 },
      warnings: [],
    });

    const gzBuf = gzipSync(Buffer.from(JSON.stringify(VALID_PAYLOAD), "utf-8"));
    for (const encoding of ["gzip", "x-gzip"]) {
      mocks.ingestVhpCloudPayload.mockClear();
      const res = await POST(
        new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
          method: "POST",
          headers: {
            authorization: "Bearer dummy-ingest-value",
            "content-type": "application/json",
            "content-encoding": encoding,
          },
          body: new Uint8Array(gzBuf),
        }),
      );
      expect(res.status, encoding).toBe(200);
      expect(mocks.ingestVhpCloudPayload, encoding).toHaveBeenCalledTimes(1);
      const passedPayload = mocks.ingestVhpCloudPayload.mock.calls[0]?.[0] as { period_start: string; business_date: string };
      expect(passedPayload.period_start).toBe("2026-11-01");
      expect(passedPayload.business_date).toBe("2026-12-06");
    }

    mocks.ingestVhpCloudPayload.mockClear();
    // Reverse proxy yang mendekompresi body secara transparan tanpa mencabut header Content-Encoding: gzip tetap diterima bila objek JSON valid.
    const proxyDecompressedRes = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: {
          authorization: "Bearer dummy-ingest-value",
          "content-type": "application/json",
          "content-encoding": "gzip",
        },
        body: JSON.stringify(VALID_PAYLOAD),
      }),
    );
    expect(proxyDecompressedRes.status).toBe(200);
    expect(mocks.ingestVhpCloudPayload).toHaveBeenCalledTimes(1);

    mocks.ingestVhpCloudPayload.mockClear();
    const idRes = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: {
          authorization: "Bearer dummy-ingest-value",
          "content-type": "application/json",
          "content-encoding": "identity",
        },
        body: JSON.stringify(VALID_PAYLOAD),
      }),
    );
    expect(idRes.status).toBe(200);
    expect(mocks.ingestVhpCloudPayload).toHaveBeenCalledTimes(1);
  });

  it("menolak body gzip rusak/kosong/JSON buruk (400), gzip bomb > 20 MB (413), dan Content-Encoding tak didukung (415)", async () => {
    const authHeaders = {
      authorization: "Bearer dummy-ingest-value",
      "content-type": "application/json",
    };

    const corruptRes = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { ...authHeaders, "content-encoding": "gzip" },
        body: new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef]),
      }),
    );
    expect(corruptRes.status).toBe(400);

    const nonGzipGarbageRes = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { ...authHeaders, "content-encoding": "gzip" },
        body: "bukan-gzip-dan-bukan-json",
      }),
    );
    expect(nonGzipGarbageRes.status).toBe(400);

    const nonObjectJsonUnderGzipRes = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { ...authHeaders, "content-encoding": "gzip" },
        body: "[1,2,3]",
      }),
    );
    expect(nonObjectJsonUnderGzipRes.status).toBe(400);

    const emptyRes = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { ...authHeaders, "content-encoding": "gzip" },
        body: new Uint8Array(0),
      }),
    );
    expect(emptyRes.status).toBe(400);

    const badJsonInGzipRes = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { ...authHeaders, "content-encoding": "gzip" },
        body: new Uint8Array(gzipSync(Buffer.from("{bukan-json", "utf-8"))),
      }),
    );
    expect(badJsonInGzipRes.status).toBe(400);

    // Payload 21 MB penuh spasi terkompresi menjadi ~21 KB -> wajib ditolak 413 anti gzip-bomb!
    const bombBuf = gzipSync(Buffer.alloc(21 * 1024 * 1024, 0x20));
    const bombRes = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { ...authHeaders, "content-encoding": "gzip" },
        body: new Uint8Array(bombBuf),
      }),
    );
    expect(bombRes.status).toBe(413);

    for (const unsupported of ["br", "deflate", "gzip, deflate"]) {
      const unsupRes = await POST(
        new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
          method: "POST",
          headers: { ...authHeaders, "content-encoding": unsupported },
          body: JSON.stringify(VALID_PAYLOAD),
        }),
      );
      expect(unsupRes.status, unsupported).toBe(415);
    }

    expect(mocks.ingestVhpCloudPayload).not.toHaveBeenCalled();
  });

  it("melewati invalidasi /data-sheets saat catalog/transfers/audit melaporkan mutated=false, tetapi tetap menyegarkan saat catalogMutated=true", async () => {
    const propId = "2e439433-e59f-4e56-93eb-32f6ee129bf1";

    // 1. Seluruh flag mutasi stok & katalog false -> hanya forVhpSyncStateOnly (tanpa revalidatePath /data-sheets).
    mocks.ingestVhpCloudPayload.mockResolvedValueOnce({
      ok: true,
      status: 200,
      propertyId: propId,
      source: "vhp_cloud_readonly",
      version: 9,
      contentHash: "no-stock-mut",
      dryRun: false,
      idempotentHit: false,
      meetingId: null,
      pnlChanged: false,
      catalogMutated: false,
      dailyInventoryPosted: 0,
      posAuditMutated: false,
      inventoryTransfersMutated: false,
      inventoryAuditMutated: false,
      replacedMeetings: 0,
      streamsApplied: ["inventory-master", "inventory-transfers", "inventory-audit"],
      counts: { outlets: 0, posSalesLines: 0, foSalesLines: 0, purchaseLines: 0, excludedFixedAssets: 0 },
      warnings: [],
    });

    const rNoMut = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { authorization: "Bearer dummy-ingest-value", "content-type": "application/json" },
        body: JSON.stringify(VALID_PAYLOAD),
      }),
    );
    expect(rNoMut.status).toBe(200);
    expect(mocks.invalidateTags).toHaveBeenCalledWith(INVALIDATION_GROUPS.forVhpSyncStateOnly(propId));
    expect(mocks.revalidatePath).not.toHaveBeenCalledWith("/data-sheets");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/knowledge-graph");

    // 2. Barang baru di Master Barang (catalogMutated=true meski posAuditMutated=false) -> wajib segarkan /data-sheets untuk Tambah Barang.
    vi.clearAllMocks();
    mocks.ingestVhpCloudPayload.mockResolvedValueOnce({
      ok: true,
      status: 200,
      propertyId: propId,
      source: "vhp_cloud_readonly",
      version: 10,
      contentHash: "new-master-item",
      dryRun: false,
      idempotentHit: false,
      meetingId: null,
      pnlChanged: false,
      catalogMutated: true,
      dailyInventoryPosted: 0,
      posAuditMutated: false,
      inventoryTransfersMutated: false,
      inventoryAuditMutated: false,
      replacedMeetings: 0,
      streamsApplied: ["inventory-master"],
      counts: { outlets: 0, posSalesLines: 0, foSalesLines: 0, purchaseLines: 0, excludedFixedAssets: 0 },
      warnings: [],
    });

    const rCatalogMut = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { authorization: "Bearer dummy-ingest-value", "content-type": "application/json" },
        body: JSON.stringify(VALID_PAYLOAD),
      }),
    );
    expect(rCatalogMut.status).toBe(200);
    expect(mocks.invalidateTags).toHaveBeenCalledWith(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(propId));
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/data-sheets");
  });

  it("menginvalidasi cache okupansi, laporan resort, dan /data-sheets saat occupancyChanged atau reportArchiveChanged bernilai true", async () => {
    const propId = "2e439433-e59f-4e56-93eb-32f6ee129bf1";

    // 1. occupancyChanged=true (kamar live berubah) -> wajib segarkan /data-sheets + tag vhpOccupancy
    mocks.ingestVhpCloudPayload.mockResolvedValueOnce({
      ok: true,
      status: 200,
      propertyId: propId,
      source: "vhp_cloud_readonly",
      version: 11,
      contentHash: "live-occ-changed",
      dryRun: false,
      idempotentHit: false,
      meetingId: null,
      pnlChanged: false,
      occupancyChanged: true,
      reportArchiveChanged: false,
      dailyInventoryPosted: 0,
      replacedMeetings: 0,
      streamsApplied: ["occupancy"],
      counts: { outlets: 0, posSalesLines: 0, foSalesLines: 0, purchaseLines: 0, excludedFixedAssets: 0 },
      warnings: [],
    });

    const rOcc = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { authorization: "Bearer dummy-ingest-value", "content-type": "application/json" },
        body: JSON.stringify(VALID_PAYLOAD),
      }),
    );
    expect(rOcc.status).toBe(200);
    expect(mocks.invalidateTags).toHaveBeenCalledWith(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(propId));
    expect(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(propId)).toContain(`vhp:occupancy:${propId}`);
    expect(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(propId)).toContain(`vhp:dashboard:${propId}`);
    expect(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(propId)).toContain(`vhp:resort-report:${propId}`);
    expect(INVALIDATION_GROUPS.forSheetsMutation(propId)).toContain(`vhp:occupancy:${propId}`);
    expect(INVALIDATION_GROUPS.forSheetsMutation(propId)).toContain(`vhp:resort-report:${propId}`);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/data-sheets");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/");

    // 2. reportArchiveChanged=true (NiteHist rf=24/25 baru masuk) -> wajib segarkan /data-sheets & /laporan-resort
    vi.clearAllMocks();
    mocks.ingestVhpCloudPayload.mockResolvedValueOnce({
      ok: true,
      status: 200,
      propertyId: propId,
      source: "vhp_cloud_readonly",
      version: 12,
      contentHash: "ra-changed",
      dryRun: false,
      idempotentHit: false,
      meetingId: null,
      pnlChanged: false,
      occupancyChanged: false,
      reportArchiveChanged: true,
      dailyInventoryPosted: 0,
      replacedMeetings: 0,
      streamsApplied: ["report-archive"],
      counts: { outlets: 0, posSalesLines: 0, foSalesLines: 0, purchaseLines: 0, excludedFixedAssets: 0, reportArchiveDays: 1 },
      warnings: [],
    });

    const rRa = await POST(
      new NextRequest("http://localhost:3001/api/ingest/vhp-cloud", {
        method: "POST",
        headers: { authorization: "Bearer dummy-ingest-value", "content-type": "application/json" },
        body: JSON.stringify(VALID_PAYLOAD),
      }),
    );
    expect(rRa.status).toBe(200);
    expect(mocks.invalidateTags).toHaveBeenCalledWith(INVALIDATION_GROUPS.forVhpDailyInventoryMutation(propId));
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/data-sheets");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/laporan-resort");
  });
});
