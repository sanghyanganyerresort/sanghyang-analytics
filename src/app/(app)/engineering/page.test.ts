import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeptMaterialRequest, EngAccess, EngJob, EngJobDetail } from "@/lib/engineering/queries";

const runtime = vi.hoisted(() => ({
  user: { id: "u-1", role: "admin", propertyId: "prop-1", propertyName: "Sanghyang Indah Spa Resort", username: "demon" } as {
    id: string;
    role: string;
    propertyId: string | null;
    propertyName: string | null;
    username: string;
  } | null,
  access: { schemaReady: true, isAdmin: true, canCreateWo: true, canEngineer: true, canView: true } as EngAccess,
  detail: null as EngJobDetail | null,
  redirects: [] as string[],
  myJobs: [] as EngJob[],
  myJobsArgs: [] as [string, string][],
  allJobs: [] as EngJob[],
  allJobsArgs: [] as string[],
  mrResult: { schemaPending: false, items: [] as DeptMaterialRequest[] },
  mrArgs: [] as [string, string, boolean][],
  ownDetail: null as { job: EngJob; events: EngJobDetail["events"] } | null,
  ownDetailArgs: [] as [string, string, string][],
  jobDetailCalls: 0,
  stockCalls: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    runtime.redirects.push(url);
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/actions/engineering", () => new Proxy({}, { get: () => async () => ({ ok: true, message: "" }) }));
vi.mock("@/lib/actions/vhp-inventory", () => ({
  searchVhpMasterItemsAction: async () => ({ ok: true, data: { schemaReady: true, items: [], total: 0 } }),
}));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => runtime.user,
}));
vi.mock("@/lib/engineering/queries", () => ({
  getEngAccess: async () => runtime.access,
  listJobs: async () => [],
  listMyWorkOrders: async (propertyId: string, username: string) => {
    runtime.myJobsArgs.push([propertyId, username]);
    return runtime.myJobs;
  },
  listAllWorkOrders: async (propertyId: string) => {
    runtime.allJobsArgs.push(propertyId);
    return runtime.allJobs;
  },
  listMaterialRequests: async (propertyId: string, viewerUsername: string, canViewAll: boolean) => {
    runtime.mrArgs.push([propertyId, viewerUsername, canViewAll]);
    return runtime.mrResult;
  },
  getStandaloneMrForPrint: async () => null,
  getJobDetail: async () => {
    runtime.jobDetailCalls += 1;
    return runtime.detail;
  },
  getMyWorkOrderDetail: async (propertyId: string, id: string, username: string) => {
    runtime.ownDetailArgs.push([propertyId, id, username]);
    return runtime.ownDetail;
  },
  getEngStockSnapshot: async () => {
    runtime.stockCalls += 1;
    return { items: [], monthOpened: true, monthMode: "web", priceByCode: {} };
  },
  getBappSignerDefaults: async () => ({
    maker_name: null,
    maker_title: null,
    checker_name: null,
    checker_title: null,
    manager_name: null,
    manager_title: null,
  }),
}));

import { PillLink } from "@/components/skeuo/ui";
import { availableActions } from "@/lib/engineering/model";
import { BackLink, BackToDailyInventory, ProgressStepper } from "./parts";
import { EngineeringJobs } from "../data-sheets/engineering-jobs";
import EngineeringPage from "./page";
import NewEngineeringDocPage from "./baru/page";
import { WoForm } from "./baru/wo-form";
import { RabForm } from "./baru/rab-form";
import EngineeringJobPage from "./[id]/page";
import MyWorkOrdersPage from "./saya/page";
import MaterialRequestsPage from "./mr/page";
import NewMaterialRequestPage from "./mr/baru/page";
import { DeptMrForm } from "./mr/baru/mr-form";
import { BappForm, bappLinesField, JobActions, NoMaterialForm, noMaterialReasonError, type BappPrep, type MrPrep } from "./[id]/job-actions";

const renderHtml = (node: ReactNode): string => renderToStaticMarkup(node as ReactElement).replace(/<!-- -->/g, "");

/** JSON dump of rendered text; element types are dropped because next/link's module object is circular. */
const dumpTree = (node: ReactNode): string => JSON.stringify(node, (key, value) => (key === "type" || key === "_owner" ? undefined : value));

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: Array<ReactElement<Record<string, unknown>>> = [],
): Array<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) out.push(el);
  const children = el.props.children as ReactNode;
  if (children) findElements(children, predicate, out);
  return out;
}

