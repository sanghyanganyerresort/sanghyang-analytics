import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stateRuntime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = stateRuntime.cursor++;
      if (!(idx in stateRuntime.slots)) {
        stateRuntime.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      return [stateRuntime.slots[idx] as T, vi.fn()] as const;
    },
    useTransition: () => [false, (fn: () => void) => fn()] as const,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/lib/actions/tiktok-ads", () => ({
  uploadTikTokAdsReport: vi.fn(async () => ({ ok: "ok" })),
  syncTikTokAdsFromApi: vi.fn(async () => ({ ok: "ok" })),
}));

import { SkeuoCard } from "@/components/skeuo/ui";
import { summarizeTikTokPeriod } from "@/lib/marketing/tiktok-ads";
import { TikTokAdsView } from "./tiktok-ads-view";

function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (isValidElement(node)) {
    const el = node as ReactElement<{ children?: ReactNode }>;
    if (typeof el.type === "function") {
      return textOf((el.type as (props: Record<string, unknown>) => ReactNode)(el.props as Record<string, unknown>));
    }
    return textOf(el.props.children);
  }
  return "";
}

function collectElements(node: ReactNode, predicate: (el: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>>[] {
  const out: ReactElement<Record<string, unknown>>[] = [];
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) out.push(...collectElements(item, predicate));
    return out;
  }
  if (isValidElement(node)) {
    const el = node as ReactElement<Record<string, unknown>>;
    if (predicate(el)) out.push(el);
    out.push(...collectElements(el.props.children as ReactNode, predicate));
  }
  return out;
}

describe("TikTokAdsView", () => {
  beforeEach(() => {
    stateRuntime.slots = [];
    stateRuntime.cursor = 0;
  });

  it("menampilkan status saldo, daftar kampanye, rincian harian, tanpa nested SkeuoCard, dan melipat form unggah saat ada data", () => {
    const summary = summarizeTikTokPeriod(
      [
        {
          campaign_id: "1882943217363265",
          campaign_name: "WEBSITE SANGHYANG.COM",
          objective: "TRAFFIC",
          destination: "https://sanghyang.com",
          status: "ENABLE",
          budget_mode: "BUDGET_MODE_TOTAL",
          budget: 2000000,
          schedule_start: "2026-12-01",
          schedule_end: "2026-12-31",
          has_ads: false,
          note: null,
          source: "mcp",
          updated_at: "2026-11-27T01:50:00Z",
        },
      ],
      [
        {
          campaign_id: "1881621349807362",
          campaign_name: "Lead generation20261112102608",
          ad_date: "2026-11-12",
          spend: 300741,
          impressions: 68156,
          reach: 68375,
          clicks: 391,
          conversions: 20,
          video_views: 66778,
          likes: 297,
          comments: 6,
          shares: 4,
          follows: 39,
          profile_visits: 193,
          source: "mcp",
          imported_at: "2026-11-26T12:48:00Z",
        },
      ],
      "2026-11-01",
      "2026-11-30",
    );

    const tree = TikTokAdsView({
      data: {
        schemaReady: true,
        apiConfigured: false,
        account: {
          advertiser_id: "7704896690926698502",
          advertiser_name: "Sanghyang Indah Spa Resort",
          balance: 0,
          currency: "IDR",
          phone_verified: false,
          pixel_count: 0,
          observed_at: "2026-11-26T12:48:00Z",
          source: "mcp",
        },
        summary,
        latestObservedAt: "2026-11-26T12:48:00Z",
        latestDataDay: "2026-11-12",
      },
    });
    const rendered = textOf(tree);

    expect(collectElements(tree, (el) => el.type === SkeuoCard)).toHaveLength(0);
    expect(collectElements(tree, (el) => el.type === "details")).toHaveLength(1);
    expect(rendered).toContain("Sanghyang Indah Spa Resort");
    expect(rendered).toContain("perlu isi saldo");
    expect(rendered).toContain("Pembaruan via unggah laporan");
    expect(rendered).not.toContain("Developer App");
    expect(rendered).toContain("WEBSITE SANGHYANG.COM");
    expect(rendered).toContain("Aktif, belum ada iklan");
    expect(rendered).toContain("300.741");
    expect(rendered).not.toContain("—");
  });

  it("menampilkan tanggal dinamis dari latestDataDay tanpa hardcode November ketika periode terpilih kosong", () => {
    const tree = TikTokAdsView({
      data: {
        schemaReady: true,
        apiConfigured: false,
        account: null,
        summary: summarizeTikTokPeriod([], [], "2026-12-01", "2026-12-31"),
        latestObservedAt: "2026-10-16T08:00:00Z",
        latestDataDay: "2026-10-15",
      },
    });
    const rendered = textOf(tree);

    expect(rendered).toContain("Belum ada data");
    expect(rendered).toContain("15/10/2026");
    expect(rendered).not.toContain("November");
    expect(rendered).not.toContain("—");
  });

  it("membuka form unggah langsung tanpa lipatan dan menampilkan pesan umum saat belum ada data sama sekali", () => {
    const tree = TikTokAdsView({
      data: {
        schemaReady: true,
        apiConfigured: false,
        account: null,
        summary: summarizeTikTokPeriod([], [], "2026-12-01", "2026-12-31"),
        latestObservedAt: null,
        latestDataDay: null,
      },
    });
    const rendered = textOf(tree);

    expect(collectElements(tree, (el) => el.type === SkeuoCard)).toHaveLength(0);
    expect(collectElements(tree, (el) => el.type === "details")).toHaveLength(0);
    expect(rendered).toContain("Belum ada data");
    expect(rendered).toContain("Unggah Laporan TikTok Ads Manager");
    expect(rendered).not.toContain("November");
    expect(rendered).not.toContain("Developer App");
    expect(rendered).not.toContain("—");
  });
});
