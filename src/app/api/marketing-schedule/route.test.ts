import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

import { READ_ONLY_FORBIDDEN_MESSAGE, RESTRICTED_FEATURE_FORBIDDEN_MESSAGE } from "@/lib/auth/rbac";
import type { LoadMarketingScheduleParams } from "@/lib/marketing-schedule/loader";
import {
  ScheduleConflictError,
  ScheduleNotFoundError,
  ScheduleValidationError,
  type ScheduleItemPatchInput,
} from "@/lib/marketing-schedule/repository";
import type {
  MarketingScheduleItem,
  MarketingSchedulePayload,
  ScheduleVhpTarget,
  VhpCampaignCatalog,
} from "@/lib/marketing-schedule/types";
import { createMarketingScheduleHandlers } from "./route";
import { createMarketingScheduleItemHandlers } from "./[id]/route";
import { createMarketingScheduleAdoptHandlers } from "./adopt-social/route";
import { createMarketingScheduleSyncHandlers } from "./sync-social/route";
import { createMarketingScheduleVhpCatalogHandlers } from "./vhp-catalog/route";

const PROP_ID = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const PARENT_ID = "22222222-2222-4222-8222-222222222222";
const NO_INDEX_HEADER = "noindex, nofollow, noarchive, nosnippet, noimageindex";

type MockUser = {
  id: string;
  role: string;
  propertyId: string | null;
  propertyName: string | null;
  username: string;
} | null;

function sampleItem(overrides: Partial<MarketingScheduleItem> = {}): MarketingScheduleItem {
  return {
    id: ITEM_ID,
    propertyId: PROP_ID,
    parentId: null,
    dependsOnId: null,
    outletKey: "sunset-grill",
    itemKind: "promo",
    title: "Promo Seafood Lebaran",
    description: "Diskon 20% paket keluarga",
    startDate: "2026-03-20",
    endDate: "2026-03-29",
    status: "planned",
    progressPct: 10,
    picName: "Fadil",
    channel: "Instagram",
    sourceType: "manual",
    sourcePlatform: null,
    sourceRef: null,
    sourceUrl: null,
    userEdited: true,
    sortOrder: 0,
    version: 1,
    createdBy: "farras",
    updatedBy: "farras",
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-01T00:00:00.000Z",
    ...overrides,
  };
}

function samplePayload(overrides: Partial<MarketingSchedulePayload> = {}): MarketingSchedulePayload {
  return {
    items: [sampleItem()],
    socialMeta: {
      trackedCount: 1,
      persistedSocialCount: 0,
      liveVirtualCount: 0,
      metaConnectedAccounts: ["sanghyangresort"],
      metaNote: null,
      checkedAt: "2026-12-27T00:00:00.000Z",
    },
    canEdit: true,
    defaultOutletKey: "resort",
    currentUsername: "farras",
    currentDisplayName: "farras",
    todayIso: "2026-12-27",
    ...overrides,
  };
}

function assertPrivateHeaders(res: Response) {
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("x-robots-tag")).toBe(NO_INDEX_HEADER);
}