describe("Engineering: redirect /engineering ke tab Daily Inventory, visibilitas tombol Buat WO / Buat RAB, dan mrPrep", () => {
  beforeEach(() => {
    runtime.user = { id: "u-demon", role: "admin", propertyId: "prop-1", propertyName: "Sanghyang", username: "demon" };
    runtime.access = { schemaReady: true, isAdmin: true, canCreateWo: true, canEngineer: true, canView: true };
    runtime.detail = null;
    runtime.redirects = [];
    runtime.myJobs = [];
    runtime.myJobsArgs = [];
    runtime.allJobs = [];
    runtime.allJobsArgs = [];
    runtime.mrResult = { schemaPending: false, items: [] };
    runtime.mrArgs = [];
    runtime.ownDetail = null;
    runtime.ownDetailArgs = [];
    runtime.jobDetailCalls = 0;
    runtime.stockCalls = 0;
  });

  it("mengalihkan /engineering ke /data-sheets?tab=eng&view=jobs untuk akun operasional, dan ke / untuk Direksi (direksi)", async () => {
    await expect(EngineeringPage()).rejects.toThrow("NEXT_REDIRECT:/data-sheets?tab=eng&view=jobs");
    expect(runtime.redirects).toEqual(["/data-sheets?tab=eng&view=jobs"]);

    for (const username of ["direksi"]) {
      runtime.redirects = [];
      runtime.user = { id: `u-${username}`, role: "admin", propertyId: "prop-1", propertyName: "Sanghyang", username };
      await expect(EngineeringPage(), username).rejects.toThrow("NEXT_REDIRECT:/");
      expect(runtime.redirects, username).toEqual(["/"]);
    }
  });

  it("EngineeringJobs hanya menampilkan Buat RAB untuk akun Engineering; Buat WO pindah ke baris tab Daily Inventory", () => {
    const tree = EngineeringJobs({
      data: { state: "ready", jobs: [], today: "2026-12-07", canCreateWo: true, canEngineer: true },
    });
    const links = findElements(tree, (el) => el.type === PillLink);
    expect(links.map((l) => l.props.href)).toEqual(["/engineering/baru?jenis=rab"]);
  });

  it("Buat RAB tetap untuk Engineering; akun non-Engineering tidak melihat tombol apa pun di daftar Pekerjaan", async () => {
    const withoutWo = EngineeringJobs({
      data: { state: "ready", jobs: [], today: "2026-12-07", canCreateWo: false, canEngineer: true },
    });
    expect(findElements(withoutWo, (el) => el.type === PillLink).map((l) => l.props.href)).toEqual(["/engineering/baru?jenis=rab"]);

    runtime.user = { id: "u-devita", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "devita" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: true, canView: true };
    await expect(NewEngineeringDocPage({ searchParams: Promise.resolve({ jenis: "wo" }) })).rejects.toThrow("NEXT_NOT_FOUND");
    const rabPage = await NewEngineeringDocPage({ searchParams: Promise.resolve({ jenis: "rab" }) });
    expect(findElements(rabPage, (el) => el.type === RabForm)).toHaveLength(1);

    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: true, canView: true };
    const nonEngineer = EngineeringJobs({
      data: { state: "ready", jobs: [], today: "2026-12-07", canCreateWo: true, canEngineer: false },
    });
    expect(findElements(nonEngineer, (el) => el.type === PillLink)).toHaveLength(0);
    const woPage = await NewEngineeringDocPage({ searchParams: Promise.resolve({ jenis: "wo" }) });
    expect(findElements(woPage, (el) => el.type === WoForm)).toHaveLength(1);
  });

  it("menyembunyikan tombol Buat WO dan Buat RAB untuk akun read-only (gm / owner)", () => {
    const roTree = EngineeringJobs({
      data: { state: "ready", jobs: [], today: "2026-12-07", canCreateWo: false, canEngineer: false },
    });
    expect(findElements(roTree, (el) => el.type === PillLink)).toHaveLength(0);
  });

  it("mengirim mrPrep dari baris RAB ke JobActions saat RAB belum memiliki MR", async () => {
    runtime.detail = {
      job: {
        id: "11111111-1111-4111-8111-111111111111",
        kind: "rab",
        number: "RAB/2026/12/0001",
        job_date: "2026-12-06",
        department: "BISTRO",
        department_other: null,
        location: "Dapur Bistro",
        title: "Meja Cuci Piring",
        details: null,
        classification: null,
        requested_by: null,
        drawing_code: "WS-01",
        dimension: null,
        status: "masuk",
        executor: null,
        due_date: null,
        completed_at: null,
        created_by: "devita",
        created_at: "2026-12-06T03:00:00Z",
        updated_at: "2026-12-06T03:00:00Z",
        version: 1,
      },
      events: [],
      rabLines: [
        { line_no: 1, section: "Struktur", description: "Semen", specification: "50kg", volume: 3, unit: "sak", unit_price: 75000 },
      ],
      woLines: [],
      mrs: [],
      spk: null,
      spks: [],
      bapp: null,
      stockUsage: [],
    };

    const tree = await EngineeringJobPage({ params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }) });
    const [actionsEl] = findElements(tree, (el) => el.type === JobActions);
    expect(actionsEl).toBeDefined();
    expect(actionsEl!.props.mrPrep as MrPrep).toEqual({
      lines: [{ description: "Semen (50kg)", quantity: 3, unit: "sak" }],
      truncatedCount: 0,
    });
  });

  it("mengirim mrPrep dari baris barang WO dan merender tabel rincian barang + Other di detail WO", async () => {
    runtime.detail = {
      job: {
        id: "22222222-2222-4222-8222-222222222222",
        kind: "wo",
        number: "WO/2026/12/0001",
        job_date: "2026-12-07",
        department: "OTHER",
        department_other: "Accounting",
        location: "Ruang Finance",
        title: "TES - Ganti lampu",
        details: null,
        classification: "normal",
        requested_by: "Budi",
        drawing_code: null,
        dimension: null,
        status: "diterima",
        executor: null,
        due_date: "2026-12-10",
        completed_at: null,
        created_by: "demon",
        created_at: "2026-12-07T03:00:00Z",
        updated_at: "2026-12-07T03:00:00Z",
        version: 2,
      },
      events: [],
      rabLines: [],
      woLines: [{ line_no: 1, description: "Lampu LED 12W", quantity: 2, unit: "pcs", unit_price: 35000 }],
      mrs: [],
      spk: null,
      spks: [],
      bapp: null,
      stockUsage: [],
    };

    const tree = await EngineeringJobPage({ params: Promise.resolve({ id: "22222222-2222-4222-8222-222222222222" }) });
    const [actionsEl] = findElements(tree, (el) => el.type === JobActions);
    expect(actionsEl!.props.mrPrep as MrPrep).toEqual({
      lines: [{ description: "Lampu LED 12W", quantity: 2, unit: "pcs" }],
      truncatedCount: 0,
    });
    const [rincianEl] = findElements(tree, (el) => typeof el.type === "function" && el.type.name === "Rincian");
    expect(rincianEl).toBeDefined();
    const rincianTree = (rincianEl!.type as (p: Record<string, unknown>) => ReactNode)(rincianEl!.props);
    const tables = findElements(rincianTree, (el) => el.type === "table");
    expect(tables).toHaveLength(1);
    const textDump = JSON.stringify(rincianTree);
    expect(textDump).toContain("Lainnya — Accounting");
    expect(textDump).toContain("Lampu LED 12W");
    expect(textDump).toContain("Nama barang");
    expect(textDump).toContain("Unit price");
  });

  it("merender seluruh kartu SPK dengan tautan cetak masing-masing dan menggabungkan semua SPK ke bappPrep pada RAB", async () => {
    const spk1 = {
      id: "33333333-3333-4333-8333-333333333331",
      number: "SPK/2026/12/0001",
      spk_date: "2026-12-05",
      vendor_name: "CV Bangun",
      vendor_phone: null,
      vendor_address: null,
      work_title: "Pekerjaan Struktur",
      work_days: 5,
      payment_days: 7,
      bank_name: null,
      bank_account: null,
      bank_holder: null,
      contact_person: null,
      giver_name: null,
      lines: [{ line_no: 1, scope: "Cor beton", quantity: 2, unit: "m3", unit_price: 500000 }],
    };
    const spk2 = {
      id: "33333333-3333-4333-8333-333333333332",
      number: "SPK/2026/12/0002",
      spk_date: "2026-12-07",
      vendor_name: "CV Listrik",
      vendor_phone: null,
      vendor_address: null,
      work_title: "Instalasi Listrik",
      work_days: 3,
      payment_days: 7,
      bank_name: null,
      bank_account: null,
      bank_holder: null,
      contact_person: null,
      giver_name: null,
      lines: [{ line_no: 1, scope: "Tarik kabel NYM", quantity: 10, unit: "mtr", unit_price: 25000 }],
    };
    runtime.detail = {
      job: {
        id: "11111111-1111-4111-8111-111111111111",
        kind: "rab",
        number: "RAB/2026/12/0001",
        job_date: "2026-12-04",
        department: "BISTRO",
        department_other: null,
        location: "Dapur Bistro",
        title: "Renovasi Dapur Bistro",
        details: null,
        classification: null,
        requested_by: null,
        drawing_code: "WS-01",
        dimension: null,
        status: "dikerjakan",
        executor: "vendor",
        due_date: null,
        completed_at: null,
        created_by: "devita",
        created_at: "2026-12-04T03:00:00Z",
        updated_at: "2026-12-07T03:00:00Z",
        version: 4,
      },
      events: [],
      rabLines: [],
      woLines: [],
      mrs: [],
      spk: spk1,
      spks: [spk1, spk2],
      bapp: null,
      stockUsage: [],
    };

    const tree = await EngineeringJobPage({ params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }) });
    const [actionsEl] = findElements(tree, (el) => el.type === JobActions);
    expect(actionsEl!.props.actions).toContain("create_spk");
    expect(actionsEl!.props.actions).toContain("create_bapp");
    const bappPrep = actionsEl!.props.bappPrep as BappPrep;
    expect(bappPrep.spkNumbers).toEqual(["SPK/2026/12/0001", "SPK/2026/12/0002"]);
    expect(bappPrep.spkDate).toBe("2026-12-07");
    expect(bappPrep.workTitle).toBe("Renovasi Dapur Bistro");
    expect(bappPrep.workerName).toBe("CV Bangun, CV Listrik");
    expect(bappPrep.spkLines).toEqual([
      { scope: "Cor beton", quantity: 2, unit: "m3", unitPrice: 500000 },
      { scope: "Tarik kabel NYM", quantity: 10, unit: "mtr", unitPrice: 25000 },
    ]);

    const [dokumenEl] = findElements(tree, (el) => typeof el.type === "function" && el.type.name === "Dokumen");
    expect(dokumenEl).toBeDefined();
    const dokumenTree = (dokumenEl!.type as (p: Record<string, unknown>) => ReactNode)(dokumenEl!.props);
    const hrefs = findElements(dokumenTree, (el) => typeof el.props.href === "string").map((el) => el.props.href);
    expect(hrefs).toContain(`/cetak/engineering/spk/11111111-1111-4111-8111-111111111111?spk=${spk1.id}`);
    expect(hrefs).toContain(`/cetak/engineering/spk/11111111-1111-4111-8111-111111111111?spk=${spk2.id}`);
  });

  it("formulir WO tidak lagi meminta rincian barang (pemilik, 10 Des 2026)", () => {
    const form = readFileSync(join(process.cwd(), "src/app/(app)/engineering/baru/wo-form.tsx"), "utf8");
    expect(form).not.toContain("Rincian barang / kebutuhan");
    expect(form).not.toContain("Unit price");
    expect(form).not.toMatch(/\blines\b/);
  });

  it("formulir WO: Kembali ke Daily Inventory menuju /data-sheets bagi peminta dan tab Engineering bagi akun Engineering, plus tautan Riwayat WO", async () => {
    runtime.user = { id: "u-awi", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "awi" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
    const page = await NewEngineeringDocPage({ searchParams: Promise.resolve({}) });
    const [form] = findElements(page, (el) => el.type === WoForm);
    expect(form.props).toMatchObject({ canView: false, backHref: "/data-sheets" });
    const [back] = findElements(page, (el) => el.type === BackToDailyInventory);
    expect(back.props.href).toBe("/data-sheets");
    const dump = dumpTree(page);
    expect(dump).toContain("Riwayat WO");
    expect(dump).not.toContain("WO Saya");
    expect(findElements(page, (el) => typeof el.props.href === "string").map((el) => el.props.href)).toContain("/engineering/saya");

    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: true, canView: true };
    const viewerPage = await NewEngineeringDocPage({ searchParams: Promise.resolve({ jenis: "wo" }) });
    const [viewerForm] = findElements(viewerPage, (el) => el.type === WoForm);
    expect(viewerForm.props).toMatchObject({ canView: true, backHref: "/data-sheets?tab=eng&view=jobs" });
    const [viewerBack] = findElements(viewerPage, (el) => el.type === BackToDailyInventory);
    expect(viewerBack.props.href).toBe("/data-sheets?tab=eng&view=jobs");
    expect(findElements(viewerPage, (el) => typeof el.props.href === "string").map((el) => el.props.href)).toContain("/engineering/saya");
  });

  it("gm tidak bisa membuka formulir WO (notFound) tetapi bisa memantau semua WO di Riwayat WO baca-saja, sedangkan Direksi dialihkan ke / di semua rute Engineering", async () => {
    runtime.user = { id: "u-gm", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "gm" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: false, canView: true };
    runtime.allJobs = [
      {
        id: "44444444-4444-4444-8444-444444444499",
        kind: "wo",
        number: "WO/2026/12/0099",
        job_date: "2026-12-14",
        department: "OTHER",
        department_other: "Main Kitchen",
        location: "Main Kitchen",
        title: "Chiller kurang dingin",
        details: null,
        classification: "urgent",
        requested_by: "Gita",
        drawing_code: null,
        dimension: null,
        status: "masuk",
        executor: null,
        due_date: "2026-12-14",
        completed_at: null,
        received_at: null,
        created_by: "gita",
        created_at: "2026-12-14T02:00:00Z",
        updated_at: "2026-12-14T02:00:00Z",
        version: 1,
      },
    ];
    await expect(NewEngineeringDocPage({ searchParams: Promise.resolve({ jenis: "wo" }) }), "gm").rejects.toThrow("NEXT_NOT_FOUND");
    const gmHistory = await MyWorkOrdersPage({ searchParams: Promise.resolve({}) });
    expect(runtime.allJobsArgs).toEqual(["prop-1"]);
    expect(runtime.myJobsArgs).toHaveLength(0);
    const gmHtml = renderHtml(gmHistory);
    expect(gmHtml).toContain("Riwayat Semua WO");
    expect(gmHtml).toContain("Chiller kurang dingin");
    expect(gmHtml).toContain("Pembuat");
    expect(gmHtml).toContain("gita");
    expect(gmHtml).not.toContain("Buat WO");
    expect(findElements(gmHistory, (el) => el.props.href === "/engineering/baru")).toHaveLength(0);

    // Akun Marketing (fadil) tanpa hak WO maupun canView tetap ditolak (notFound)
    runtime.allJobsArgs = [];
    runtime.user = { id: "u-fadil", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "fadil" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: false, canView: false };
    await expect(MyWorkOrdersPage({ searchParams: Promise.resolve({}) }), "fadil").rejects.toThrow("NEXT_NOT_FOUND");

    for (const username of ["direksi"]) {
      runtime.redirects = [];
      runtime.user = { id: `u-${username}`, role: "admin", propertyId: "prop-1", propertyName: "Sanghyang", username };
      runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: false, canView: false };
      await expect(NewEngineeringDocPage({ searchParams: Promise.resolve({ jenis: "wo" }) }), username).rejects.toThrow(
        "NEXT_REDIRECT:/",
      );
      await expect(MyWorkOrdersPage({ searchParams: Promise.resolve({}) }), username).rejects.toThrow("NEXT_REDIRECT:/");
      await expect(
        EngineeringJobPage({ params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }) }),
        username,
      ).rejects.toThrow("NEXT_REDIRECT:/");
      expect(runtime.redirects, username).toEqual(["/", "/", "/"]);
    }
    expect(runtime.myJobsArgs).toHaveLength(0);
    expect(runtime.jobDetailCalls).toBe(0);
  });

  it("Riwayat WO menampilkan WO rekan 1 divisi (Kitchen: dian melihat WO gita; Engineering: farhan melihat WO devita) beserta kolom Pembuat", async () => {
    const sample = (overrides: Partial<EngJob>): EngJob => ({
      id: "44444444-4444-4444-8444-444444444451",
      kind: "wo",
      number: "WO/2026/12/0015",
      job_date: "2026-12-14",
      department: "OTHER",
      department_other: "Main Kitchen",
      location: "Main Kitchen",
      title: "Kompor 4 tungku macet",
      details: null,
      classification: "normal",
      requested_by: "Gita",
      drawing_code: null,
      dimension: null,
      status: "masuk",
      executor: null,
      due_date: "2026-12-17",
      completed_at: null,
      received_at: null,
      created_by: "gita",
      created_at: "2026-12-14T02:00:00Z",
      updated_at: "2026-12-14T02:00:00Z",
      version: 1,
      ...overrides,
    });

    runtime.user = { id: "u-dian", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "dian" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
    runtime.myJobs = [sample({})];
    const dianTree = await MyWorkOrdersPage({ searchParams: Promise.resolve({}) });
    expect(runtime.myJobsArgs).toEqual([["prop-1", "dian"]]);
    expect(runtime.allJobsArgs).toHaveLength(0);
    const dianHtml = renderHtml(dianTree);
    expect(dianHtml).toContain("Pembuat");
    expect(dianHtml).toContain("Dibuat oleh ");
    expect(dianHtml).toContain("gita");
    expect(dianHtml).toContain("Rekan satu divisi");
    expect(dianHtml).toContain("Buat WO");

    // Engineering (farhan/devita): di Riwayat WO tetap memakai listMyWorkOrders (WO buatan farhan & devita), bukan listAllWorkOrders
    runtime.myJobsArgs = [];
    runtime.allJobsArgs = [];
    runtime.user = { id: "u-farhan", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "farhan" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: true, canView: true };
    runtime.myJobs = [sample({ id: "44444444-4444-4444-8444-444444444452", created_by: "devita", title: "Panel genset" })];
    const farhanTree = await MyWorkOrdersPage({ searchParams: Promise.resolve({}) });
    expect(runtime.myJobsArgs).toEqual([["prop-1", "farhan"]]);
    expect(runtime.allJobsArgs).toHaveLength(0);
    const farhanHtml = renderHtml(farhanTree);
    expect(farhanHtml).toContain("Pembuat");
    expect(farhanHtml).toContain("devita");
  });

  it("Riwayat WO untuk Pak Trian (trian) menampilkan seluruh WO lintas departemen beserta Pembuat dan tombol Buat WO", async () => {
    runtime.user = { id: "u-trian", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "trian" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: true };
    runtime.allJobs = [
      {
        id: "44444444-4444-4444-8444-444444444461",
        kind: "wo",
        number: "WO/2026/12/0021",
        job_date: "2026-12-14",
        department: "OTHER",
        department_other: "Main Kitchen",
        location: "Main Kitchen",
        title: "Exhaust kitchen bising",
        details: null,
        classification: "normal",
        requested_by: "Gita",
        drawing_code: null,
        dimension: null,
        status: "diterima",
        executor: null,
        due_date: "2026-12-17",
        completed_at: null,
        received_at: "2026-12-14T03:00:00Z",
        created_by: "gita",
        created_at: "2026-12-14T02:00:00Z",
        updated_at: "2026-12-14T03:00:00Z",
        version: 2,
      },
      {
        id: "44444444-4444-4444-8444-444444444462",
        kind: "wo",
        number: "WO/2026/12/0022",
        job_date: "2026-12-14",
        department: "SPA",
        department_other: null,
        location: "Ruang Treatment 2",
        title: "Pemanas air spa mati",
        details: null,
        classification: "urgent",
        requested_by: "Meli",
        drawing_code: null,
        dimension: null,
        status: "masuk",
        executor: null,
        due_date: "2026-12-14",
        completed_at: null,
        received_at: null,
        created_by: "meli",
        created_at: "2026-12-14T02:30:00Z",
        updated_at: "2026-12-14T02:30:00Z",
        version: 1,
      },
    ];
    const tree = await MyWorkOrdersPage({ searchParams: Promise.resolve({}) });
    expect(runtime.allJobsArgs).toEqual(["prop-1"]);
    expect(runtime.myJobsArgs).toHaveLength(0);
    const html = renderHtml(tree);
    expect(html).toContain("Riwayat Semua WO");
    expect(html).toContain("Semua Work Order dari seluruh departemen");
    expect(html).toContain("Exhaust kitchen bising");
    expect(html).toContain("Pemanas air spa mati");
    expect(html).toContain("gita");
    expect(html).toContain("Meli Indriani");
    expect(html).toContain("Buat WO");
  });

  it("Riwayat WO menampilkan WO buatan sendiri dengan jam masuk, departemen, langkah, batas selesai, Tgl Terima, dan tautan detail", async () => {
    runtime.user = { id: "u-awi", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "awi" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
    const base = {
      kind: "wo" as const,
      department: "ROOM" as const,
      department_other: null,
      details: null,
      classification: "normal" as const,
      requested_by: null,
      drawing_code: null,
      dimension: null,
      executor: null,
      completed_at: null,
      created_by: "awi",
      updated_at: "2026-12-10T02:00:00Z",
      version: 1,
    };
    runtime.myJobs = [
      { ...base, id: "44444444-4444-4444-8444-444444444441", number: "WO/2026/12/0007", job_date: "2026-12-10", location: "Kamar 207", title: "AC bocor", status: "masuk", due_date: "2026-12-13", created_at: "2026-12-10T02:00:00Z", received_at: null },
      { ...base, id: "44444444-4444-4444-8444-444444444442", number: "WO/2026/12/0003", job_date: "2026-12-08", location: "Lobby", title: "Lampu mati", status: "diterima", due_date: "2026-12-11", created_at: "2026-12-08T02:00:00Z", received_at: "2026-12-08T04:30:00Z" },
    ];
    const tree = await MyWorkOrdersPage({ searchParams: Promise.resolve({ tersimpan: "44444444-4444-4444-8444-444444444441" }) });
    expect(runtime.myJobsArgs).toEqual([["prop-1", "awi"]]);
    const html = renderHtml(tree);
    for (const text of [
      "Riwayat WO",
      "No. WO",
      "Masuk",
      "Departemen",
      "Masalah",
      "Status",
      "Batas selesai",
      "Tgl Terima",
      "Room",
      "AC bocor",
      "Belum diterima",
      "Langkah 1 dari 6 · Menunggu diterima Engineering",
      "Langkah 2 dari 6 · Diterima, sedang dicek",
      "10 Des 2026, 09.00 WIB",
      "08 Des 2026, 11.30 WIB",
    ]) {
      expect(html, text).toContain(text);
    }
    expect(html).not.toContain("WO Saya");
    expect(html).toContain("sudah terkirim ke Engineering");
    const [back] = findElements(tree, (el) => el.type === BackToDailyInventory);
    expect(back.props.href).toBe("/data-sheets");
    const hrefs = [...new Set([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]))];
    expect(hrefs).toEqual([
      "/data-sheets",
      "/engineering/baru",
      "/engineering/44444444-4444-4444-8444-444444444441",
      "/engineering/44444444-4444-4444-8444-444444444442",
    ]);
    // Istilah Engineering tidak dipakai di halaman peminta.
    expect(html).not.toContain("cek stok");
  });

  it("Riwayat WO di ponsel: kartu yang seluruhnya bisa disentuh; di layar lebar tabel dengan judul masalah sebagai tautan", async () => {
    runtime.user = { id: "u-awi", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "awi" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
    runtime.myJobs = [
      {
        id: "44444444-4444-4444-8444-444444444443",
        kind: "wo",
        number: "WO/2026/12/0011",
        job_date: "2026-12-10",
        department: "ROOM",
        department_other: null,
        location: "Kamar 101",
        title: "Kran bocor",
        details: null,
        classification: "normal",
        requested_by: null,
        drawing_code: null,
        dimension: null,
        status: "menunggu_acc_mr",
        executor: null,
        due_date: "2026-12-13",
        completed_at: null,
        received_at: "2026-12-10T03:00:00Z",
        created_by: "awi",
        created_at: "2026-12-10T02:00:00Z",
        updated_at: "2026-12-10T02:00:00Z",
        version: 3,
      },
    ];
    const tree = await MyWorkOrdersPage({ searchParams: Promise.resolve({}) });
    const html = renderHtml(tree);
    expect(html).toMatch(/<ul[^>]*data-wo-cards[^>]*class="[^"]*sm:hidden/);
    const cardsHtml = html.slice(html.indexOf("data-wo-cards"), html.indexOf("data-wo-table"));
    expect(cardsHtml).toContain('href="/engineering/44444444-4444-4444-8444-444444444443"');
    expect(cardsHtml).toContain("block");
    expect(cardsHtml).toContain("focus-visible:ring-2");
    for (const text of [
      "Kran bocor",
      "Langkah 3 dari 6 · Menunggu persetujuan pembelian barang",
      "Masuk ",
      "Batas selesai Ditunda, menunggu persetujuan barang",
      "Tgl Terima ",
    ]) {
      expect(cardsHtml, text).toContain(text);
    }
    expect(html).toMatch(/<div[^>]*data-wo-table[^>]*class="[^"]*\bhidden\b[^"]*sm:block/);
    const tableHtml = html.slice(html.indexOf("data-wo-table"));
    expect(tableHtml).toContain(">Kran bocor</a>");
    expect(html).not.toContain("Menunggu ACC MR");
    expect(html).not.toContain("ACC MR");
  });

  it("detail WO menampilkan Tgl Terima dari kolom received_at", async () => {
    runtime.detail = {
      job: {
        id: "22222222-2222-4222-8222-222222222222",
        kind: "wo",
        number: "WO/2026/12/0002",
        job_date: "2026-12-07",
        department: "ROOM",
        department_other: null,
        location: "Kamar 101",
        title: "AC bocor",
        details: null,
        classification: "urgent",
        requested_by: null,
        drawing_code: null,
        dimension: null,
        status: "diterima",
        executor: null,
        due_date: "2026-12-07",
        completed_at: null,
        received_at: "2026-12-07T03:15:00Z",
        created_by: "awi",
        created_at: "2026-12-07T03:00:00Z",
        updated_at: "2026-12-07T03:15:00Z",
        version: 2,
      },
      events: [],
      rabLines: [],
      woLines: [],
      mrs: [],
      spk: null,
      spks: [],
      bapp: null,
      stockUsage: [],
    };
    const tree = await EngineeringJobPage({ params: Promise.resolve({ id: "22222222-2222-4222-8222-222222222222" }) });
    const [rincianEl] = findElements(tree, (el) => typeof el.type === "function" && el.type.name === "Rincian");
    const rincianTree = (rincianEl!.type as (p: Record<string, unknown>) => ReactNode)(rincianEl!.props);
    const dump = JSON.stringify(rincianTree);
    expect(dump).toContain("Tgl Terima");
    expect(dump).toContain("10.15 WIB");
  });

  describe("detail WO untuk peminta tanpa hak lihat Engineering", () => {
    const WO_ID = "55555555-5555-4555-8555-555555555551";
    const ownJob = (createdBy: string): EngJob => ({
      id: WO_ID,
      kind: "wo",
      number: "WO/2026/12/0009",
      job_date: "2026-12-10",
      department: "ROOM",
      department_other: null,
      location: "Kamar 207",
      title: "AC bocor",
      details: "Air menetes ke kasur",
      classification: "normal",
      requested_by: "Awi",
      drawing_code: null,
      dimension: null,
      status: "diterima",
      executor: null,
      due_date: "2026-12-13",
      completed_at: null,
      received_at: "2026-12-10T03:00:00Z",
      created_by: createdBy,
      created_at: "2026-12-10T02:00:00Z",
      updated_at: "2026-12-10T03:00:00Z",
      version: 2,
    });
    const render = (el: ReactElement<Record<string, unknown>>) => (el.type as (p: Record<string, unknown>) => ReactNode)(el.props);
    const byName = (tree: ReactNode, name: string) =>
      findElements(tree, (el) => typeof el.type === "function" && el.type.name === name);

    beforeEach(() => {
      runtime.user = { id: "u-awi", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "awi" };
      runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
    });

    it("membuka WO buatan sendiri: tahap, Rincian WO, dan Riwayat tampil; Terima WO, Dokumen terkait, dan Cetak WO tidak; dokumen tidak dibaca", async () => {
      runtime.ownDetail = {
        job: ownJob("awi"),
        events: [
          { id: "e1", from_status: null, to_status: "masuk", message: "WO dibuat", username: "awi", created_at: "2026-12-10T02:00:00Z" },
          { id: "e2", from_status: "masuk", to_status: "diterima", message: "Diterima Engineering, cek stok", username: "devita", created_at: "2026-12-10T03:00:00Z" },
        ],
      };
      const page = await EngineeringJobPage({ params: Promise.resolve({ id: WO_ID }) });
      expect(runtime.ownDetailArgs).toEqual([["prop-1", WO_ID, "awi"]]);
      expect(runtime.jobDetailCalls).toBe(0);
      expect(runtime.stockCalls).toBe(0);

      const [requesterEl] = byName(page, "RequesterWorkOrder");
      expect(requesterEl).toBeDefined();
      const tree = render(requesterEl!);
      expect(findElements(tree, (el) => el.type === JobActions)).toHaveLength(0);
      expect(byName(tree, "Dokumen")).toHaveLength(0);
      expect(JSON.stringify(tree)).not.toContain("Langkah berikutnya");
      expect(JSON.stringify(tree)).not.toContain("Tindakan Engineering");
      const [back] = findElements(tree, (el) => el.type === BackToDailyInventory);
      expect(back.props.href).toBe("/data-sheets");
      const backLinks = findElements(tree, (el) => el.type === BackLink);
      expect(backLinks.map((el) => [el.props.href, el.props.children])).toEqual([["/engineering/saya", "Kembali ke Riwayat WO"]]);

      const [headerEl] = byName(tree, "JobHeader");
      const header = render(headerEl!);
      const headerDump = JSON.stringify(header);
      expect(headerDump).toContain("WO/2026/12/0009");
      expect(headerDump).toContain("Batas selesai");
      expect(headerDump).not.toContain("Cetak");
      expect(findElements(header, (el) => String(el.props.href ?? "").startsWith("/cetak/"))).toHaveLength(0);
      const steppers = findElements(header, (el) => typeof el.type === "function" && el.type.name === "ProgressStepper");
      expect(steppers).toHaveLength(1);
      expect(steppers[0]!.props.requester).toBe(true);
      expect(headerDump).toContain("Diterima, sedang dicek");
      expect(headerDump).not.toContain("cek stok");
      const stepperHtml = renderToStaticMarkup(createElement(ProgressStepper, { kind: "wo", status: "diterima", requester: true }));
      expect(stepperHtml).toContain("Menunggu persetujuan pembelian barang");
      expect(stepperHtml).not.toContain("ACC MR");

      const [rincianEl] = byName(tree, "Rincian");
      const rincianDump = JSON.stringify(render(rincianEl!));
      expect(rincianDump).toContain("Rincian ");
      expect(rincianDump).toContain("Air menetes ke kasur");
      expect(rincianDump).not.toContain("Unit price");

      const [riwayatEl] = byName(tree, "Riwayat");
      const riwayatDump = JSON.stringify(render(riwayatEl!));
      expect(riwayatDump).toContain("WO dibuat");
      expect(riwayatDump).toContain("Diterima Engineering, cek stok");
    });

    it("tidak bisa membuka WO milik akun lain di luar divisi, RAB, atau WO yang tidak ditemukan; tetapi rekan 1 divisi boleh membuka WO sedivisinya", async () => {
      runtime.ownDetail = null;
      await expect(EngineeringJobPage({ params: Promise.resolve({ id: WO_ID }) })).rejects.toThrow("NEXT_NOT_FOUND");

      runtime.ownDetail = { job: ownJob("devita"), events: [] };
      await expect(EngineeringJobPage({ params: Promise.resolve({ id: WO_ID }) })).rejects.toThrow("NEXT_NOT_FOUND");

      runtime.ownDetail = { job: { ...ownJob("awi"), kind: "rab" }, events: [] };
      await expect(EngineeringJobPage({ params: Promise.resolve({ id: WO_ID }) })).rejects.toThrow("NEXT_NOT_FOUND");
      expect(runtime.jobDetailCalls).toBe(0);

      // Rekan 1 divisi (Kitchen: dian membuka WO gita) -> lolos dalam mode peminta tanpa dokumen/harga Engineering
      runtime.user = { id: "u-dian", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "dian" };
      runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
      runtime.ownDetail = { job: ownJob("gita"), events: [] };
      const peerPage = await EngineeringJobPage({ params: Promise.resolve({ id: WO_ID }) });
      expect(byName(peerPage, "RequesterWorkOrder")).toHaveLength(1);
      expect(runtime.jobDetailCalls).toBe(0);

      // Lintas divisi (dian mencoba membuka WO vino/DBC) -> tetap notFound
      runtime.ownDetail = { job: ownJob("vino"), events: [] };
      await expect(EngineeringJobPage({ params: Promise.resolve({ id: WO_ID }) })).rejects.toThrow("NEXT_NOT_FOUND");

      // Pak Trian dan GM (canView=true, canEngineer=false) bisa membuka WO departemen mana pun tanpa Tindakan Engineering
      for (const monitor of [
        { username: "trian", canCreateWo: true },
        { username: "gm", canCreateWo: false },
      ]) {
        runtime.user = { id: `u-${monitor.username}`, role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: monitor.username };
        runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: monitor.canCreateWo, canEngineer: false, canView: true };
        runtime.detail = {
          job: ownJob("gita"),
          events: [],
          rabLines: [],
          woLines: [],
          mrs: [],
          spk: null,
          spks: [],
          bapp: null,
          stockUsage: [],
        };
        const monitorTree = await EngineeringJobPage({ params: Promise.resolve({ id: WO_ID }) });
        expect(findElements(monitorTree, (el) => el.type === JobActions), monitor.username).toHaveLength(0);
        const backLinks = findElements(monitorTree, (el) => el.type === BackLink);
        expect(backLinks.map((el) => [el.props.href, el.props.children]), monitor.username).toEqual([
          ["/engineering/saya", "Kembali ke Riwayat WO"],
        ]);
      }

      runtime.user = { id: "u-awi", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "awi" };
      runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: false, canView: false };
      runtime.ownDetailArgs = [];
      await expect(EngineeringJobPage({ params: Promise.resolve({ id: WO_ID }) })).rejects.toThrow("NEXT_NOT_FOUND");
      expect(runtime.ownDetailArgs).toHaveLength(0);
    });

    const engineerDetail = (status: EngJob["status"]): EngJobDetail => ({
      job: { ...ownJob("awi"), status },
      events: [],
      rabLines: [],
      woLines: [],
      mrs: [],
      spk: null,
      spks: [],
      bapp: null,
      stockUsage: [],
    });
    const headerHrefs = (tree: ReactNode) => {
      const [headerEl] = byName(tree, "JobHeader");
      return findElements(render(headerEl!), (el) => typeof el.props.href === "string").map((el) => el.props.href);
    };
    /** Urutan bagian halaman satu kolom: Rincian, Tindakan Engineering, Dokumen terkait, Riwayat. */
    const sectionOrder = (tree: ReactNode) =>
      findElements(
        tree,
        (el) =>
          (typeof el.type === "function" && ["Rincian", "Dokumen", "Riwayat"].includes(el.type.name)) ||
          (el.type === "section" && el.props["aria-labelledby"] === "tindakan"),
      ).map((el) => (typeof el.type === "function" ? el.type.name : "Tindakan"));

    it("akun Engineering: WO masuk hanya bisa diterima, tanpa Cetak WO; tata letak satu kolom dengan Tindakan Engineering di bawah Rincian", async () => {
      runtime.user = { id: "u-devita", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "devita" };
      runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: true, canView: true };
      runtime.detail = engineerDetail("masuk");
      const tree = await EngineeringJobPage({ params: Promise.resolve({ id: WO_ID }) });
      expect(runtime.ownDetailArgs).toHaveLength(0);
      expect(runtime.jobDetailCalls).toBe(1);
      const [actionsEl] = findElements(tree, (el) => el.type === JobActions);
      expect(actionsEl!.props.actions).toEqual(["receive"]);
      const dump = JSON.stringify(tree);
      expect(dump).toContain("Tindakan Engineering");
      expect(dump).not.toContain("Langkah berikutnya");
      expect(findElements(tree, (el) => el.type === "aside")).toHaveLength(0);
      expect(sectionOrder(tree)).toEqual(["Rincian", "Tindakan", "Dokumen", "Riwayat"]);
      const [back] = findElements(tree, (el) => el.type === BackToDailyInventory);
      expect(back.props.href).toBe("/data-sheets?tab=eng&view=jobs");
      const historyBackLinks = findElements(tree, (el) => el.type === BackLink);
      expect(historyBackLinks.map((el) => [el.props.href, el.props.children])).toEqual([["/engineering/saya", "Kembali ke Riwayat WO"]]);
      expect(headerHrefs(tree).filter((h) => String(h).startsWith("/cetak/"))).toEqual([]);
    });

    it("akun Engineering: Cetak WO muncul setelah WO diterima", async () => {
      runtime.user = { id: "u-devita", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "devita" };
      runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: true, canView: true };
      for (const status of ["diterima", "dikerjakan", "selesai"] as const) {
        runtime.detail = engineerDetail(status);
        const tree = await EngineeringJobPage({ params: Promise.resolve({ id: WO_ID }) });
        expect(headerHrefs(tree), status).toContain(`/cetak/engineering/wo/${WO_ID}`);
      }
    });
  });

  describe("Tindakan Engineering (JobActions)", () => {
    const jobInfo = (status: "masuk" | "diterima" | "dikerjakan") => ({
      id: "66666666-6666-4666-8666-666666666661",
      version: 2,
      kind: "wo" as const,
      status,
      jobDate: "2026-12-10",
      title: "AC bocor",
      location: "Kamar 207",
      hasSpk: false,
    });
    const renderActions = (status: "masuk" | "diterima" | "dikerjakan", executor: "sendiri" | "vendor" | null = null) => {
      const actions = availableActions({ kind: "wo", status, executor, hasOpenMr: false, hasSpk: false });
      return renderToStaticMarkup(
        createElement(JobActions, {
          job: jobInfo(status),
          actions,
          stockItems: [],
          stockMonthMode: "web",
          today: "2026-12-11",
          username: "devita",
          mrPrep: null,
          bappPrep: null,
        }),
      );
    };
    const buttonLabels = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());

    it("WO masuk: hanya satu tombol besar Terima WO", () => {
      expect(buttonLabels(renderActions("masuk"))).toEqual(["Terima WO"]);
    });

    it("WO diterima: dua pilihan berdampingan (stok atau MR), lalu dua tautan kecil tanpa barang dan vendor", () => {
      const html = renderActions("diterima");
      expect(buttonLabels(html)).toEqual([
        "Stok ada: pakai dari gudang",
        "Stok tidak ada: buat MR",
        "Tidak perlu barang: langsung dikerjakan",
        "Diborongkan ke vendor (buat SPK)",
      ]);
      expect(html).not.toContain("kerjakan sendiri");
      expect(html).not.toContain("Serahkan ke vendor");
      expect(html).not.toContain("Mulai dikerjakan vendor");
      expect(html).toContain("MR (permintaan pembelian barang) · SPK (surat perintah kerja vendor)");
    });

    it("WO dikerjakan oleh vendor tanpa SPK: pilihan kembali kerjakan sendiri tetap ada sebagai tautan kecil", () => {
      const labels = buttonLabels(renderActions("dikerjakan", "vendor"));
      expect(labels).toContain("Batal pakai vendor: kerjakan sendiri");
      expect(labels).toContain("Buat SPK (vendor)");
      expect(labels).not.toContain("Selesai: buat BAPP");
    });
  });

  describe("tombol Kembali ke Daily Inventory", () => {
    it("berbentuk tombol (pil bergaris, tinggi minimal 44px, cincin fokus papan ketik) menuju href yang diberikan", () => {
      const el = BackToDailyInventory({ href: "/data-sheets?tab=eng" }) as ReactElement<Record<string, unknown>>;
      expect(el.props.href).toBe("/data-sheets?tab=eng");
      const html = renderToStaticMarkup(el);
      const cls = html.match(/class="([^"]*)"/)?.[1] ?? "";
      for (const token of ["inline-flex", "min-h-11", "rounded-full", "border", "focus-visible:ring-2"]) {
        expect(cls, token).toContain(token);
      }
      expect(html).toContain('href="/data-sheets?tab=eng"');
      expect(html).toContain("Kembali ke Daily Inventory");
      expect(html).toContain("<svg");
    });
  });
});

