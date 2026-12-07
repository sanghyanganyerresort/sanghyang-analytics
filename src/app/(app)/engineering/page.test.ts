import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EngAccess, EngJobDetail } from "@/lib/engineering/queries";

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
}));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => runtime.user,
}));
vi.mock("@/lib/engineering/queries", () => ({
  getEngAccess: async () => runtime.access,
  listJobs: async () => [],
  getJobDetail: async () => runtime.detail,
  getEngStockSnapshot: async () => ({ items: [], monthOpened: true, monthMode: "web", priceByCode: {} }),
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
import { EngineeringJobs } from "../data-sheets/engineering-jobs";
import EngineeringPage from "./page";
import NewEngineeringDocPage from "./baru/page";
import { WoForm } from "./baru/wo-form";
import { RabForm } from "./baru/rab-form";
import EngineeringJobPage from "./[id]/page";
import { JobActions, type MrPrep } from "./[id]/job-actions";

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: Array<ReactElement<Record<string, unknown>>> = [],
): Array<ReactElement<Record<string, unknown>>> {
  if (!isValidElement(node)) return out;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) out.push(el);
  const children = el.props.children as ReactNode;
  if (Array.isArray(children)) {
    for (const child of children) findElements(child, predicate, out);
  } else if (children) {
    findElements(children, predicate, out);
  }
  return out;
}

describe("Engineering: redirect /engineering ke tab Daily Inventory, visibilitas tombol Buat WO / Buat RAB, dan mrPrep", () => {
  beforeEach(() => {
    runtime.user = { id: "u-demon", role: "admin", propertyId: "prop-1", propertyName: "Sanghyang", username: "demon" };
    runtime.access = { schemaReady: true, isAdmin: true, canCreateWo: true, canEngineer: true, canView: true };
    runtime.detail = null;
    runtime.redirects = [];
  });

  it("mengalihkan /engineering ke /data-sheets?tab=eng (daftar WO/RAB di tab Engineering Daily Inventory)", () => {
    expect(() => EngineeringPage()).toThrow("NEXT_REDIRECT:/data-sheets?tab=eng");
    expect(runtime.redirects).toEqual(["/data-sheets?tab=eng"]);
  });

  it("EngineeringJobs menampilkan + Buat WO dan Buat RAB untuk admin (demon / farras)", () => {
    const tree = EngineeringJobs({
      data: { state: "ready", jobs: [], today: "2026-12-07", canCreateWo: true, canEngineer: true },
    });
    const links = findElements(tree, (el) => el.type === PillLink);
    expect(links.map((l) => l.props.href)).toEqual(["/engineering/baru?jenis=wo", "/engineering/baru?jenis=rab"]);
  });

  it("menyembunyikan + Buat WO saat canCreateWo=false dan menampilkannya untuk devita saat canCreateWo=true", async () => {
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
    const withWo = EngineeringJobs({
      data: { state: "ready", jobs: [], today: "2026-12-07", canCreateWo: true, canEngineer: true },
    });
    expect(findElements(withWo, (el) => el.type === PillLink).map((l) => l.props.href)).toEqual([
      "/engineering/baru?jenis=wo",
      "/engineering/baru?jenis=rab",
    ]);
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
      mrs: [],
      spk: null,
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
});