describe("API /api/marketing-schedule (GET, POST, PATCH, DELETE, sync-social)", () => {
  let activeUser: MockUser = null;

  beforeEach(() => {
    activeUser = null;
  });

  describe("GET & POST /api/marketing-schedule", () => {
    it("menolak sesi kosong (401) dan Direksi owner/direksi (403), serta mengizinkan GM baca-saja dan staf penuh", async () => {
      const loadPayload = vi.fn(async (params: LoadMarketingScheduleParams) =>
        samplePayload({
          canEdit: params.canEdit,
          currentUsername: params.username,
          defaultOutletKey: params.defaultOutletKey,
        }),
      );
      const handlers = createMarketingScheduleHandlers({
        getUser: async () => activeUser,
        loadPayload,
      });

      // Anon -> 401
      const r401 = await handlers.GET(new Request("http://127.0.0.1:3001/api/marketing-schedule"));
      expect(r401.status).toBe(401);
      assertPrivateHeaders(r401);

      // Owner & Direksi -> 403
      for (const u of ["owner", "direksi"]) {
        activeUser = { id: `u-${u}`, role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: u };
        const r403 = await handlers.GET(new Request("http://127.0.0.1:3001/api/marketing-schedule"));
        expect(r403.status, u).toBe(403);
        assertPrivateHeaders(r403);
        expect(await r403.json()).toEqual({ ok: false, error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE });
      }
      expect(loadPayload).not.toHaveBeenCalled();

      // GM -> 200 dengan canEdit: false
      activeUser = { id: "u-gm", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "gm" };
      const rGm = await handlers.GET(new Request("http://127.0.0.1:3001/api/marketing-schedule?liveMeta=0"));
      expect(rGm.status).toBe(200);
      assertPrivateHeaders(rGm);
      const gmBody = (await rGm.json()) as { ok: boolean; data: MarketingSchedulePayload };
      expect(gmBody.ok).toBe(true);
      expect(gmBody.data.canEdit).toBe(false);
      expect(loadPayload).toHaveBeenCalledWith(
        expect.objectContaining({
          propertyId: PROP_ID,
          username: "gm",
          displayName: "GM",
          canEdit: false,
          includeLiveMeta: false,
        }),
      );

      // Staf departemen (rahadika -> defaultOutletKey sunset-grill, canEdit: true)
      activeUser = { id: "u-raha", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "rahadika" };
      const rDept = await handlers.GET(new Request("http://127.0.0.1:3001/api/marketing-schedule"));
      expect(rDept.status).toBe(200);
      const deptBody = (await rDept.json()) as { ok: boolean; data: MarketingSchedulePayload };
      expect(deptBody.data.canEdit).toBe(true);
      expect(deptBody.data.defaultOutletKey).toBe("sunset-grill");
    });

    it("menolak POST untuk anon (401), GM (403 read-only), owner/direksi (403), dan payload invalid (400)", async () => {
      const createItem = vi.fn();
      const invalidate = vi.fn();
      const handlers = createMarketingScheduleHandlers({
        getUser: async () => activeUser,
        createItem,
        invalidate,
      });

      const validPayload = {
        outletKey: "sunset-grill",
        itemKind: "promo",
        title: "Promo BBQ Akhir Pekan",
        startDate: "2026-07-01",
        endDate: "2026-07-10",
        status: "planned",
        progressPct: 0,
      };

      // Anon -> 401
      const r401 = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule", {
          method: "POST",
          body: JSON.stringify(validPayload),
        }),
      );
      expect(r401.status).toBe(401);

      // GM -> 403 read-only
      activeUser = { id: "u-gm", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "gm" };
      const rGm = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule", {
          method: "POST",
          body: JSON.stringify(validPayload),
        }),
      );
      expect(rGm.status).toBe(403);
      expect(await rGm.json()).toEqual({ ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE });

      // Owner -> 403 forbidden
      activeUser = { id: "u-owner", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "owner" };
      const rOwner = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule", {
          method: "POST",
          body: JSON.stringify(validPayload),
        }),
      );
      expect(rOwner.status).toBe(403);
      expect(await rOwner.json()).toEqual({ ok: false, error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE });

      // Validasi Zod 400 untuk tanggal terbalik & JSON rusak
      activeUser = { id: "u-gita", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "gita" };
      const rBadJson = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule", {
          method: "POST",
          body: "{not-json",
        }),
      );
      expect(rBadJson.status).toBe(400);

      const rBadDate = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule", {
          method: "POST",
          body: JSON.stringify({ ...validPayload, startDate: "2026-07-20", endDate: "2026-07-10" }),
        }),
      );
      expect(rBadDate.status).toBe(400);

      // URL lokal/loopback, progressPct null, dan campaignCategory tidak dikenal wajib ditolak dengan HTTP 400
      for (const badBody of [
        { ...validPayload, sourceUrl: "http://localhost:3001/x" },
        { ...validPayload, sourceUrl: "http://127.0.0.1/x" },
        { ...validPayload, progressPct: null },
        { ...validPayload, campaignCategory: "kategori_ngawur" },
      ]) {
        const res = await handlers.POST(
          new Request("http://127.0.0.1:3001/api/marketing-schedule", {
            method: "POST",
            body: JSON.stringify(badBody),
          }),
        );
        expect(res.status, JSON.stringify(badBody)).toBe(400);
        assertPrivateHeaders(res);
      }

      expect(createItem).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
    });

    it("membuat jadwal baru (201), mendukung adoptParent atomik, dan memetakan konflik ke 409", async () => {
      activeUser = { id: "u-fadil", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "fadil" };
      const adoptedParent = sampleItem({
        id: PARENT_ID,
        title: "Promo IG Live",
        sourceType: "social_sync",
        sourcePlatform: "instagram",
        sourceRef: "ig:ABC123:sunset-grill:2026-07-01",
      });
      const childItem = sampleItem({ id: ITEM_ID, parentId: PARENT_ID, title: "Siapkan Banner Meja", itemKind: "task" });
      const createItem = vi.fn(async () => ({ item: childItem, adoptedParent }));
      const invalidate = vi.fn();

      const handlers = createMarketingScheduleHandlers({
        getUser: async () => activeUser,
        createItem,
        invalidate,
      });

      const res = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule", {
          method: "POST",
          body: JSON.stringify({
            outletKey: "sunset-grill",
            itemKind: "task",
            title: "Siapkan Banner Meja",
            startDate: "2026-07-01",
            endDate: "2026-07-03",
            status: "planned",
            progressPct: 0,
            adoptParent: {
              sourceRef: "ig:ABC123:sunset-grill:2026-07-01",
              outletKey: "sunset-grill",
              itemKind: "promo",
              title: "Promo IG Live",
              description: "Diskon 20%",
              startDate: "2026-07-01",
              endDate: "2026-07-15",
              status: "active",
              channel: "Instagram",
              sourcePlatform: "instagram",
              sourceUrl: "https://www.instagram.com/p/ABC123/",
            },
          }),
        }),
      );

      expect(res.status).toBe(201);
      assertPrivateHeaders(res);
      expect(await res.json()).toEqual({ ok: true, item: childItem, adoptedParent });
      expect(invalidate).toHaveBeenCalledWith(PROP_ID);

      // Konflik duplikat/OCC -> 409
      createItem.mockRejectedValueOnce(new ScheduleConflictError("Duplikat referensi"));
      const r409 = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule", {
          method: "POST",
          body: JSON.stringify({
            outletKey: "resort",
            itemKind: "promo",
            title: "Duplikat",
            startDate: "2026-07-01",
            endDate: "2026-07-02",
          }),
        }),
      );
      expect(r409.status).toBe(409);
      assertPrivateHeaders(r409);
    });

    it("mendukung vhpTargets & adoptDependsOn pada POST serta menolak > 30 target, harga negatif, dan adoptParent/adoptDependsOn identik (400)", async () => {
      activeUser = { id: "u-fadil", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "fadil" };
      const sampleTarget: ScheduleVhpTarget = {
        refKey: "pos:4:135",
        targetKind: "pos_menu",
        outletKey: "sunset-grill",
        code: "#135",
        name: "Grilled Snapper",
        deptNo: 4,
        deptName: "Sunset Grill",
        subgroupName: "SEAFOOD",
        unitPrice: 145000,
      };
      const adoptedDep = sampleItem({
        id: "33333333-3333-4333-8333-333333333333",
        title: "Promo Teaser IG",
        sourceType: "social_sync",
        sourcePlatform: "instagram",
        sourceRef: "ig:DEP001:sunset-grill:2026-07-01",
      });
      const createdChild = sampleItem({
        id: ITEM_ID,
        dependsOnId: adoptedDep.id,
        vhpTargets: [sampleTarget],
      });
      const createItem = vi.fn(async () => ({ item: createdChild, adoptedDependsOn: adoptedDep }));
      const invalidate = vi.fn();
      const handlers = createMarketingScheduleHandlers({
        getUser: async () => activeUser,
        createItem,
        invalidate,
      });

      const basePayload = {
        outletKey: "sunset-grill",
        itemKind: "promo",
        title: "Promo Seafood & Teaser",
        startDate: "2026-07-05",
        endDate: "2026-07-15",
        status: "planned",
        progressPct: 0,
      };

      // Tolak > 30 target VHP (400)
      const overLimitTargets = Array.from({ length: 31 }, (_, idx) => ({
        ...sampleTarget,
        refKey: `pos:4:${idx + 1}`,
        code: `#${idx + 1}`,
      }));
      const rOverLimit = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule", {
          method: "POST",
          body: JSON.stringify({ ...basePayload, vhpTargets: overLimitTargets }),
        }),
      );
      expect(rOverLimit.status).toBe(400);
      assertPrivateHeaders(rOverLimit);

      // Tolak harga katalog negatif (400)
      const rNegPrice = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule", {
          method: "POST",
          body: JSON.stringify({ ...basePayload, vhpTargets: [{ ...sampleTarget, unitPrice: -1000 }] }),
        }),
      );
      expect(rNegPrice.status).toBe(400);

      // Tolak adoptParent.sourceRef === adoptDependsOn.sourceRef (400)
      const sameAdopt = {
        sourceRef: "ig:SAME001:sunset-grill:2026-07-01",
        outletKey: "sunset-grill",
        itemKind: "promo",
        title: "Promo Sama",
        description: "",
        startDate: "2026-07-01",
        endDate: "2026-07-04",
        status: "active",
        channel: "Instagram",
        sourcePlatform: "instagram",
        sourceUrl: "https://www.instagram.com/p/SAME001/",
      };
      const rSameAdopt = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule", {
          method: "POST",
          body: JSON.stringify({ ...basePayload, adoptParent: sameAdopt, adoptDependsOn: sameAdopt }),
        }),
      );
      expect(rSameAdopt.status).toBe(400);
      expect(createItem).not.toHaveBeenCalled();

      // Sukses POST dengan vhpTargets (dideduplikasi) + adoptDependsOn -> 201 { ok: true, item, adoptedDependsOn }
      const rOk = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule", {
          method: "POST",
          body: JSON.stringify({
            ...basePayload,
            vhpTargets: [sampleTarget, sampleTarget],
            adoptDependsOn: {
              ...sameAdopt,
              sourceRef: "ig:DEP001:sunset-grill:2026-07-01",
              title: "Promo Teaser IG",
            },
          }),
        }),
      );
      expect(rOk.status).toBe(201);
      assertPrivateHeaders(rOk);
      expect(await rOk.json()).toEqual({ ok: true, item: createdChild, adoptedDependsOn: adoptedDep });
      expect(createItem).toHaveBeenCalledWith(
        PROP_ID,
        expect.objectContaining({
          vhpTargets: [sampleTarget],
          adoptDependsOn: expect.objectContaining({ sourceRef: "ig:DEP001:sunset-grill:2026-07-01" }),
        }),
        "fadil",
      );
      expect(invalidate).toHaveBeenCalledWith(PROP_ID);
    });
  });

  describe("PATCH & DELETE /api/marketing-schedule/[id]", () => {
    it("menjaga parentId/dependsOnId/sourceUrl pada PATCH parsial, menerima clear eksplisit null, dan mengembalikan 409 saat OCC mismatch", async () => {
      activeUser = { id: "u-farras", role: "admin", propertyId: PROP_ID, propertyName: "Sanghyang", username: "farras" };
      const receivedPatches: ScheduleItemPatchInput[] = [];
      const updateItem = vi.fn(async (_propId: string, _id: string, input: ScheduleItemPatchInput) => {
        receivedPatches.push(input);
        return sampleItem({ title: input.title ?? "Promo", version: input.version + 1 });
      });
      const invalidate = vi.fn();
      const handlers = createMarketingScheduleItemHandlers({
        getUser: async () => activeUser,
        updateItem,
        invalidate,
      });

      // UUID tidak valid -> 400
      const rBadId = await handlers.PATCH(
        new Request("http://127.0.0.1:3001/api/marketing-schedule/not-a-uuid", {
          method: "PATCH",
          body: JSON.stringify({ version: 1, title: "X" }),
        }),
        { params: Promise.resolve({ id: "not-a-uuid" }) },
      );
      expect(rBadId.status).toBe(400);

      // version boolean, progressPct null, URL lokal/loopback, dan campaignCategory invalid wajib ditolak HTTP 400
      for (const badPatch of [
        { version: true, title: "Boolean Version" },
        { version: 1, progressPct: null },
        { version: 1, sourceUrl: "http://localhost:3001/x" },
        { version: 1, sourceUrl: "http://127.0.0.1/x" },
        { version: 1, campaignCategory: "tidak_valid" },
      ]) {
        const res = await handlers.PATCH(
          new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}`, {
            method: "PATCH",
            body: JSON.stringify(badPatch),
          }),
          { params: Promise.resolve({ id: ITEM_ID }) },
        );
        expect(res.status, JSON.stringify(badPatch)).toBe(400);
        assertPrivateHeaders(res);
      }
      expect(updateItem).not.toHaveBeenCalled();

      // PATCH parsial tanpa parentId/dependsOnId/sourceUrl -> wajib tetap undefined (tidak menimpa DB menjadi null!)
      const rPartial = await handlers.PATCH(
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}`, {
          method: "PATCH",
          body: JSON.stringify({ version: 1, title: "Judul Diubah", progressPct: 60 }),
        }),
        { params: Promise.resolve({ id: ITEM_ID }) },
      );
      expect(rPartial.status).toBe(200);
      assertPrivateHeaders(rPartial);
      expect(receivedPatches[0].parentId).toBeUndefined();
      expect(receivedPatches[0].dependsOnId).toBeUndefined();
      expect(receivedPatches[0].sourceUrl).toBeUndefined();
      expect(receivedPatches[0].campaignCategory).toBeUndefined();
      expect(receivedPatches[0].vhpTargets).toBeUndefined();
      expect(receivedPatches[0].adoptParent).toBeUndefined();
      expect(receivedPatches[0].adoptDependsOn).toBeUndefined();
      expect(invalidate).toHaveBeenCalledWith(PROP_ID);

      // PATCH dengan parentId: null, campaignCategory, vhpTargets, dan adoptDependsOn diteruskan persis
      const vhpTarget: ScheduleVhpTarget = {
        refKey: "room_cat:6:SRD",
        targetKind: "room_category",
        outletKey: "resort",
        code: "SRD",
        name: "SANGHYANG DELUXE",
        deptNo: 0,
        deptName: "Front Office",
        subgroupName: "Jenis Kamar VHP",
        unitPrice: null,
      };
      const adoptDepBody = {
        sourceRef: "ig:PATCHDEP01:resort:2026-07-01",
        outletKey: "resort",
        itemKind: "promo",
        title: "Promo Induk Dep",
        description: "",
        startDate: "2026-07-01",
        endDate: "2026-07-05",
        status: "active",
        channel: "Instagram",
        sourcePlatform: "instagram",
        sourceUrl: "https://www.instagram.com/p/PATCHDEP01/",
      };
      const rClearParent = await handlers.PATCH(
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}`, {
          method: "PATCH",
          body: JSON.stringify({
            version: 2,
            parentId: null,
            campaignCategory: "paket_bundling",
            vhpTargets: [vhpTarget],
            adoptDependsOn: adoptDepBody,
          }),
        }),
        { params: Promise.resolve({ id: ITEM_ID }) },
      );
      expect(rClearParent.status).toBe(200);
      expect(receivedPatches[1].parentId).toBeNull();
      expect(receivedPatches[1].campaignCategory).toBe("paket_bundling");
      expect(receivedPatches[1].vhpTargets).toEqual([vhpTarget]);
      expect(receivedPatches[1].adoptDependsOn).toEqual(
        expect.objectContaining({ sourceRef: "ig:PATCHDEP01:resort:2026-07-01" }),
      );
      expect(receivedPatches[1].adoptParent).toBeUndefined();

      // PATCH dengan adoptParent & adoptDependsOn merujuk sourceRef sama -> 400
      const rBadPatchAdopt = await handlers.PATCH(
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}`, {
          method: "PATCH",
          body: JSON.stringify({
            version: 3,
            adoptParent: adoptDepBody,
            adoptDependsOn: adoptDepBody,
          }),
        }),
        { params: Promise.resolve({ id: ITEM_ID }) },
      );
      expect(rBadPatchAdopt.status).toBe(400);

      // PATCH dengan adoptParent saja diteruskan persis sementara vhpTargets tetap undefined
      const rAdoptParentPatch = await handlers.PATCH(
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}`, {
          method: "PATCH",
          body: JSON.stringify({
            version: 3,
            adoptParent: { ...adoptDepBody, sourceRef: "ig:PATCHPAR01:resort:2026-07-01" },
          }),
        }),
        { params: Promise.resolve({ id: ITEM_ID }) },
      );
      expect(rAdoptParentPatch.status).toBe(200);
      expect(receivedPatches[2].adoptParent).toEqual(
        expect.objectContaining({ sourceRef: "ig:PATCHPAR01:resort:2026-07-01" }),
      );
      expect(receivedPatches[2].vhpTargets).toBeUndefined();

      // OCC mismatch -> 409
      updateItem.mockRejectedValueOnce(new ScheduleConflictError());
      const r409 = await handlers.PATCH(
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}`, {
          method: "PATCH",
          body: JSON.stringify({ version: 1, title: "Usang" }),
        }),
        { params: Promise.resolve({ id: ITEM_ID }) },
      );
      expect(r409.status).toBe(409);
      assertPrivateHeaders(r409);

      // Tidak ditemukan -> 404, validasi siklus -> 400
      updateItem.mockRejectedValueOnce(new ScheduleNotFoundError());
      const r404 = await handlers.PATCH(
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}`, {
          method: "PATCH",
          body: JSON.stringify({ version: 1, title: "Hilang" }),
        }),
        { params: Promise.resolve({ id: ITEM_ID }) },
      );
      expect(r404.status).toBe(404);

      updateItem.mockRejectedValueOnce(new ScheduleValidationError("Hierarki jadwal tidak boleh membentuk siklus (loop)."));
      const rCycle = await handlers.PATCH(
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}`, {
          method: "PATCH",
          body: JSON.stringify({ version: 1, parentId: PARENT_ID }),
        }),
        { params: Promise.resolve({ id: ITEM_ID }) },
      );
      expect(rCycle.status).toBe(400);
    });

    it("mendukung DELETE lewat query ?version= atau body JSON, menolak versi tidak valid (400), OCC mismatch (409), GM/Direksi (403), dan mengembalikan archived: true untuk social_sync", async () => {
      const deleteItem = vi.fn(
        async (_propId: string, id: string, _version: number, _actorUsername: string) => {
          void _version;
          void _actorUsername;
          return { deletedId: id, archived: false };
        },
      );
      const invalidate = vi.fn();
      const handlers = createMarketingScheduleItemHandlers({
        getUser: async () => activeUser,
        deleteItem,
        invalidate,
      });

      // GM ditolak 403
      activeUser = { id: "u-gm", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "gm" };
      const rGm = await handlers.DELETE(
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}?version=1`, { method: "DELETE" }),
        { params: Promise.resolve({ id: ITEM_ID }) },
      );
      expect(rGm.status).toBe(403);

      // Staf berizin (devita)
      activeUser = { id: "u-devita", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "devita" };

      // Tanpa version / version <= 0 / pecahan -> 400
      for (const badReq of [
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}`, { method: "DELETE" }),
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}?version=0`, { method: "DELETE" }),
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}?version=1.5`, { method: "DELETE" }),
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}`, {
          method: "DELETE",
          body: JSON.stringify({ version: -2 }),
        }),
      ]) {
        const res = await handlers.DELETE(badReq, { params: Promise.resolve({ id: ITEM_ID }) });
        expect(res.status, badReq.url).toBe(400);
      }

      // Via query ?version=2 -> 200 (item manual -> archived: false)
      const rQuery = await handlers.DELETE(
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}?version=2`, { method: "DELETE" }),
        { params: Promise.resolve({ id: ITEM_ID }) },
      );
      expect(rQuery.status).toBe(200);
      assertPrivateHeaders(rQuery);
      expect(await rQuery.json()).toEqual({ ok: true, deletedId: ITEM_ID, archived: false });
      expect(deleteItem).toHaveBeenLastCalledWith(PROP_ID, ITEM_ID, 2, "devita");

      // Via body JSON { version: 3 } untuk item social_sync -> 200 dengan archived: true
      deleteItem.mockResolvedValueOnce({ deletedId: ITEM_ID, archived: true });
      const rBody = await handlers.DELETE(
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}`, {
          method: "DELETE",
          body: JSON.stringify({ version: 3 }),
        }),
        { params: Promise.resolve({ id: ITEM_ID }) },
      );
      expect(rBody.status).toBe(200);
      assertPrivateHeaders(rBody);
      expect(await rBody.json()).toEqual({ ok: true, deletedId: ITEM_ID, archived: true });
      expect(deleteItem).toHaveBeenLastCalledWith(PROP_ID, ITEM_ID, 3, "devita");
      expect(invalidate).toHaveBeenCalledTimes(2);

      // OCC mismatch -> 409
      deleteItem.mockRejectedValueOnce(new ScheduleConflictError());
      const r409 = await handlers.DELETE(
        new Request(`http://127.0.0.1:3001/api/marketing-schedule/${ITEM_ID}?version=1`, { method: "DELETE" }),
        { params: Promise.resolve({ id: ITEM_ID }) },
      );
      expect(r409.status).toBe(409);
      assertPrivateHeaders(r409);
    });
  });

  describe("POST /api/marketing-schedule/adopt-social", () => {
    const validAdoptBody = {
      sourceRef: "ig:DUCcsglD_6O:resort:2026-06-01",
      outletKey: "resort",
      itemKind: "promo",
      title: "Promo Liburan Juni",
      description: "Diskon kamar 20%",
      startDate: "2026-06-01",
      endDate: "2026-06-30",
      status: "active",
      channel: "Instagram",
      sourcePlatform: "instagram",
      sourceUrl: "https://www.instagram.com/sanghyangresort/p/DUCcsglD_6O/",
    };

    it("menolak anon (401), GM (403 read-only), owner/direksi (403), URL javascript: (400), dan mengadopsi item sosmed (200)", async () => {
      const adopted = sampleItem({
        id: PARENT_ID,
        outletKey: "resort",
        title: validAdoptBody.title,
        sourceType: "social_sync",
        sourcePlatform: "instagram",
        sourceRef: validAdoptBody.sourceRef,
        sourceUrl: validAdoptBody.sourceUrl,
      });
      const adoptItem = vi.fn(async () => adopted);
      const invalidate = vi.fn();
      const handlers = createMarketingScheduleAdoptHandlers({
        getUser: async () => activeUser,
        adoptItem,
        invalidate,
      });

      // Anon -> 401
      const r401 = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule/adopt-social", {
          method: "POST",
          body: JSON.stringify(validAdoptBody),
        }),
      );
      expect(r401.status).toBe(401);
      assertPrivateHeaders(r401);

      // GM -> 403 read-only
      activeUser = { id: "u-gm", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "gm" };
      const rGm = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule/adopt-social", {
          method: "POST",
          body: JSON.stringify(validAdoptBody),
        }),
      );
      expect(rGm.status).toBe(403);
      assertPrivateHeaders(rGm);
      expect(await rGm.json()).toEqual({ ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE });

      // Owner & Direksi -> 403
      for (const u of ["owner", "direksi"]) {
        activeUser = { id: `u-${u}`, role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: u };
        const r403 = await handlers.POST(
          new Request("http://127.0.0.1:3001/api/marketing-schedule/adopt-social", {
            method: "POST",
            body: JSON.stringify(validAdoptBody),
          }),
        );
        expect(r403.status, u).toBe(403);
        assertPrivateHeaders(r403);
        expect(await r403.json()).toEqual({ ok: false, error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE });
      }

      // Staf berizin dengan URL javascript:/localhost/127.0.0.1 -> 400
      activeUser = { id: "u-fadil", role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: "fadil" };
      for (const badUrl of ["javascript:alert(1)", "http://localhost:3001/x", "http://127.0.0.1/x"]) {
        const rBadUrl = await handlers.POST(
          new Request("http://127.0.0.1:3001/api/marketing-schedule/adopt-social", {
            method: "POST",
            body: JSON.stringify({ ...validAdoptBody, sourceUrl: badUrl }),
          }),
        );
        expect(rBadUrl.status, badUrl).toBe(400);
        assertPrivateHeaders(rBadUrl);
      }
      expect(adoptItem).not.toHaveBeenCalled();

      // Sukses -> 200 { ok: true, item }
      const rOk = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule/adopt-social", {
          method: "POST",
          body: JSON.stringify(validAdoptBody),
        }),
      );
      expect(rOk.status).toBe(200);
      assertPrivateHeaders(rOk);
      expect(await rOk.json()).toEqual({ ok: true, item: adopted });
      expect(adoptItem).toHaveBeenCalledWith(PROP_ID, { ...validAdoptBody, vhpTargets: [] }, "fadil");
      expect(invalidate).toHaveBeenCalledWith(PROP_ID);

      // Konflik -> 409
      adoptItem.mockRejectedValueOnce(new ScheduleConflictError());
      const r409 = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule/adopt-social", {
          method: "POST",
          body: JSON.stringify(validAdoptBody),
        }),
      );
      expect(r409.status).toBe(409);
      assertPrivateHeaders(r409);
    });
  });

  describe("POST /api/marketing-schedule/sync-social", () => {
    it("menolak anon (401), GM (403), owner/direksi (403), dan mengembalikan hasil sinkron idempoten (200) bagi staf dengan preloadedCollected", async () => {
      const collectedSnapshot = {
        candidates: [],
        metaConnectedAccounts: ["sanghyangresort"],
        metaNote: null,
        checkedAt: "2026-12-27T01:00:00.000Z",
      };
      const syncSocial = vi.fn(async () => ({
        created: 3,
        updated: 1,
        skipped: 2,
        trackedCount: 6,
        metaConnectedAccounts: ["sanghyangresort"],
        metaNote: null,
        checkedAt: "2026-12-27T01:00:00.000Z",
        collected: collectedSnapshot,
      }));
      const loadPayload = vi.fn(async (params: LoadMarketingScheduleParams) =>
        samplePayload({
          canEdit: params.canEdit,
          currentUsername: params.username,
          defaultOutletKey: params.defaultOutletKey,
        }),
      );
      const invalidate = vi.fn();

      const handlers = createMarketingScheduleSyncHandlers({
        getUser: async () => activeUser,
        syncSocial,
        loadPayload,
        invalidate,
      });

      // Anon -> 401
      expect(
        (await handlers.POST(new Request("http://127.0.0.1:3001/api/marketing-schedule/sync-social", { method: "POST" })))
          .status,
      ).toBe(401);

      // GM & Owner & Direksi -> 403
      for (const u of ["gm", "owner", "direksi"]) {
        activeUser = { id: `u-${u}`, role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: u };
        const res = await handlers.POST(
          new Request("http://127.0.0.1:3001/api/marketing-schedule/sync-social", { method: "POST" }),
        );
        expect(res.status, u).toBe(403);
        assertPrivateHeaders(res);
      }
      expect(syncSocial).not.toHaveBeenCalled();

      // Staf berizin (farras) -> 200
      activeUser = { id: "u-farras", role: "admin", propertyId: PROP_ID, propertyName: "Sanghyang", username: "farras" };
      const okRes = await handlers.POST(
        new Request("http://127.0.0.1:3001/api/marketing-schedule/sync-social", { method: "POST" }),
      );
      expect(okRes.status).toBe(200);
      assertPrivateHeaders(okRes);
      const body = (await okRes.json()) as {
        ok: boolean;
        created: number;
        updated: number;
        skipped: number;
        metaNote: string | null;
        data: MarketingSchedulePayload;
      };
      expect(body.ok).toBe(true);
      expect(body.created).toBe(3);
      expect(body.updated).toBe(1);
      expect(body.skipped).toBe(2);
      expect(body.metaNote).toBeNull();
      expect(body.data.items).toHaveLength(1);
      expect(syncSocial).toHaveBeenCalledWith(PROP_ID, "farras");
      expect(loadPayload).toHaveBeenCalledWith(
        expect.objectContaining({
          propertyId: PROP_ID,
          username: "farras",
          preloadedCollected: collectedSnapshot,
        }),
      );
      expect(invalidate).toHaveBeenCalledWith(PROP_ID);
    });
  });

  describe("GET /api/marketing-schedule/vhp-catalog", () => {
    const sampleCatalog: VhpCampaignCatalog = {
      source: "vhp_cloud_readonly",
      syncedAt: "2026-12-26T14:08:52.809Z",
      businessDate: "2026-12-26",
      roomCategoryCount: 1,
      posMenuCount: 1,
      packageAndRateCount: 0,
      items: [
        {
          refKey: "room_cat:6:SRD",
          targetKind: "room_category",
          outletKey: "resort",
          code: "SRD",
          name: "SANGHYANG DELUXE",
          deptNo: 0,
          deptName: "Front Office",
          subgroupName: "Jenis Kamar VHP",
          unitPrice: null,
          roomCapacity: { saleable: 22, maxRooms: 22, ooo: 0 },
          hasRecipe: false,
          recentSoldQty: 0,
        },
        {
          refKey: "pos:4:135",
          targetKind: "pos_menu",
          outletKey: "sunset-grill",
          code: "#135",
          name: "Grilled Snapper",
          deptNo: 4,
          deptName: "Sunset Grill",
          subgroupName: "SEAFOOD",
          unitPrice: 145000,
          roomCapacity: null,
          hasRecipe: true,
          recentSoldQty: 42,
        },
      ],
      countsByOutlet: {
        "all-outlets": 2,
        resort: 1,
        "sunset-grill": 1,
        dbistro: 0,
        dbar: 0,
        "dragon-beach-club": 0,
        dspa: 0,
        banquet: 0,
        "sport-recreation": 0,
      },
    };

    it("menolak anon (401), owner & direksi (403), mengizinkan gm/rahadika/farras (200) dengan header privat, dan mengembalikan 500 saat galat DB", async () => {
      const loadCatalog = vi.fn(async () => sampleCatalog);
      const handlers = createMarketingScheduleVhpCatalogHandlers({
        getUser: async () => activeUser,
        loadCatalog,
      });

      // Anon -> 401
      const r401 = await handlers.GET(new Request("http://127.0.0.1:3001/api/marketing-schedule/vhp-catalog"));
      expect(r401.status).toBe(401);
      assertPrivateHeaders(r401);

      // Owner & Direksi -> 403
      for (const u of ["owner", "direksi"]) {
        activeUser = { id: `u-${u}`, role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: u };
        const r403 = await handlers.GET(new Request("http://127.0.0.1:3001/api/marketing-schedule/vhp-catalog"));
        expect(r403.status, u).toBe(403);
        assertPrivateHeaders(r403);
        expect(await r403.json()).toEqual({ ok: false, error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE });
      }
      expect(loadCatalog).not.toHaveBeenCalled();

      // GM, rahadika, farras -> 200 dengan header no-store & noindex
      for (const u of ["gm", "rahadika", "farras"]) {
        activeUser = { id: `u-${u}`, role: "staff", propertyId: PROP_ID, propertyName: "Sanghyang", username: u };
        const r200 = await handlers.GET(new Request("http://127.0.0.1:3001/api/marketing-schedule/vhp-catalog"));
        expect(r200.status, u).toBe(200);
        assertPrivateHeaders(r200);
        expect(await r200.json()).toEqual({ ok: true, data: sampleCatalog });
      }
      expect(loadCatalog).toHaveBeenCalledTimes(3);
      expect(loadCatalog).toHaveBeenLastCalledWith(PROP_ID);

      // Galat DB tak terduga -> 500
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        loadCatalog.mockRejectedValueOnce(new Error("pg connection lost"));
        const r500 = await handlers.GET(new Request("http://127.0.0.1:3001/api/marketing-schedule/vhp-catalog"));
        expect(r500.status).toBe(500);
        assertPrivateHeaders(r500);
        expect(await r500.json()).toEqual({
          ok: false,
          error: "Gagal memuat katalog menu dan jenis kamar VHP Cloud.",
        });
      } finally {
        errorSpy.mockRestore();
      }
    });
  });
});