describe("Engineering: tindakan MR, pesan berhasil, tanda selesai, dan tombol yang ramah sentuh", () => {
  const JOB_ID = "77777777-7777-4777-8777-777777777771";
  const baseJob: EngJob = {
    id: JOB_ID,
    kind: "wo",
    number: "WO/2026/12/0020",
    job_date: "2026-12-10",
    department: "ROOM",
    department_other: null,
    location: "Kamar 105",
    title: "Shower mati",
    details: null,
    classification: "normal",
    requested_by: "Awi",
    drawing_code: null,
    dimension: null,
    status: "menunggu_acc_mr",
    executor: null,
    due_date: "2026-12-13",
    completed_at: null,
    received_at: "2026-12-10T03:00:00Z",
    created_by: "awi",
    created_at: "2026-12-10T02:00:00Z",
    updated_at: "2026-12-10T03:00:00Z",
    version: 4,
  };
  const mr = (status: "menunggu_acc" | "acc" | "barang_datang") => ({
    id: "88888888-8888-4888-8888-888888888881",
    number: "MR/2026/12/0005",
    mr_date: "2026-12-10",
    requested_by: "devita",
    checked_by: null,
    status,
    photoUrl: null,
    lines: [{ line_no: 1, description: "Kran shower", art_no: null, quantity: 1, unit: "Pcs" }],
  });
  const detailWith = (status: EngJob["status"], mrStatus: "menunggu_acc" | "acc" | "barang_datang" | null, extra: Partial<EngJobDetail> = {}) =>
    ({
      job: { ...baseJob, status },
      events: [],
      rabLines: [],
      woLines: [],
      mrs: mrStatus ? [mr(mrStatus)] : [],
      spk: null,
      spks: [],
      bapp: null,
      stockUsage: [],
      ...extra,
    }) as unknown as EngJobDetail;
  const render = (el: ReactElement<Record<string, unknown>>) => (el.type as (p: Record<string, unknown>) => ReactNode)(el.props);
  const actionsHtml = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(JobActions, props as Parameters<typeof JobActions>[0]));

  beforeEach(() => {
    runtime.user = { id: "u-devita", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "devita" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: true, canView: true };
  });

  it("Menunggu ACC MR dan Menunggu barang: tombol MR ada di Tindakan Engineering, tidak ganda di Dokumen terkait", async () => {
    for (const [status, mrStatus, label] of [
      ["menunggu_acc_mr", "menunggu_acc", "Sudah di-ACC GM dan direksi"],
      ["menunggu_barang", "acc", "Barang sudah datang"],
    ] as const) {
      runtime.detail = detailWith(status, mrStatus);
      const tree = await EngineeringJobPage({ params: Promise.resolve({ id: JOB_ID }) });
      const [actionsEl] = findElements(tree, (el) => el.type === JobActions);
      expect(actionsEl!.props.openMrs, status).toEqual([{ id: mr(mrStatus).id, number: "MR/2026/12/0005", status: mrStatus }]);
      const html = actionsHtml(actionsEl!.props);
      expect(html, status).toContain(`>${label}</button>`);
      expect(html, status).toContain("MR/2026/12/0005");
      expect(html, status).not.toContain("Dokumen terkait");

      const [dokumenEl] = findElements(tree, (el) => typeof el.type === "function" && el.type.name === "Dokumen");
      expect(dokumenEl!.props.canEngineer, status).toBeUndefined();
      const dokumenHtml = renderToStaticMarkup(render(dokumenEl!) as ReactElement);
      expect(dokumenHtml, status).toContain("Cetak MR");
      expect(dokumenHtml, status).not.toContain(label);
    }
  });

  it("setelah BAPP: bagian tindakan tetap tampil dengan strip hijau Pekerjaan selesai dan tombol Cetak BAPP", async () => {
    runtime.detail = detailWith("selesai", "barang_datang");
    const tree = await EngineeringJobPage({ params: Promise.resolve({ id: JOB_ID }) });
    const [actionsEl] = findElements(tree, (el) => el.type === JobActions);
    expect(actionsEl).toBeDefined();
    const html = actionsHtml(actionsEl!.props);
    expect(html).toMatch(/data-job-finished[^>]*class="[^"]*bg-emerald-50/);
    expect(html).toContain("Pekerjaan selesai");
    expect(html).toContain(`href="/cetak/engineering/bapp/${JOB_ID}"`);
    expect(html).toContain("Cetak BAPP");
    expect(html).not.toContain("Tidak ada langkah");
  });

  it("WO dikerjakan: halaman mengirim bukti pekerjaan (stok, MR datang, alasan tanpa barang) sehingga BAPP terbuka", async () => {
    const usage = [{ item_code: "4400001", item_name: "Kabel", unit: "Mtr", quantity: 2, movement_date: "2026-12-10" }];
    const cases: [string, EngJobDetail, boolean][] = [
      ["tanpa catatan", detailWith("dikerjakan", null), false],
      ["stok gudang", detailWith("dikerjakan", null, { stockUsage: usage } as Partial<EngJobDetail>), true],
      ["MR datang", detailWith("dikerjakan", "barang_datang"), true],
      ["alasan tanpa barang", { ...detailWith("dikerjakan", null), job: { ...baseJob, status: "dikerjakan", executor: "sendiri", no_material_reason: "Cukup dikencangkan" } } as EngJobDetail, true],
    ];
    for (const [name, detail, bapp] of cases) {
      runtime.detail = detail;
      const tree = await EngineeringJobPage({ params: Promise.resolve({ id: JOB_ID }) });
      const [actionsEl] = findElements(tree, (el) => el.type === JobActions);
      const actions = actionsEl!.props.actions as string[];
      expect(actions.includes("create_bapp"), name).toBe(bapp);
      expect(actions.includes("no_material"), name).toBe(!bapp);
      expect(Boolean(actionsEl!.props.bappPrep), name).toBe(bapp);
      const blocker = JSON.stringify(tree).includes("Belum ada catatan barang");
      expect(blocker, name).toBe(!bapp);
    }
  });

  it("BAPP dengan SPK: harga gudang tetap dibaca dan barang gudang menjadi baris tambahan sesudah SPK", async () => {
    const usage = [{ item_code: "4400001", item_name: "Kabel", unit: "Mtr", quantity: 2, movement_date: "2026-12-10" }];
    const spk = {
      id: "99999999-9999-4999-8999-999999999991",
      number: "SPK/2026/12/0003",
      spk_date: "2026-12-10",
      vendor_name: "CV Listrik",
      work_title: "Pasang kabel",
      lines: [{ line_no: 1, scope: "Jasa pasang", quantity: 1, unit: "Ls", unit_price: 500000 }],
    };
    runtime.detail = detailWith("dikerjakan", null, { stockUsage: usage, spks: [spk] } as unknown as Partial<EngJobDetail>);
    runtime.detail.job.executor = "vendor";
    runtime.stockCalls = 0;
    const tree = await EngineeringJobPage({ params: Promise.resolve({ id: JOB_ID }) });
    expect(runtime.stockCalls).toBe(1);
    const [actionsEl] = findElements(tree, (el) => el.type === JobActions);
    const prep = actionsEl!.props.bappPrep as BappPrep;
    expect(prep.hasSpk).toBe(true);
    expect(prep.spkLines).toEqual([{ scope: "Jasa pasang", quantity: 1, unit: "Ls", unitPrice: 500000 }]);
    expect(prep.suggestedLines).toEqual([]);
    expect(prep.materialLines).toEqual([{ key: "stock:4400001", scope: "Kabel", quantity: 2, unit: "Mtr", unitPrice: null }]);

    // Formulir: jasa vendor dan barang hotel tampil terpisah; PPh 23 dan Dibayarkan ke vendor hanya dari jasa SPK.
    const withPrice = { ...prep, materialLines: [{ ...prep.materialLines[0], unitPrice: 15000 }] };
    const html = renderToStaticMarkup(
      createElement(BappForm, {
        job: { id: JOB_ID, version: 4, kind: "wo", status: "dikerjakan", jobDate: "2026-12-10", title: "Shower mati", location: "Kamar 105", hasSpk: true },
        prep: withPrice,
        today: "2026-12-11",
        username: "devita",
        pending: false,
        onSubmit: () => {},
      }),
    );
    expect(html).toContain("Jasa vendor (SPK)");
    expect(html).toContain("Biaya barang dari hotel");
    expect(html).toMatch(/Dibayarkan ke vendor<\/dt><dd[^>]*>Rp 490\.000/);
    expect(html).toMatch(/Biaya barang dari hotel \(tidak dibayar ke vendor\)<\/dt><dd[^>]*>Rp 30\.000/);
    expect(html).toMatch(/Total biaya pekerjaan<\/dt><dd[^>]*>Rp 530\.000/);
    expect(html).toContain("PPh 23 (2%)");
    // Uraian dan jumlah barang hotel tidak bisa diketik; hanya harga satuannya.
    expect(html).not.toContain("Tambah baris");
    expect(html).toContain('aria-label="Harga satuan baris 2: Kabel"');
  });

  it("formulir BAPP mengirim harga barang hotel sebagai materialPrices bila ada SPK, dan rincian sebagai lines bila tanpa SPK", () => {
    const rows = [{ scope: "Kabel", quantity: 2, unit: "Mtr", unitPrice: 15000 }];
    const prices = [{ key: "stock:4400001", unitPrice: 15000 }];
    expect(bappLinesField(true, rows, prices)).toEqual({ name: "materialPrices", value: JSON.stringify(prices) });
    expect(bappLinesField(true, [], [])).toEqual({ name: "materialPrices", value: "[]" });
    expect(bappLinesField(false, rows, prices)).toEqual({ name: "lines", value: JSON.stringify(rows) });
    expect(bappLinesField(false, [], [])).toEqual({ name: "lines", value: "[]" });
    const source = readFileSync(join(process.cwd(), "src/app/(app)/engineering/[id]/job-actions.tsx"), "utf8");
    expect(source).toContain("const linesField = bappLinesField(prep.hasSpk, out, prices);");
  });

  it("detail BAPP ber-SPK memisahkan jasa vendor, PPh 23, yang dibayarkan ke vendor, dan barang dari hotel", async () => {
    const spk = {
      id: "99999999-9999-4999-8999-999999999992",
      number: "SPK/2026/12/0004",
      spk_date: "2026-12-10",
      vendor_name: "CV Dingin",
      work_title: "Pasang AC",
      lines: [{ line_no: 1, scope: "Jasa pasang", quantity: 1, unit: "Ls", unit_price: 750000 }],
    };
    const bapp = {
      id: "bapp-1",
      number: "BAPP/2026/12/0002",
      completed_date: "2026-12-11",
      work_done: "Pasang AC",
      executor: "vendor",
      worker_name: "CV Dingin",
      pph23: true,
      photoBeforeUrl: null,
      photoAfterUrl: null,
      lines: [
        { line_no: 1, scope: "Jasa pasang", quantity: 1, unit: "Ls", unit_price: 750000, source: "spk" },
        { line_no: 2, scope: "Freon R32", quantity: 2, unit: "kg", unit_price: 185000, source: "material" },
      ],
    };
    runtime.detail = detailWith("selesai", null, { spks: [spk], bapp } as unknown as Partial<EngJobDetail>);
    const tree = await EngineeringJobPage({ params: Promise.resolve({ id: JOB_ID }) });
    const [dokumenEl] = findElements(tree, (el) => typeof el.type === "function" && el.type.name === "Dokumen");
    const dokumenHtml = renderToStaticMarkup(render(dokumenEl!) as ReactElement);
    expect(dokumenHtml).toMatch(/Jasa vendor \(SPK\)<\/dt><dd[^>]*>Rp 750\.000/);
    expect(dokumenHtml).toMatch(/PPh 23 \(2%\)<\/dt><dd[^>]*>- Rp.15\.000/);
    expect(dokumenHtml).toMatch(/Dibayarkan ke vendor<\/dt><dd[^>]*>Rp.735\.000/);
    expect(dokumenHtml).toMatch(/Biaya barang dari hotel \(tidak dibayar ke vendor\)<\/dt><dd[^>]*>Rp.370\.000/);
    expect(dokumenHtml).toMatch(/Total biaya pekerjaan<\/dt><dd[^>]*>Rp.1\.120\.000/);
  });

  it("pesan berhasil tidak tertelan cabang mana pun: JobActions hanya punya satu return dengan Feedback di akhir", () => {
    const source = readFileSync(join(process.cwd(), "src/app/(app)/engineering/[id]/job-actions.tsx"), "utf8");
    const body = source.slice(source.indexOf("export function JobActions"), source.indexOf("/** Alasan wajib saat WO"));
    expect(body.match(/\breturn\b/g)).toHaveLength(1);
    expect(body.match(/<Feedback result=\{result\} \/>/g)).toHaveLength(1);
    expect(body).toContain("onResult={setResult}");
  });

  it("Tidak perlu barang: alasan wajib 3 sampai 300 huruf", () => {
    expect(noMaterialReasonError("")).toMatch(/minimal 3 huruf/);
    expect(noMaterialReasonError("  ok ")).toMatch(/minimal 3 huruf/);
    expect(noMaterialReasonError("Cukup dikencangkan")).toBeNull();
    expect(noMaterialReasonError("a".repeat(300))).toBeNull();
    expect(noMaterialReasonError("a".repeat(301))).toBe("Alasan maksimal 300 huruf.");
    const html = renderToStaticMarkup(createElement(NoMaterialForm, { pending: false, onSubmit: () => {} }));
    expect(html).toContain("Kenapa tidak perlu barang?");
    expect(html).toMatch(/<textarea[^>]*required/);
    expect(html).toMatch(/<textarea[^>]*maxLength="300"/);
    expect(html).toContain("Simpan, langsung dikerjakan");
  });

  it("judul formulir menjelaskan singkatan MR, SPK, dan BAPP; Batal 44px dengan cincin fokus dan konfirmasi Buang isian", () => {
    const source = readFileSync(join(process.cwd(), "src/app/(app)/engineering/[id]/job-actions.tsx"), "utf8");
    for (const text of ["MR (permintaan pembelian barang)", "SPK (surat perintah kerja vendor)", "BAPP (berita acara selesai pekerjaan)", "Buang isian?"]) {
      expect(source, text).toContain(text);
    }
    expect(source).toMatch(/onClick=\{cancelPanel\}\s+className="[^"]*min-h-11[^"]*focus-visible:ring-2/);
    expect(source).toContain("headingRef.current?.focus()");
    expect(source).not.toContain("h-10 w-10");
  });

  it("Riwayat WO di formulir WO setinggi 44px; tombol hijau Buat WO dan Riwayat WO punya cincin fokus", async () => {
    runtime.user = { id: "u-awi", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "awi" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
    const page = await NewEngineeringDocPage({ searchParams: Promise.resolve({}) });
    const [history] = findElements(page, (el) => el.props.href === "/engineering/saya");
    expect(String(history.props.className)).toContain("min-h-11");
    expect(String(history.props.className)).toContain("focus-visible:ring-2");

    const tabs = readFileSync(join(process.cwd(), "src/app/(app)/data-sheets/sheets-dashboard-tabs.tsx"), "utf8");
    for (const marker of ["data-request-wo", "data-wo-history"]) {
      const cls = tabs.slice(tabs.indexOf(marker)).match(/className="([^"]*)"/)?.[1] ?? "";
      expect(cls, marker).toContain("focus-visible:ring-2");
      expect(cls, marker).toContain("min-h-11");
    }
  });

  it("pesan missing EngineeringJobs ramah dan tidak menyebut nama file migrasi", () => {
    const missingHtml = renderHtml(EngineeringJobs({ data: { state: "missing" } }));
    expect(missingHtml).not.toContain("0098_engineering_work_orders.sql");
    expect(missingHtml).toContain("Hubungi admin");
  });

  it("Buat MR semua departemen menolak akun read-only/marketing/direksi dan mengisi departemen bawaan untuk staf", async () => {
    runtime.redirects = [];
    runtime.user = { id: "u-gm", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "gm" };
    await expect(NewMaterialRequestPage()).rejects.toThrow("NEXT_REDIRECT:/");

    runtime.redirects = [];
    runtime.user = { id: "u-fadil", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "fadil" };
    await expect(NewMaterialRequestPage()).rejects.toThrow("NEXT_REDIRECT:/");

    runtime.redirects = [];
    runtime.user = { id: "u-gita", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "gita" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
    const page = await NewMaterialRequestPage();
    const [form] = findElements(page, (el) => el.type === DeptMrForm);
    expect(form).toBeDefined();
    expect(form!.props).toMatchObject({
      defaultDepartment: "KITCHEN",
      defaultRequestedBy: "gita",
      backHref: "/data-sheets",
      canSearchVhpMaster: true,
    });
  });

  it("Riwayat MR menampilkan status MR mandiri yang benar, tombol lanjutan hanya bagi trian/awi/hera/demon/farras, baca-saja untuk GM, dan menolak fadil/direksi", async () => {
    runtime.user = { id: "u-fadil", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "fadil" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: false, canView: false };
    await expect(MaterialRequestsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_NOT_FOUND");

    runtime.redirects = [];
    runtime.user = { id: "u-direksi", role: "admin", propertyId: "prop-1", propertyName: "Sanghyang", username: "direksi" };
    await expect(MaterialRequestsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT:/");

    runtime.mrResult = {
      schemaPending: false,
      items: [
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
          job_id: null,
          number: "MR/2026/12/0101",
          mr_date: "2026-12-16",
          requested_by: "Gita",
          checked_by: "Chef",
          department: "KITCHEN",
          department_other: null,
          location: "Main Kitchen",
          purpose: "Keperluan stok harian dapur",
          status: "menunggu_acc",
          approved_at: null,
          arrived_at: null,
          created_by: "gita",
          created_at: "2026-12-16T02:00:00Z",
          lines: [{ id: "l-1", line_no: 1, description: "Minyak goreng", art_no: "1001", quantity: 5, unit: "Jerigen" }],
        },
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
          job_id: null,
          number: "MR/2026/12/0102",
          mr_date: "2026-12-17",
          requested_by: "Meli Indriani",
          checked_by: null,
          department: "SPA",
          department_other: null,
          location: "Spa",
          purpose: "Handuk spa",
          status: "acc",
          approved_at: "2026-12-18T03:00:00Z",
          arrived_at: null,
          created_by: "meli",
          created_at: "2026-12-17T02:00:00Z",
          lines: [{ id: "l-2", line_no: 1, description: "Handuk", art_no: "2001", quantity: 10, unit: "Pcs" }],
        },
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
          job_id: null,
          number: "MR/2026/12/0103",
          mr_date: "2026-12-18",
          requested_by: "Meli Indriani",
          checked_by: null,
          department: "SPA",
          department_other: null,
          location: "Spa",
          purpose: "Minyak pijat",
          status: "barang_datang",
          approved_at: "2026-12-18T03:00:00Z",
          arrived_at: "2026-12-19T04:00:00Z",
          created_by: "meli",
          created_at: "2026-12-18T02:00:00Z",
          lines: [{ id: "l-3", line_no: 1, description: "Minyak pijat", art_no: "2002", quantity: 2, unit: "Btl" }],
        },
      ],
    };

    // GM (baca-saja) melihat semua status tetapi tidak pernah mendapat tombol ACC / Barang datang atau Buat MR
    runtime.mrArgs = [];
    runtime.user = { id: "u-gm", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "gm" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: false, canEngineer: false, canView: true };
    const gmTree = await MaterialRequestsPage({ searchParams: Promise.resolve({}) });
    expect(runtime.mrArgs).toEqual([["prop-1", "gm", true]]);
    const gmHtml = renderHtml(gmTree);
    expect(gmHtml).toContain("Riwayat Semua MR");
    expect(gmHtml).toContain("MR/2026/12/0101");
    expect(gmHtml).toContain("Menunggu ACC");
    expect(gmHtml).toContain("Sudah di-ACC");
    expect(gmHtml).toContain("Barang datang");
    expect(gmHtml).toContain('href="/cetak/engineering/mr/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"');
    expect(gmHtml).not.toContain("Buat MR");
    expect(gmHtml).not.toContain("Tandai Sudah di-ACC");
    expect(gmHtml).not.toContain("Tandai Barang Datang");

    // Departemen Auditor telah dihapus: formulir Buat WO, Buat RAB, Buat MR, serta dropdown saringan Riwayat WO/MR
    // tidak lagi menampilkan opsi Auditor, dan akun kukuh tidak lagi mendapat default AUDITOR maupun lihat semua MR
    runtime.redirects = [];
    runtime.mrArgs = [];
    runtime.myJobs = [
      {
        id: "job-1",
        kind: "wo",
        number: "WO/2026/12/0099",
        job_date: "2026-12-20",
        department: "OTHER",
        department_other: "Auditor",
        location: "Kantor",
        title: "Cek AC",
        details: null,
        classification: "normal",
        requested_by: "awi",
        drawing_code: null,
        dimension: null,
        status: "masuk",
        executor: null,
        due_date: "2026-12-23",
        completed_at: null,
        created_by: "awi",
        created_at: "2026-12-20T02:00:00Z",
        updated_at: "2026-12-20T02:00:00Z",
        version: 1,
      },
    ];
    runtime.user = { id: "u-awi", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "awi" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: true, canView: false };

    const woFormHtml = renderHtml(await NewEngineeringDocPage({ searchParams: Promise.resolve({}) }));
    expect(woFormHtml).not.toContain('value="AUDITOR"');
    expect(woFormHtml).not.toContain(">Auditor<");

    const rabFormHtml = renderHtml(await NewEngineeringDocPage({ searchParams: Promise.resolve({ jenis: "rab" }) }));
    expect(rabFormHtml).not.toContain('value="AUDITOR"');
    expect(rabFormHtml).not.toContain(">Auditor<");

    const mrFormHtml = renderHtml(await NewMaterialRequestPage());
    expect(mrFormHtml).not.toContain('value="AUDITOR"');
    expect(mrFormHtml).not.toContain(">Auditor<");

    const sayaWoHtml = renderHtml(await MyWorkOrdersPage({ searchParams: Promise.resolve({}) }));
    expect(sayaWoHtml).not.toContain('value="AUDITOR"');
    expect(sayaWoHtml).toContain("Lainnya — Auditor");

    const mrListHtml = renderHtml(await MaterialRequestsPage({ searchParams: Promise.resolve({}) }));
    expect(mrListHtml).not.toContain('value="AUDITOR"');
    expect(mrListHtml).not.toContain(">Auditor<");

    // Akun pensiun (kukuh, owner) kini ditolak fail-closed pada Buat MR maupun Riwayat MR
    for (const retiredUser of ["kukuh", "owner"]) {
      runtime.mrArgs = [];
      runtime.redirects = [];
      runtime.user = { id: `u-${retiredUser}`, role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: retiredUser };
      runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
      await expect(NewMaterialRequestPage()).rejects.toThrow("NEXT_REDIRECT:/");
      await expect(MaterialRequestsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_NOT_FOUND");
    }

    // Staf baru di luar peta departemen tetap mendapat defaultDepartment kosong tanpa tombol ACC/Barang datang
    runtime.mrArgs = [];
    runtime.user = { id: "u-staf-baru", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "staf_baru" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
    const stafWoTree = await NewEngineeringDocPage({ searchParams: Promise.resolve({}) });
    const [stafWoForm] = findElements(stafWoTree, (el) => el.type === WoForm);
    expect(stafWoForm?.props).toMatchObject({ defaultDepartment: "" });
    const stafMrTree = await NewMaterialRequestPage();
    const [stafMrForm] = findElements(stafMrTree, (el) => el.type === DeptMrForm);
    expect(stafMrForm?.props).toMatchObject({ defaultDepartment: "" });
    const stafMrListHtml = renderHtml(await MaterialRequestsPage({ searchParams: Promise.resolve({}) }));
    expect(runtime.mrArgs).toEqual([["prop-1", "staf_baru", false]]);
    expect(stafMrListHtml).not.toContain("Tandai Sudah di-ACC");
    expect(stafMrListHtml).not.toContain("Tandai Barang Datang");

    // Staf departemen (meli) melihat status MR sendiri tetapi tidak mendapat tombol ACC / Barang datang
    runtime.user = { id: "u-meli", role: "staff", propertyId: "prop-1", propertyName: "Sanghyang", username: "meli" };
    runtime.access = { schemaReady: true, isAdmin: false, canCreateWo: true, canEngineer: false, canView: false };
    const meliHtml = renderHtml(await MaterialRequestsPage({ searchParams: Promise.resolve({}) }));
    expect(meliHtml).toContain("Buat MR");
    expect(meliHtml).not.toContain("Tandai Sudah di-ACC");
    expect(meliHtml).not.toContain("Tandai Barang Datang");

    // Pengelola pembelian (trian, awi, hera, demon, farras) melihat tombol sesuai tahap MR mandiri
    for (const approver of ["trian", "awi", "hera", "demon", "farras"]) {
      runtime.user = {
        id: `u-${approver}`,
        role: approver === "demon" || approver === "farras" ? "admin" : "staff",
        propertyId: "prop-1",
        propertyName: "Sanghyang",
        username: approver,
      };
      runtime.access = {
        schemaReady: true,
        isAdmin: approver === "demon" || approver === "farras",
        canCreateWo: true,
        canEngineer: false,
        canView: approver === "trian" || approver === "demon" || approver === "farras",
      };
      const html = renderHtml(await MaterialRequestsPage({ searchParams: Promise.resolve({}) }));
      expect(html, approver).toContain("Tandai Sudah di-ACC");
      expect(html, approver).toContain("Tandai Barang Datang");
      expect(html.match(/Tandai Sudah di-ACC/g), approver).toHaveLength(1);
      expect(html.match(/Tandai Barang Datang/g), approver).toHaveLength(1);
    }
  });
});
