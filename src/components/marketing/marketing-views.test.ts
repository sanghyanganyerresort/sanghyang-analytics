import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hookRuntime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effects: [] as Array<() => void | (() => void)>,
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = hookRuntime.cursor++;
      if (!(idx in hookRuntime.slots)) {
        hookRuntime.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = hookRuntime.slots[idx] as T;
        hookRuntime.slots[idx] = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      };
      return [hookRuntime.slots[idx] as T, setState] as const;
    },
    useMemo: <T,>(factory: () => T) => factory(),
    useCallback: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    useRef: <T,>(initial: T) => {
      const idx = hookRuntime.cursor++;
      if (!(idx in hookRuntime.slots)) {
        hookRuntime.slots[idx] = { current: initial };
      }
      return hookRuntime.slots[idx] as { current: T };
    },
    useEffect: (effect: () => void | (() => void)) => {
      hookRuntime.effects.push(effect);
    },
    useId: () => "test-modal-id",
    useTransition: () => [false, (fn: () => void) => fn()] as const,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

// Tab Media Sosial memuat Audit Promo Outlet; aksi servernya tidak dijalankan di uji tampilan.
vi.mock("@/lib/actions/social-promo", () => ({
  pullPromos: vi.fn(async () => ({ ok: "ok" })),
  ignorePromoEvent: vi.fn(async () => ({ ok: "Diabaikan." })),
}));

import crawled from "@/lib/market/marketing-sosmed.data.json";
import { evaluateSocialPromoPost } from "@/lib/market/marketing-sosmed";
import { InsightPasarView } from "./insight-pasar-view";
import {
  SnComparisonCard,
  SnFnbMatrixSection,
  SnResortMatrixSection,
  summarizeComparisonDetail,
} from "./sn-market-steps";
import { SnFnbDetailModal, SnHotelDetailModal } from "./sn-competitor-detail-modal";
import { StrategyView } from "./strategy-view";
import { MediaSosialView, PostThumbnail, SocialPostGridCard } from "./media-sosial-view";
import { SnLastUpdateDetails, SnUpdateAllButton } from "./sn-update-all";
import { SnUnderlineTabs } from "./sn-underline-tabs";
import { SnEntityHeader } from "./sn-entity-header";
import { SnMarketRail } from "./sn-market-rail";
import { SnPromoFeedList, SnPromoTable } from "./sn-promo-table";
import { SnCompetitorSocialPanel } from "./sn-competitor-social-panel";
import { SnInsightOverview } from "./sn-insight-overview";
import { MarketingFilterBar } from "./marketing-filter-bar";
import { OutletPromoAudit, effectChip } from "./outlet-promo-audit";
import { SocialPromoAuditView } from "./social-promo-audit";
import type { ChartPoint } from "@/lib/dashboard/day-series";
import type {
  OutletPromoPanel,
  PromoEffect,
  PromoLane,
  PromoOutletSalesGroup,
  PromoSalesDetail,
  PromoSoldItem,
} from "@/lib/marketing/outlet-promo-audit";
import {
  sanitizeStrategyText,
  type CompetitorSocialComparison,
  type SnRadarPromo,
  type SnSocialPost,
  type SocialCompareEntityRow,
} from "@/lib/marketing/market-intelligence-types";

function resetHooks() {
  hookRuntime.slots = [];
  hookRuntime.cursor = 0;
  hookRuntime.effects = [];
}

function renderWithHooks<P>(Component: (props: P) => ReactNode, props: P): ReactNode {
  hookRuntime.cursor = 0;
  hookRuntime.effects = [];
  return Component(props);
}

function expandElementTree(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expandElementTree);
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<Record<string, unknown>>;
  if (typeof el.type === "function") {
    return expandElementTree((el.type as (p: Record<string, unknown>) => ReactNode)(el.props));
  }
  const nextProps: Record<string, unknown> = { ...el.props };
  for (const [key, val] of Object.entries(el.props)) {
    if (key === "children" || isValidElement(val) || Array.isArray(val)) {
      nextProps[key] = expandElementTree(val as ReactNode);
    }
  }
  return { ...el, props: nextProps };
}

function renderExpanded<P>(Component: (props: P) => ReactNode, props: P): ReactNode {
  hookRuntime.cursor = 0;
  hookRuntime.effects = [];
  return expandElementTree(Component(props));
}

async function flushEffects() {
  const queued = hookRuntime.effects.splice(0);
  for (const fn of queued) fn();
  for (let i = 0; i < 4; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: Array<ReactElement<Record<string, unknown>>> = [],
): Array<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) {
    for (const item of node) findElements(item, predicate, out);
    return out;
  }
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

function collectText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(" ");
  if (!isValidElement(node)) return "";
  return collectText((node.props as { children?: ReactNode }).children);
}

describe("Kartu grid Media Sosial: foto yang gagal dimuat dan caption 3 baris", () => {
  beforeEach(() => resetHooks());

  it("mengganti foto yang gagal dimuat dengan tempat foto yang rapi", () => {
    const props = { src: "https://scontent.cdninstagram.com/kedaluwarsa.jpg", alt: "Pratinjau Reels @sanghyangresort, tayang 8 Nov 2026" };
    let tree = renderWithHooks(PostThumbnail, props);
    const img = findElements(tree, (el) => el.type === "img")[0];
    expect(img.props.referrerPolicy).toBe("no-referrer");
    expect(img.props.alt).toBe(props.alt);
    (img.props.onError as () => void)();
    tree = renderWithHooks(PostThumbnail, props);
    expect(findElements(tree, (el) => el.type === "img")).toHaveLength(0);
    expect(collectText(tree)).toContain("Foto tidak bisa dimuat");
  });

  it("membuka dan meringkas caption panjang satu kartu lewat tombol yang bisa difokus", () => {
    // Caption asli @sanghyangresort 8 Nov 2026 (pembacaan 10 Nov), cukup panjang untuk dipotong 3 baris.
    const real = crawled.posts.find((p) => p.url.includes("/DfeUWFsv-pk/"))!;
    const input = {
      outletKey: "resort" as const,
      platform: "instagram" as const,
      postType: "reels" as const,
      postedAt: real.postedAt,
      postUrl: real.url,
      caption: real.caption,
      metrics: null,
    };
    const post: SnSocialPost = { ...input, id: real.url, account: "sanghyangresort", sources: ["archive"], audit: evaluateSocialPromoPost(input) };
    const props = { post, followers: null, archiveDate: "2026-11-10" };
    const captionP = (root: ReactNode) => findElements(root, (el) => el.type === "p" && collectText(el).includes("keseruan hari ini"))[0];
    const toggle = (root: ReactNode) => findElements(root, (el) => el.type === "button" && /selengkapnya|ringkas/i.test(collectText(el)))[0];

    let tree = renderWithHooks(SocialPostGridCard, props);
    expect(String(captionP(tree).props.className)).toContain("line-clamp-3");
    expect(toggle(tree).props["aria-expanded"]).toBe(false);
    (toggle(tree).props.onClick as () => void)();
    tree = renderWithHooks(SocialPostGridCard, props);
    expect(String(captionP(tree).props.className)).not.toContain("line-clamp-3");
    expect(collectText(toggle(tree))).toContain("Ringkas teks");
    expect(toggle(tree).props["aria-expanded"]).toBe(true);
  });
});

describe("Marketing clients HTTP 401 session-expired handling", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => resetHooks());

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  const mock401Json = () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ ok: false, error: "Sesi login telah berakhir. Silakan login ulang." }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;
  };

  it("InsightPasarView shows session-expired message on 401 without blaming port 3002", async () => {
    mock401Json();
    const props = {
      startDate: "2026-11-01",
      endDate: "2026-11-25",
      isCustomRange: false,
      activeSubTab: "ringkasan" as const,
      initialOutlet: "resort",
    };
    renderWithHooks(InsightPasarView, props);
    await flushEffects();
    const tree = renderWithHooks(InsightPasarView, props);
    const text = collectText(tree);
    expect(text).toContain("Sesi login telah berakhir. Silakan login ulang.");
    expect(text).not.toContain("port 3002");
  });

  it("StrategyView shows session-expired message on 401 without blaming port 3002", async () => {
    mock401Json();
    const props = {
      startDate: "2026-11-01",
      endDate: "2026-11-25",
      isCustomRange: false,
      activeSubTab: "semua" as const,
      initialOutlet: "resort",
    };
    renderWithHooks(StrategyView, props);
    await flushEffects();
    const tree = renderWithHooks(StrategyView, props);
    const text = collectText(expandElementTree(tree));
    expect(text).toContain("Sesi login telah berakhir. Silakan login ulang.");
    expect(text).not.toContain("port 3002");
  });

  it("MediaSosialView shows session-expired message on 401 without blaming port 3002", async () => {
    mock401Json();
    const props = {
      startDate: "2026-11-01",
      endDate: "2026-11-25",
      activeOutlet: "resort" as const,
      promoAudit: { audits: [], problem: null, dataUntil: null },
      outletPromo: { panels: [], dataUntil: null, problem: null },
    };
    renderWithHooks(MediaSosialView, props);
    await flushEffects();
    const tree = renderWithHooks(MediaSosialView, props);
    const text = collectText(tree);
    expect(text).toContain("Sesi login telah berakhir. Silakan login ulang.");
    expect(text).not.toContain("port 3002");
    expect(text).not.toContain("Catat postingan tayang");
    expect(text).not.toContain("Dicatat tim");
    expect(text).not.toContain("dicatat tim");
    expect(text).not.toContain("Chat WhatsApp dari postingan");
    expect(text).not.toContain("Diisi tim");
  });

  it("MediaSosialView menghapus tombol/formulir catatan tim dan menampilkan Views terpantau", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          success: true,
          posts: [
            {
              id: "row-1",
              outletKey: "resort",
              platform: "instagram",
              postType: "reels",
              postedAt: "2026-11-27",
              publishedAt: "2026-11-27T10:11:00.000Z",
              postUrl: "https://www.instagram.com/sanghyangresort/reel/DgCA2XUPdFL/",
              account: "sanghyangresort",
              caption: "A day full of laughter",
              metrics: { views: 1034, likes: 25, comments: 1, shares: null, inquiriesWa: null },
              sources: ["meta", "extension"],
              imageUrl: "https://scontent.cdninstagram.com/ok.jpg",
              audit: evaluateSocialPromoPost({
                outletKey: "resort",
                platform: "instagram",
                postType: "reels",
                postedAt: "2026-11-27",
                postUrl: "https://www.instagram.com/sanghyangresort/reel/DgCA2XUPdFL/",
                caption: "A day full of laughter",
                metrics: { views: 1034, likes: 25, comments: 1, shares: null, inquiriesWa: null },
              }),
            },
          ],
          officialAccounts: [],
          accounts: [{ username: "sanghyangresort", outlet: null }],
          meta: { keyInstalled: true, connected: ["sanghyangresort"], unreadable: [], problem: null, perAccountLimit: 25 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ) as unknown as typeof fetch;
    const props = {
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      activeOutlet: "resort" as const,
      promoAudit: { audits: [], problem: null, dataUntil: null },
      outletPromo: { panels: [], dataUntil: null, problem: null },
    };
    renderWithHooks(MediaSosialView, props);
    await flushEffects();
    const tree = renderWithHooks(MediaSosialView, props);
    const text = collectText(tree);
    expect(text).toContain("Tayangan terpantau");
    expect(text).toContain("1.034 tayangan");
    expect(text).not.toContain("Catat postingan tayang");
    expect(text).not.toContain("dicatat tim");
    expect(text).not.toContain("Dicatat tim");
    expect(text).not.toContain("Diisi tim");
  });

  it("SnUpdateAllButton and SnLastUpdateDetails show session-expired message on 401", async () => {
    mock401Json();
    const btnProps = { onFinished: vi.fn() };
    renderWithHooks(SnUpdateAllButton, btnProps);
    await flushEffects();
    const fetchCalls = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(fetchCalls).toContain("/api/admin/scraping?lite=1");
    const btnTree = renderWithHooks(SnUpdateAllButton, btnProps);
    const btnText = collectText(btnTree);
    expect(btnText).toContain("Sesi login telah berakhir. Silakan login ulang.");
    expect(btnText).not.toContain("status 401");

    resetHooks();
    let detailsTree = renderWithHooks(SnLastUpdateDetails, {});
    const toggleBtn = findElements(detailsTree, (el) => el.type === "button")[0];
    (toggleBtn.props.onClick as () => void)();
    renderWithHooks(SnLastUpdateDetails, {});
    await flushEffects();
    detailsTree = renderWithHooks(SnLastUpdateDetails, {});
    const detailsText = collectText(detailsTree);
    expect(detailsText).toContain("Sesi login telah berakhir. Silakan login ulang.");
    expect(detailsText).not.toContain("status 401");
  });

  it("InsightPasarView shows unified single-server error message on 503 failure without mentioning port 3002", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: "Layanan sementara tidak tersedia" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    const props = {
      startDate: "2026-11-01",
      endDate: "2026-11-25",
      isCustomRange: false,
      activeSubTab: "ringkasan" as const,
      initialOutlet: "resort",
    };
    renderWithHooks(InsightPasarView, props);
    await flushEffects();
    const tree = renderWithHooks(InsightPasarView, props);
    const text = collectText(tree);
    expect(text).toContain("Data Insight Pasar tidak dapat dimuat");
    expect(text).not.toContain("port 3002");
    expect(text).not.toContain("SANGHYANG-NEWS");
  });
});

describe("Temuan audit pemasaran: sanitizeStrategyText", () => {
  it("removes obsolete 'halaman Untuk Direksi' references in sanitizeStrategyText", () => {
    const analysis = sanitizeStrategyText(
      "Harga item menu resmi Sunset Grill dibandingkan per item dengan item sebanding di menu kompetitor inti (bahan utama dan satuan harga sama) di Langkah 3 Insight Pasar dan halaman Untuk Direksi. Harga Sanghyang di tabel dari situs resmi.",
    );
    expect(analysis).not.toMatch(/Untuk Direksi/i);
    expect(analysis).toContain("di Langkah 3 Insight Pasar.");

    const rec = sanitizeStrategyText(
      "Tinjau item dengan selisih terbesar di halaman Untuk Direksi sebelum mengubah harga; harga bersih tetap tidak di bawah P25 kompetitor.",
    );
    expect(rec).not.toMatch(/Untuk Direksi/i);
    expect(rec).toContain("Insight Pasar");
  });
});

describe("Audit Promo dan Event Outlet UI (OutletPromoAudit & SocialPromoAuditView)", () => {
  beforeEach(() => resetHooks());

  const makeNovPoints = (): ChartPoint[] =>
    Array.from({ length: 29 }, (_, i) => {
      const day = String(i + 1).padStart(2, "0");
      const iso = `2026-11-${day}`;
      const hasData = i < 25;
      return {
        start: iso,
        end: iso,
        label: `${i + 1} Nov`,
        short: `${i + 1} Nov`,
        value: hasData ? 8_000_000 + i * 200_000 : null,
        changePct: hasData ? 12.5 : null,
        against: hasData ? "pekan lalu" : null,
      };
    });

  const makeEffect = (overrides: Partial<PromoEffect> = {}): PromoEffect => ({
    state: "dinilai",
    scope: "menu",
    scopeLabel: null,
    unitLabel: "porsi",
    comparisonBasis: "periode",
    matchedMenus: ["DBC MARTELL VSOP BOTTLE", "DBC CHIVAS REGAL 12"],
    isPartial: false,
    promoFrom: "2026-11-21",
    promoTo: "2026-11-25",
    promoDays: 5,
    promoDataDays: 5,
    promoQty: 4,
    promoAmount: 14_000_000,
    promoAvgQty: 0.8,
    promoAvg: 2_800_000,
    beforeFrom: "2026-10-03",
    beforeTo: "2026-10-31",
    beforeDataDays: 29,
    beforeQty: 7,
    beforeAmount: 24_500_000,
    beforeAvgQty: 7 / 29,
    beforeAvg: 24_500_000 / 29,
    changePct: 231.4,
    ...overrides,
  });

  const makeLane = (overrides: Partial<PromoLane> = {}): PromoLane => ({
    id: "lane-1",
    title: "All item Disc 20% + Free Cocktail untuk Martell, Chivas Regal dan Macallan",
    outlet: "dragon-beach-club",
    outletLabel: "Dragon Beach Club",
    source: "Instagram (Meta)",
    url: "https://www.instagram.com/p/DgKgACjEmV5/",
    origin: "postingan",
    entryKind: "promo",
    lifecycle: "aktif",
    span: { from: "2026-11-21", to: "2026-11-30", basis: "tertulis" },
    periodText: "21–30 Nov 2026",
    from: 20,
    to: 28,
    continuesBefore: false,
    continuesAfter: true,
    effect: makeEffect({ state: "sementara", isPartial: true }),
    ...overrides,
  });

  const makeDbcPanel = (lanes: PromoLane[]): OutletPromoPanel => ({
    id: "dragon-beach-club",
    label: "Dragon Beach Club",
    revenueOutlet: "d'Bar Karaoke & DBC",
    note: "Revenue Dragon Beach Club dan D'Bar tercatat sebagai satu outlet kasir VHP (d'Bar Karaoke & DBC), jadi grafiknya gabungan keduanya.",
    comparison: {
      from: "2026-10-03",
      to: "2026-10-31",
      days: 29,
      activeDays: 29,
      title: "Periode Sebelumnya (29 hari)",
      label: "3–31 Okt 2026 (29 hari)",
    },
    unit: "hari",
    points: makeNovPoints(),
    lastIndex: 24,
    total: 260_000_000,
    dataUntil: "2026-11-25",
    isCurrentPeriod: true,
    lanes,
  });

  const makeSoldItem = (overrides: Partial<PromoSoldItem> = {}): PromoSoldItem => ({
    menuName: "DBC MARTELL VSOP BOTTLE",
    vhpOutlet: "d'Bar Karaoke & DBC",
    category: "Beverage Alcoholic d'Bar",
    qty: 4,
    sales: 14_000_000,
    dailyAvgQty: 0.8,
    beforeQty: 7,
    beforeSales: 24_500_000,
    beforeDailyAvgQty: 0.24,
    matchedPromo: true,
    sharePct: 35.0,
    ...overrides,
  });

  const makeSalesDetail = (overrides: Partial<PromoSalesDetail> = {}): PromoSalesDetail => {
    const matchedItems: PromoSoldItem[] = [
      makeSoldItem({
        menuName: "DBC MARTELL VSOP BOTTLE",
        qty: 4,
        sales: 14_000_000,
        dailyAvgQty: 0.8,
        beforeQty: 7,
        beforeSales: 24_500_000,
        beforeDailyAvgQty: 0.24,
        matchedPromo: true,
        sharePct: 50.0,
      }),
      makeSoldItem({
        menuName: "DBC CHIVAS REGAL 12",
        qty: 0,
        sales: 0,
        dailyAvgQty: 0,
        beforeQty: 1,
        beforeSales: 2_500_000,
        beforeDailyAvgQty: 0.03,
        matchedPromo: true,
        sharePct: 0,
      }),
    ];
    const nonPromoItems: PromoSoldItem[] = Array.from({ length: 15 }, (_, idx) =>
      makeSoldItem({
        menuName: `NON PROMO DRINK ${String(idx + 1).padStart(2, "0")}`,
        qty: 2,
        sales: 1_000_000 - idx * 20_000,
        beforeQty: idx === 14 ? null : 1,
        beforeSales: idx === 14 ? null : 500_000,
        matchedPromo: false,
        sharePct: idx === 14 ? null : 3.5,
      }),
    );
    const items = [...matchedItems, ...nonPromoItems];
    const unmatchedSales = nonPromoItems.reduce((s, x) => s + x.sales, 0);
    const unmatchedQty = nonPromoItems.reduce((s, x) => s + x.qty, 0);
    const totalSales = 14_000_000 + unmatchedSales;
    const totalQty = 4 + unmatchedQty;

    const outletSales: PromoOutletSalesGroup[] = [
      {
        vhpOutlet: "d'Bar Karaoke & DBC",
        label: "Dragon Beach Club & D'Bar",
        isTargetOutlet: true,
        unitLabel: "porsi",
        totalQty,
        totalSales,
        matchedQty: 4,
        matchedSales: 14_000_000,
        itemCount: items.length,
        matchedItemCount: matchedItems.length,
        items,
      },
      {
        vhpOutlet: "Sunset Grill",
        label: "Sunset Grill",
        isTargetOutlet: false,
        unitLabel: "porsi",
        totalQty: 12,
        totalSales: 6_400_000,
        matchedQty: 0,
        matchedSales: 0,
        itemCount: 1,
        matchedItemCount: 0,
        items: [
          makeSoldItem({
            menuName: "GRILLED SEAFOOD PLATTER",
            vhpOutlet: "Sunset Grill",
            category: "Food Sunset Grill",
            qty: 12,
            sales: 6_400_000,
            beforeQty: 10,
            beforeSales: 5_200_000,
            matchedPromo: false,
            sharePct: 100.0,
          }),
        ],
      },
      {
        vhpOutlet: "d'Bistro",
        label: "D'Bistro",
        isTargetOutlet: false,
        unitLabel: "porsi",
        totalQty: 8,
        totalSales: 2_400_000,
        matchedQty: 0,
        matchedSales: 0,
        itemCount: 1,
        matchedItemCount: 0,
        items: [
          makeSoldItem({
            menuName: "SOP BUNTUT SANGHYANG",
            vhpOutlet: "d'Bistro",
            category: "Food d'Bistro",
            qty: 8,
            sales: 2_400_000,
            beforeQty: 6,
            beforeSales: 1_800_000,
            matchedPromo: false,
            sharePct: 100.0,
          }),
        ],
      },
      {
        vhpOutlet: "Room Service",
        label: "Room Service (D'Bistro)",
        isTargetOutlet: false,
        unitLabel: "porsi",
        totalQty: 3,
        totalSales: 450_000,
        matchedQty: 0,
        matchedSales: 0,
        itemCount: 1,
        matchedItemCount: 0,
        items: [
          makeSoldItem({
            menuName: "NASI GORENG KAMPUNG",
            vhpOutlet: "Room Service",
            category: "Food Room Service",
            qty: 3,
            sales: 450_000,
            beforeQty: 2,
            beforeSales: 300_000,
            matchedPromo: false,
            sharePct: 100.0,
          }),
        ],
      },
      {
        vhpOutlet: "Banquet",
        label: "Banquet (D'Bistro)",
        isTargetOutlet: false,
        unitLabel: "porsi",
        totalQty: 20,
        totalSales: 5_000_000,
        matchedQty: 0,
        matchedSales: 0,
        itemCount: 1,
        matchedItemCount: 0,
        items: [
          makeSoldItem({
            menuName: "BUFFET LUNCH PACKAGE",
            vhpOutlet: "Banquet",
            category: "Food Banquet",
            qty: 20,
            sales: 5_000_000,
            beforeQty: 0,
            beforeSales: 0,
            matchedPromo: false,
            sharePct: 100.0,
          }),
        ],
      },
      {
        vhpOutlet: "d'Spa",
        label: "D'Spa & Hot Spring",
        isTargetOutlet: false,
        unitLabel: "porsi",
        totalQty: 5,
        totalSales: 3_500_000,
        matchedQty: 0,
        matchedSales: 0,
        itemCount: 1,
        matchedItemCount: 0,
        items: [
          makeSoldItem({
            menuName: "SANGHYANG MASSAGE 90M",
            vhpOutlet: "d'Spa",
            category: "Spa Treatment",
            qty: 5,
            sales: 3_500_000,
            beforeQty: 4,
            beforeSales: 2_800_000,
            matchedPromo: false,
            sharePct: 100.0,
          }),
        ],
      },
      {
        vhpOutlet: "Front Office",
        label: "Kamar & Resort (Front Office)",
        isTargetOutlet: false,
        unitLabel: "malam",
        totalQty: 6,
        totalSales: 12_000_000,
        matchedQty: 0,
        matchedSales: 0,
        itemCount: 1,
        matchedItemCount: 0,
        items: [
          makeSoldItem({
            menuName: "Lodging (Room Revenue)",
            vhpOutlet: "Front Office",
            category: "Lodging (Room Revenue)",
            qty: 6,
            sales: 12_000_000,
            beforeQty: 5,
            beforeSales: 10_000_000,
            matchedPromo: false,
            sharePct: 100.0,
          }),
        ],
      },
    ];

    return {
      windowFrom: "2026-11-21",
      windowTo: "2026-11-25",
      windowDataDays: 5,
      beforeFrom: "2026-10-03",
      beforeTo: "2026-10-31",
      beforeDataDays: 29,
      hasData: true,
      comparisonLabel: "3–31 Okt 2026 (29 hari)",
      unitLabel: "porsi",
      totalQty,
      totalSales,
      matchedQty: 4,
      matchedSales: 14_000_000,
      matchedSharePct: Number(((14_000_000 / totalSales) * 100).toFixed(1)),
      unmatchedQty,
      unmatchedSales,
      itemCount: items.length,
      matchedItemCount: matchedItems.length,
      items,
      outletSales,
      ...overrides,
    };
  };

  it("menampilkan SEMUA promo (aktif, berakhir, akan datang) dan event pada periode terpilih secara bawaan tanpa tombol sembunyi", () => {
    const activePromo = makeLane({ salesDetail: makeSalesDetail() });
    const endedPromo = makeLane({
      id: "promo-ended",
      title: "Promo Awal Bulan Botol",
      lifecycle: "berakhir",
      span: { from: "2026-11-01", to: "2026-11-10", basis: "tertulis" },
      periodText: "1–10 Nov 2026",
      from: 0,
      to: 9,
      continuesAfter: false,
      salesDetail: makeSalesDetail({ windowFrom: "2026-11-01", windowTo: "2026-11-10" }),
    });
    const upcomingPromo = makeLane({
      id: "promo-upcoming",
      title: "Promo Akhir Bulan Cocktail",
      lifecycle: "akan-datang",
      span: { from: "2026-11-28", to: "2026-11-29", basis: "tertulis" },
      periodText: "28–29 Nov 2026",
      from: 27,
      to: 28,
      continuesAfter: false,
      effect: makeEffect({ state: "menunggu", promoQty: null, promoAmount: null, changePct: null }),
      salesDetail: makeSalesDetail({
        windowFrom: "2026-11-28",
        windowTo: "2026-11-25",
        hasData: false,
        items: [],
        outletSales: [],
      }),
    });
    const eventMirella = makeLane({
      id: "ev-mirella",
      title: "DJ MIRELLA",
      entryKind: "event",
      lifecycle: "berakhir",
      url: "https://www.instagram.com/dragonbeachclub/reel/DfL-JyBhOvd/",
      span: { from: "2026-11-06", to: "2026-11-06", basis: "tertulis" },
      periodText: "6 Nov 2026",
      from: 5,
      to: 5,
      continuesAfter: false,
      effect: makeEffect({
        state: "dinilai",
        scope: "event",
        comparisonBasis: "hari-sama",
        matchedMenus: [],
        promoFrom: "2026-11-06",
        promoTo: "2026-11-06",
        promoDays: 1,
        promoDataDays: 1,
        promoQty: null,
        promoAvgQty: null,
        promoAmount: 18_500_000,
        promoAvg: 18_500_000,
        beforeFrom: "2026-10-09",
        beforeTo: "2026-10-30",
        beforeDataDays: 4,
        beforeQty: null,
        beforeAvgQty: null,
        beforeAmount: 49_920_000,
        beforeAvg: 12_480_000,
        changePct: 48.2,
      }),
    });
    const eventRainy = makeLane({
      id: "ev-rainy",
      title: "Rainy party with @dj_bebyjulia0",
      entryKind: "event",
      lifecycle: "akan-datang",
      url: "https://www.instagram.com/sanghyangresort/reel/DgAA8cYSZib/",
      span: { from: "2026-11-27", to: "2026-11-27", basis: "tertulis" },
      periodText: "27 Nov 2026",
      from: 26,
      to: 26,
      continuesAfter: false,
      effect: makeEffect({
        state: "menunggu",
        scope: "event",
        comparisonBasis: "hari-sama",
        matchedMenus: [],
        promoFrom: "2026-11-27",
        promoTo: "2026-11-27",
        promoDays: 0,
        promoDataDays: 0,
        promoQty: null,
        promoAvgQty: null,
        promoAmount: null,
        promoAvg: null,
        beforeDataDays: 4,
        changePct: null,
      }),
    });

    const props = {
      panels: [makeDbcPanel([activePromo, upcomingPromo, eventMirella, eventRainy, endedPromo])],
      problem: null,
      range: "1–29 Nov 2026",
    };

    const tree = renderExpanded(OutletPromoAudit, props);
    const text = collectText(tree).replace(/\s+/g, " ");

    // Seluruh promo (termasuk yang berakhir) dan event tampil langsung tanpa tombol sembunyi.
    expect(text).toContain("All item Disc 20% + Free Cocktail");
    expect(text).toContain("Promo Awal Bulan Botol");
    expect(text).toContain("Promo Akhir Bulan Cocktail");
    expect(text).toContain("DJ MIRELLA");
    expect(text).toContain("Rainy party with @dj_bebyjulia0");
    expect(text).not.toMatch(/Lihat \d+ promo berakhir/i);
    expect(text).not.toContain("Sembunyikan promo berakhir");
    expect(text).not.toContain("disembunyikan dulu");

    // Lencana status ringkas (Aktif, Berakhir, Akan datang) hadir berdampingan dengan Promo/Event dan efek.
    expect(text).toContain("Aktif");
    expect(text).toContain("Berakhir");
    expect(text).toContain("Akan datang");

    // Lencana Event & penanda tanggal 6 Nov / 27 Nov tersedia jelas.
    const eventBadges = findElements(tree, (el) => el.props["data-entry-kind"] === "event");
    expect(eventBadges.length).toBeGreaterThanOrEqual(2);
    const eventMarkers = findElements(tree, (el) => typeof el.props["data-event-marker"] === "string");
    expect(eventMarkers.map((el) => el.props["data-event-marker"])).toEqual(expect.arrayContaining(["6 Nov", "27 Nov"]));

    // Bebas daftar tim marketing, em dash, dan nama mesin AI.
    expect(text).not.toMatch(/daftar tim marketing/i);
    expect(text).not.toContain("—");
    expect(text).not.toMatch(/\b(gemini|chatgpt|openai|claude)\b/i);
  });

  it("hover hanya menampilkan ringkasan efek dan petunjuk klik tanpa membuka tabel; klik promo membuka rincian penjualan barang VHP (Terkait promo vs Di luar promo + top 12 + Semua outlet) dan mencegah titik ganda", () => {
    const promo = makeLane({
      title: "All item Disc 20% + Free Cocktail untuk Martell, Chivas Regal danMacallan.",
      salesDetail: makeSalesDetail(),
    });
    const eventMirella = makeLane({
      id: "ev-mirella",
      title: "DJ MIRELLA",
      entryKind: "event",
      lifecycle: "berakhir",
      url: "https://www.instagram.com/dragonbeachclub/reel/DfL-JyBhOvd/",
      span: { from: "2026-11-06", to: "2026-11-06", basis: "tertulis" },
      periodText: "6 Nov 2026",
      from: 5,
      to: 5,
      continuesAfter: false,
      effect: makeEffect({
        state: "dinilai",
        scope: "event",
        comparisonBasis: "hari-sama",
        matchedMenus: [],
        promoFrom: "2026-11-06",
        promoTo: "2026-11-06",
        promoDays: 1,
        promoDataDays: 1,
        promoAmount: 18_500_000,
        promoAvg: 18_500_000,
        beforeAvg: 12_480_000,
        changePct: 48.2,
      }),
      salesDetail: makeSalesDetail({
        windowFrom: "2026-11-06",
        windowTo: "2026-11-06",
        windowDataDays: 1,
        beforeFrom: "2026-10-03",
        beforeTo: "2026-10-31",
        beforeDataDays: 4,
        comparisonLabel: "3–31 Okt 2026 (rata-rata 4 Jumat)",
        matchedQty: 0,
        matchedSales: 0,
        matchedSharePct: null,
        matchedItemCount: 0,
        totalQty: 14,
        totalSales: 18_500_000,
        unmatchedQty: 14,
        unmatchedSales: 18_500_000,
        itemCount: 2,
        items: [
          makeSoldItem({
            menuName: "DBC MARTELL VSOP BOTTLE",
            qty: 4,
            sales: 14_000_000,
            dailyAvgQty: 4,
            beforeQty: 3,
            beforeSales: 10_500_000,
            beforeDailyAvgQty: null,
            matchedPromo: false,
            sharePct: 75.7,
          }),
          makeSoldItem({
            menuName: "DBC SOFT DRINK",
            qty: 10,
            sales: 4_500_000,
            dailyAvgQty: 10,
            beforeQty: 8,
            beforeSales: 3_600_000,
            beforeDailyAvgQty: null,
            matchedPromo: false,
            sharePct: 24.3,
          }),
        ],
      }),
    });
    const waitingEvent = makeLane({
      id: "ev-waiting",
      title: "Event Menunggu Data",
      entryKind: "event",
      lifecycle: "akan-datang",
      url: "javascript:alert(1)",
      span: { from: "2026-11-27", to: "2026-11-27", basis: "tertulis" },
      periodText: "27 Nov 2026",
      from: 26,
      to: 26,
      continuesAfter: false,
      effect: makeEffect({ state: "menunggu", scope: "event", comparisonBasis: "hari-sama", matchedMenus: [], changePct: null }),
      salesDetail: {
        windowFrom: "2026-11-27",
        windowTo: "2026-11-25",
        windowDataDays: 0,
        beforeFrom: null,
        beforeTo: null,
        beforeDataDays: 0,
        hasData: false,
        comparisonLabel: null,
        unitLabel: "porsi",
        totalQty: 0,
        totalSales: 0,
        matchedQty: 0,
        matchedSales: 0,
        matchedSharePct: null,
        unmatchedQty: 0,
        unmatchedSales: 0,
        itemCount: 0,
        matchedItemCount: 0,
        items: [],
        outletSales: [],
      },
    });

    const props = {
      panels: [makeDbcPanel([promo, eventMirella, waitingEvent])],
      problem: null,
      range: "1–29 Nov 2026",
    };

    let tree = renderExpanded(OutletPromoAudit, props);

    // 1. Hover promo tanpa klik: tampilkan ringkasan efek + petunjuk klik, TIDAK membuka panel tabel penjualan barang.
    const promoBtnInitial = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Martell"))[0];
    expect(promoBtnInitial).toBeDefined();
    expect(promoBtnInitial.props["aria-pressed"]).toBe(false);
    expect(promoBtnInitial.props["aria-expanded"]).toBe(false);
    (promoBtnInitial.props.onMouseEnter as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    let text = collectText(tree).replace(/\s+/g, " ");
    expect(text).toContain("Klik untuk membuka rincian barang terjual di kasir VHP");
    expect(text).not.toContain("Data Penjualan Kasir VHP");
    // Tidak ada titik ganda ("danMacallan..") meski judul berakhir titik.
    expect(text).toContain("danMacallan.");
    expect(text).not.toContain("danMacallan..");
    (promoBtnInitial.props.onMouseLeave as () => void)();

    // 2. Klik promo -> kunci pilihan, buka panel Data Penjualan Kasir VHP (default Outlet ini, 2 item terkait promo di atas + top 12 non-promo).
    (promoBtnInitial.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    const promoBtnClicked = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Martell"))[0];
    expect(promoBtnClicked.props["aria-pressed"]).toBe(true);
    expect(promoBtnClicked.props["aria-expanded"]).toBe(true);

    text = collectText(tree).replace(/\s+/g, " ");
    expect(text).toContain("Data Penjualan Kasir VHP");
    expect(text).toContain("Tutup rincian");
    expect(text).toContain("Pembanding: 3–31 Okt 2026 (29 hari)");
    // Ketika durasi promo (5 hari) berbeda dari pembanding (29 hari), kolom Pembanding wajib tampilkan total porsi + laju harian.
    expect(text).toContain("7 porsi (0,24/hari)");
    expect(text).not.toContain("4 pekan sblm");
    expect(text).not.toContain("4 pekan sebelumnya");
    expect(text).toContain("Outlet ini (Dragon Beach Club)");
    expect(text).toContain("Semua outlet (7 outlet)");
    expect(text).toContain("Terkait promo");
    expect(text).toContain("Di luar promo");
    expect(text).toContain("Total terjual");
    expect(text).toContain("Semua terjual (17)");
    expect(text).toContain("Terkait promo (2)");
    expect(text).toContain("Di luar promo (15)");
    expect(text).toContain("DBC MARTELL VSOP BOTTLE");
    expect(text).toContain("DBC CHIVAS REGAL 12");
    expect(text).toContain("NON PROMO DRINK 01");
    expect(text).toContain("NON PROMO DRINK 12");
    // Item non-promo #13..#15 terpotong di balik tombol tampilkan semua.
    expect(text).not.toContain("NON PROMO DRINK 13");
    expect(text).toContain("Tampilkan semua 17 barang");
    // Item terkait promo muncul sebelum item non-promo.
    expect(text.indexOf("DBC MARTELL VSOP BOTTLE")).toBeLessThan(text.indexOf("NON PROMO DRINK 01"));
    // Bebas em dash bahkan untuk nilai null.
    expect(text).not.toContain("—");

    // 3. Klik "Tampilkan semua 17 barang" membuka item non-promo #13..#15.
    const expandBtn = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Tampilkan semua 17 barang"))[0];
    expect(expandBtn).toBeDefined();
    (expandBtn.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    text = collectText(tree).replace(/\s+/g, " ");
    expect(text).toContain("NON PROMO DRINK 15");
    expect(text).toContain("Ringkas daftar");
    expect(text).not.toContain("—");

    // 4. Filter cepat "Terkait promo (2)" hanya menampilkan item promo di tabel; "Di luar promo (15)" hanya non-promo di tabel.
    const getSalesSectionText = (root: ReactNode) => {
      const sec = findElements(
        root,
        (el) => el.type === "section" && String(el.props["aria-label"] ?? "").includes("Data Penjualan Kasir VHP"),
      )[0];
      expect(sec).toBeDefined();
      return collectText(sec).replace(/\s+/g, " ");
    };

    const matchedFilterBtn = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Terkait promo (2)"))[0];
    expect(matchedFilterBtn).toBeDefined();
    (matchedFilterBtn.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    let salesText = getSalesSectionText(tree);
    expect(salesText).toContain("DBC MARTELL VSOP BOTTLE");
    expect(salesText).toContain("DBC CHIVAS REGAL 12");
    expect(salesText).not.toContain("NON PROMO DRINK 01");

    const unmatchedFilterBtn = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Di luar promo (15)"))[0];
    expect(unmatchedFilterBtn).toBeDefined();
    (unmatchedFilterBtn.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    salesText = getSalesSectionText(tree);
    expect(salesText).toContain("NON PROMO DRINK 01");
    expect(salesText).not.toContain("DBC CHIVAS REGAL 12");
    expect(salesText).not.toContain("DBC MARTELL VSOP BOTTLE");

    // 5. Pindah ke tab "Semua outlet (7 outlet)" menampilkan semua outlet VHP dan bisa memilih outlet spesifik (mis. Sunset Grill).
    const allOutletsTab = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Semua outlet (7 outlet)"))[0];
    expect(allOutletsTab).toBeDefined();
    (allOutletsTab.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    text = collectText(tree).replace(/\s+/g, " ");
    expect(text).toContain("Sunset Grill");
    expect(text).toContain("D'Bistro");
    expect(text).toContain("Room Service (D'Bistro)");
    expect(text).toContain("Banquet (D'Bistro)");
    expect(text).toContain("D'Spa & Hot Spring");
    expect(text).toContain("Kamar & Resort (Front Office)");
    expect(text).toContain("Lodging (Room Revenue)");

    const sunsetChip = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Sunset Grill"))[0];
    expect(sunsetChip).toBeDefined();
    (sunsetChip.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    text = collectText(tree).replace(/\s+/g, " ");
    expect(text).toContain("GRILLED SEAFOOD PLATTER");
    expect(text).not.toContain("Lodging (Room Revenue)");

    // 6. Klik "Tutup rincian" menutup panel penjualan barang.
    const closeBtn = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Tutup rincian"))[0];
    expect(closeBtn).toBeDefined();
    (closeBtn.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    expect(collectText(tree)).not.toContain("Data Penjualan Kasir VHP");

    // 7. Klik event DJ MIRELLA -> arsir 1 hari (6 Nov), tampilkan basis penilaian event & panel penjualan hari event (tanpa filter promo).
    const mirellaBtn = findElements(tree, (el) => el.type === "button" && collectText(el).includes("DJ MIRELLA"))[0];
    expect(mirellaBtn).toBeDefined();
    (mirellaBtn.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    text = collectText(tree).replace(/\s+/g, " ");
    expect(text).toContain("DJ MIRELLA");
    expect(text).toContain("Pembanding: 3–31 Okt 2026 (rata-rata 4 Jumat)");
    expect(text).toContain("Basis penilaian event:");
    expect(text).not.toContain("Menu kasir VHP yang dihitung:");
    expect(text).toContain("Data Penjualan Kasir VHP");
    expect(text).toContain("DBC SOFT DRINK");
    expect(text).not.toContain("Terkait promo (");
    const eventShade = findElements(tree, (el) => typeof el.props.className === "string" && el.props.className.includes("bg-lemon/30"))[0];
    expect(eventShade?.props.style).toEqual({
      left: `${(5 / 29) * 100}%`,
      width: `${(1 / 29) * 100}%`,
    });
    const eventLink = findElements(tree, (el) => el.type === "a" && collectText(el).includes("Buka sumber"))[0];
    expect(eventLink?.props.href).toBe("https://www.instagram.com/dragonbeachclub/reel/DfL-JyBhOvd/");

    // 8. Klik event menunggu data (hasData: false) & tautan javascript: -> tautan tidak dirender, status kosong jujur tanpa mock.
    const waitingBtn = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Event Menunggu Data"))[0];
    expect(waitingBtn).toBeDefined();
    (waitingBtn.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    text = collectText(tree).replace(/\s+/g, " ");
    expect(findElements(tree, (el) => el.type === "a" && collectText(el).includes("Buka sumber"))).toHaveLength(0);
    expect(text).toContain("Data Penjualan Kasir VHP");
    expect(text).toContain("Belum ada data penjualan barang kasir VHP");
    expect(text).not.toContain("—");
  });

  it("menampilkan nama kasir sub-outlet bila outlet target merupakan gabungan (mis. D'Bistro + Room Service + Banquet)", () => {
    const combinedPromo = makeLane({
      id: "promo-bistro",
      title: "Promo Sop Buntut 20%",
      outlet: "dbistro",
      outletLabel: "D'Bistro",
      salesDetail: makeSalesDetail({
        items: [
          makeSoldItem({
            menuName: "SOP BUNTUT SANGHYANG",
            vhpOutlet: "d'Bistro",
            qty: 10,
            sales: 3_000_000,
            matchedPromo: true,
            sharePct: 60.0,
          }),
          makeSoldItem({
            menuName: "NASI GORENG KAMPUNG",
            vhpOutlet: "Room Service",
            qty: 5,
            sales: 1_000_000,
            matchedPromo: false,
            sharePct: 20.0,
          }),
          makeSoldItem({
            menuName: "BUFFET LUNCH PACKAGE",
            vhpOutlet: "Banquet",
            qty: 4,
            sales: 1_000_000,
            matchedPromo: false,
            sharePct: 20.0,
          }),
        ],
        itemCount: 3,
        matchedItemCount: 1,
        totalQty: 19,
        totalSales: 5_000_000,
        matchedQty: 10,
        matchedSales: 3_000_000,
        matchedSharePct: 60.0,
        unmatchedQty: 9,
        unmatchedSales: 2_000_000,
      }),
    });

    const bistroPanel: OutletPromoPanel = {
      ...makeDbcPanel([combinedPromo]),
      id: "dbistro",
      label: "D'Bistro",
      revenueOutlet: "d'Bistro",
      note: null,
    };

    const props = { panels: [bistroPanel], problem: null, range: "1–29 Nov 2026" };
    let tree = renderExpanded(OutletPromoAudit, props);
    const btn = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Promo Sop Buntut 20%"))[0];
    (btn.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    const text = collectText(tree).replace(/\s+/g, " ");
    expect(text).toContain("d'Bistro");
    expect(text).toContain("Room Service");
    expect(text).toContain("Banquet");
    expect(text).not.toContain("—");
  });

  it("menampilkan laju harian hanya ketika durasi promo berbeda dari durasi periode pembanding, dan menampilkan label pembanding seragam di panel", () => {
    const equalDurationPromo = makeLane({
      id: "promo-full-29",
      title: "Promo Sebulan Penuh Martell",
      salesDetail: makeSalesDetail({
        windowFrom: "2026-11-01",
        windowTo: "2026-11-29",
        windowDataDays: 29,
        beforeFrom: "2026-10-03",
        beforeTo: "2026-10-31",
        beforeDataDays: 29,
        comparisonLabel: "3–31 Okt 2026 (29 hari)",
        items: [
          makeSoldItem({
            menuName: "DBC MARTELL VSOP BOTTLE",
            qty: 10,
            sales: 32_000_000,
            dailyAvgQty: 0.34,
            beforeQty: 7,
            beforeSales: 22_400_000,
            beforeDailyAvgQty: 0.24,
            matchedPromo: true,
            sharePct: 100,
          }),
        ],
      }),
    });

    const props = { panels: [makeDbcPanel([equalDurationPromo])], problem: null, range: "1–29 Nov 2026" };
    let tree = renderExpanded(OutletPromoAudit, props);
    expect(collectText(tree).replace(/\s+/g, " ")).toContain("Pembanding seragam: 3–31 Okt 2026 (29 hari)");

    const btn = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Promo Sebulan Penuh Martell"))[0];
    (btn.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    const text = collectText(tree).replace(/\s+/g, " ");
    expect(text).toContain("7 porsi");
    expect(text).not.toContain("(0,24/hari)");
    expect(text).not.toContain("4 pekan sebelumnya");
  });

  it("klik promo dengan dailySplit mengaktifkan batang 2 lapis hijau (promo) + abu-abu (non-promo) beserta persen dominasi promo, dan kembali normal saat ditutup atau memilih event", () => {
    const promoWithSplit = makeLane({
      id: "promo-split-1",
      title: "All item Disc 20% + Free Cocktail untuk Martell, Chivas Regal danMacallan",
      salesDetail: makeSalesDetail({
        matchedSales: 14_000_000,
        unmatchedSales: 26_000_000,
        totalSales: 40_000_000,
        matchedSharePct: 35,
        dailySplit: [
          { day: "2026-11-21", matchedSales: 0, unmatchedSales: 10_000_000, totalSales: 10_000_000, matchedSharePct: 0 },
          { day: "2026-11-22", matchedSales: 6_000_000, unmatchedSales: 4_000_000, totalSales: 10_000_000, matchedSharePct: 60 },
          { day: "2026-11-23", matchedSales: 8_000_000, unmatchedSales: 12_000_000, totalSales: 20_000_000, matchedSharePct: 40 },
        ],
      }),
    });
    const eventLane = makeLane({
      id: "ev-rainy-split",
      title: "Rainy party at dragon beach club",
      entryKind: "event",
      from: 26,
      to: 26,
      span: { from: "2026-11-27", to: "2026-11-27", basis: "tertulis" },
      periodText: "27 Nov 2026",
      effect: makeEffect({ state: "dinilai", scope: "event", matchedMenus: [] }),
      salesDetail: makeSalesDetail({ matchedSales: 0, matchedSharePct: null, dailySplit: [] }),
    });

    const props = { panels: [makeDbcPanel([promoWithSplit, eventLane])], problem: null, range: "1–29 Nov 2026" };
    let tree = renderExpanded(OutletPromoAudit, props);

    // Awal (belum memilih promo): mode batang normal, tanpa data-promo-bar.
    expect(findElements(tree, (el) => el.props["data-promo-bar"] === "stacked")).toHaveLength(0);

    // Klik promo: aktifkan 2 lapis hijau/abu-abu & tampilkan dominasi promo 35%.
    const promoBtn = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Martell"))[0];
    (promoBtn.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    expect(findElements(tree, (el) => el.props["data-promo-bar"] === "stacked").length).toBeGreaterThan(0);
    expect(findElements(tree, (el) => el.props["data-promo-layer"] === "promoted").length).toBeGreaterThan(0);
    expect(findElements(tree, (el) => el.props["data-promo-layer"] === "non-promoted").length).toBeGreaterThan(0);
    const activeText = collectText(tree).replace(/\s+/g, " ");
    expect(activeText).toContain("Dominasi promo 35,0%");
    expect(activeText).toContain("penjualan menu dipromosikan");
    expect(activeText).toContain("menu terjual non-promo");
    expect(activeText).not.toContain("—");

    // Klik event: kembali ke grafik normal (event tidak memakai pemisahan menu promo vs non-promo).
    const eventBtn = findElements(tree, (el) => el.type === "button" && collectText(el).includes("Rainy party"))[0];
    (eventBtn.props.onClick as () => void)();
    tree = renderExpanded(OutletPromoAudit, props);
    expect(findElements(tree, (el) => el.props["data-promo-bar"] === "stacked")).toHaveLength(0);
    expect(collectText(tree)).toContain("naik dari hari yang sama pekan lalu");
  });

  it("effectChip tidak pernah menampilkan Tanpa pembanding untuk baru-terjual, belum-terjual, menu-tidak-cocok, atau event berpembanding", () => {
    const cases: Array<{ label: string; lane: PromoLane; expected: string }> = [
      {
        label: "menu baru-terjual sementara",
        lane: makeLane({
          effect: makeEffect({ state: "baru-terjual", scope: "menu", promoQty: 2, isPartial: true, changePct: null }),
        }),
        expected: "Terjual 2 porsi, sementara",
      },
      {
        label: "event baru-terjual (sebelumnya Rp 0)",
        lane: makeLane({
          entryKind: "event",
          effect: makeEffect({
            state: "baru-terjual",
            scope: "event", comparisonBasis: "hari-sama",
            promoAmount: 12_500_000,
            promoQty: null,
            changePct: null,
          }),
        }),
        expected: "Rp 12,5 jt",
      },
      {
        label: "menu belum-terjual",
        lane: makeLane({
          effect: makeEffect({ state: "belum-terjual", scope: "menu", promoQty: 0, changePct: null }),
        }),
        expected: "0 porsi terjual",
      },
      {
        label: "event belum-terjual",
        lane: makeLane({
          entryKind: "event",
          effect: makeEffect({
            state: "belum-terjual",
            scope: "event", comparisonBasis: "hari-sama",
            promoAmount: 0,
            promoQty: null,
            changePct: null,
          }),
        }),
        expected: "Rp 0",
      },
      {
        label: "menu-tidak-cocok",
        lane: makeLane({
          effect: makeEffect({ state: "menu-tidak-cocok", scope: "tidak-cocok", changePct: null }),
        }),
        expected: "Menu belum cocok",
      },
      {
        label: "event dinilai naik",
        lane: makeLane({
          entryKind: "event",
          effect: makeEffect({
            state: "dinilai",
            scope: "event", comparisonBasis: "hari-sama",
            promoAmount: 18_500_000,
            beforeAvg: 12_480_000,
            changePct: 48.2,
          }),
        }),
        expected: "Naik 48,2%",
      },
      {
        label: "event menunggu data (27 Nov melewati data kasir 25 Nov)",
        lane: makeLane({
          entryKind: "event",
          effect: makeEffect({
            state: "menunggu",
            scope: "event", comparisonBasis: "hari-sama",
            promoAmount: null,
            changePct: null,
          }),
        }),
        expected: "Menunggu data",
      },
    ];

    for (const c of cases) {
      const chip = effectChip(c.lane);
      expect(chip.text, c.label).toBe(c.expected);
      expect(chip.text, c.label).not.toBe("Tanpa pembanding");
    }

    // Hanya beforeDataDays === 0 dengan state tanpa-pembanding yang boleh melabeli Tanpa pembanding.
    const trueNoBaseline = effectChip(
      makeLane({
        effect: makeEffect({ state: "tanpa-pembanding", beforeDataDays: 0, changePct: null }),
      }),
    );
    expect(trueNoBaseline.text).toBe("Tanpa pembanding");
  });

  it("SocialPromoAuditView hanya menampilkan Audit Promo Outlet (tanpa Menu promo dari postingan Instagram) dan bebas em dash", () => {
    const tree = renderExpanded(SocialPromoAuditView, {
      dataUntil: "2026-11-25",
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      outletLabel: "Dragon Beach Club",
      outletPromo: { panels: [], dataUntil: "2026-11-25", problem: null },
    });
    const text = collectText(tree).replace(/\s+/g, " ");
    expect(text).toContain("Audit Promo Outlet");
    expect(text).toContain("seluruh promo dan event");
    expect(text).toContain("rincian penjualan barang kasir VHP");
    expect(text).not.toContain("Menu promo dari postingan Instagram");
    expect(text).not.toContain("Tarik data");
    expect(text).not.toContain("Abaikan");
    expect(text).not.toContain("promo aktif dan event");
    expect(text).not.toMatch(/daftar tim marketing/i);
    expect(text).not.toContain("—");
  });

  it("InsightPasarView otomatis menampilkan ulasan tersimpan D'Spa beserta label jujur saat periode terpilih kosong", async () => {
    resetHooks();
    const summaryPayload = {
      range: { from: "2026-11-01", to: "2026-11-30", label: "1 Nov – 30 Nov 2026" },
      outlets: [
        {
          id: "dspa-id",
          key: "dspa",
          name: "D'Spa & Hot Spring Aquamedic (Sanghyang)",
          rating: 5,
          reviewCount: 6,
          sentimentDistribution: { positive: 0, neutral: 0, negative: 0, total: 0 },
          channelBreakdown: {
            google: { count: 0, positive: 0, rating: null },
            ota: { count: 0, positive: 0, rating: null },
            social: { count: 0, positive: 0, positiveRatio: null },
          },
          topAspects: [],
          reviews: [],
          allTimeGuestReviewCount: 3,
          allTimeReviews: [
            {
              id: "dspa-r1",
              externalId: "gmaps:1",
              source: "Google Maps",
              sourceUrl: "https://www.google.com/maps/place/d%27Spa+Terapi+Air+Panas+Alami/",
              rating: 5,
              reviewDate: "2026-04-05T04:04:29.916Z",
              text: "Tempat yang sangat bagus untuk rilexasi , karna ada terapi air panas alami langsung dari kawah gunung krakatau",
              sentiment: "positive",
              themes: ["spa & air panas"],
              verified: true,
            },
          ],
          allTimeSentimentDistribution: { positive: 3, neutral: 0, negative: 0, total: 3 },
          allTimeChannelBreakdown: {
            google: { count: 3, positive: 3, rating: 5 },
            ota: { count: 0, positive: 0, rating: null },
            social: { count: 0, positive: 0, positiveRatio: null },
          },
          allTimeTopAspects: [{ aspect: "pelayanan & staf", count: 2, positiveRatio: 100, negativeRatio: 0 }],
          findings: [],
        },
      ],
      comparisons: [],
      competitors: [],
      news: [],
      competitorSocialRadar: [],
      ownPromos: [],
      actionFindings: [],
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/market-intelligence/summary")) {
        return new Response(JSON.stringify(summaryPayload), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    const props = {
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      isCustomRange: false,
      activeSubTab: "kata-tamu" as const,
      initialOutlet: "dspa",
    };
    renderWithHooks(InsightPasarView, props);
    await flushEffects();
    const tree = renderWithHooks(InsightPasarView, props);
    const text = collectText(tree).replace(/\s+/g, " ");
    const entityHeader = findElements(tree, (el) => el.type === SnEntityHeader)[0];
    expect(entityHeader?.props.rating).toBe(5);
    expect(text).toContain("terapi air panas alami langsung dari kawah gunung krakatau");
    expect(text).toContain("5/5");
    expect(text).toContain("Semua tersimpan");
    expect(text).not.toContain("Tanpa tautan sumber");
    expect(text).not.toContain("Tidak ada ulasan pada periode dan saringan yang dipilih.");
  });
});

describe("Redesain Pluang Tampilan A & Perbandingan Sosmed Kompetitor", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => resetHooks());

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  const makeEmptyMetrics = (platform: "instagram" | "tiktok") => ({
    platform,
    handle: null,
    profileUrl: null,
    followers: null,
    followersObservedAt: null,
    profilePostsTotal: null,
    syncedPostsTotal: 0,
    postsInPeriod: 0,
    earliestPostDate: null,
    latestPostDate: null,
    lastSyncedAt: null,
    periodMetrics: {
      avgLikes: null,
      avgViews: null,
      avgComments: null,
      avgShares: null,
      likesCounted: 0,
      viewsCounted: 0,
      commentsCounted: 0,
      engagementRateByFollowersPct: null,
      engagementRateByViewsPct: null,
    },
    allTimeMetrics: {
      avgLikes: null,
      avgViews: null,
      avgComments: null,
      avgShares: null,
      likesCounted: 0,
      viewsCounted: 0,
      commentsCounted: 0,
      engagementRateByFollowersPct: null,
      engagementRateByViewsPct: null,
    },
  });

  const makeSampleSocialCompare = (): CompetitorSocialComparison => {
    const sanghyangRow: SocialCompareEntityRow = {
      entityId: "sanghyang:resort",
      name: "Sanghyang Indah Spa Resort",
      isSanghyang: true,
      compsetRole: "sanghyang",
      outlets: ["resort"],
      roadKm: 0,
      accountScope: "own_outlet",
      parentHotelName: null,
      instagram: {
        ...makeEmptyMetrics("instagram"),
        handle: "sanghyangresort",
        profileUrl: "https://www.instagram.com/sanghyangresort/",
        followers: 7822,
        profilePostsTotal: 1739,
        syncedPostsTotal: 1720,
        postsInPeriod: 12,
        latestPostDate: "2026-11-22",
        periodMetrics: {
          avgLikes: 42.5,
          avgViews: 1450,
          avgComments: 3.1,
          avgShares: 2.0,
          likesCounted: 12,
          viewsCounted: 6,
          commentsCounted: 12,
          engagementRateByFollowersPct: 0.58,
          engagementRateByViewsPct: 3.14,
        },
        allTimeMetrics: {
          avgLikes: 38.0,
          avgViews: 1200,
          avgComments: 2.5,
          avgShares: 1.5,
          likesCounted: 120,
          viewsCounted: 40,
          commentsCounted: 120,
          engagementRateByFollowersPct: 0.52,
          engagementRateByViewsPct: 3.2,
        },
      },
      tiktok: makeEmptyMetrics("tiktok"),
      commentSentiment: {
        totalAllTime: 48,
        totalInPeriod: 6,
        positive: 40,
        neutral: 6,
        negative: 2,
        positiveRatioPct: 83.3,
        topThemes: [{ theme: "kolam air panas", count: 14 }],
      },
      latestPosts: [],
    };

    const directRival: SocialCompareEntityRow = {
      entityId: "comp-aston",
      name: "Aston Anyer Beach Hotel",
      isSanghyang: false,
      compsetRole: "inti",
      outlets: ["resort"],
      roadKm: 4.8,
      accountScope: "direct",
      parentHotelName: null,
      instagram: {
        ...makeEmptyMetrics("instagram"),
        handle: "astonanyer",
        profileUrl: "https://www.instagram.com/astonanyer/",
        followers: 24500,
        profilePostsTotal: 980,
        syncedPostsTotal: 640,
        postsInPeriod: 18,
        latestPostDate: "2026-11-24",
        periodMetrics: {
          avgLikes: 85.4,
          avgViews: null,
          avgComments: 4.2,
          avgShares: null,
          likesCounted: 18,
          viewsCounted: 0,
          commentsCounted: 18,
          engagementRateByFollowersPct: 0.37,
          engagementRateByViewsPct: null,
        },
        allTimeMetrics: {
          avgLikes: 74.0,
          avgViews: null,
          avgComments: 3.8,
          avgShares: null,
          likesCounted: 200,
          viewsCounted: 0,
          commentsCounted: 200,
          engagementRateByFollowersPct: 0.32,
          engagementRateByViewsPct: null,
        },
      },
      tiktok: makeEmptyMetrics("tiktok"),
      commentSentiment: {
        totalAllTime: 30,
        totalInPeriod: 5,
        positive: 24,
        neutral: 4,
        negative: 2,
        positiveRatioPct: 80.0,
        topThemes: [{ theme: "pantai bersih", count: 9 }],
      },
      latestPosts: [
        {
          id: "p-safe",
          platform: "instagram",
          postType: "reels",
          postedAt: "2026-11-24",
          postUrl: "https://www.instagram.com/astonanyer/reel/DgSafe01/",
          captionExcerpt: "Liburan akhir pekan tepi pantai Anyer dengan paket keluarga.",
          imageUrl: "https://scontent.cdninstagram.com/aston-safe.jpg",
          likes: 112,
          views: 2800,
          comments: 6,
          shares: null,
        },
        {
          id: "p-unsafe",
          platform: "instagram",
          postType: "feed",
          postedAt: "2026-11-23",
          postUrl: "javascript:alert(1)",
          captionExcerpt: "Promo dianalisis oleh Gemini untuk liburan.",
          imageUrl: null,
          likes: null,
          views: null,
          comments: null,
          shares: null,
        },
      ],
    };

    const parentHotelRival: SocialCompareEntityRow = {
      entityId: "comp-lighthouse",
      name: "Lighthouse Restaurant & Bar",
      isSanghyang: false,
      compsetRole: "inti",
      outlets: ["dbistro"],
      roadKm: 7.2,
      accountScope: "parent_hotel",
      parentHotelName: "Mambruk Hotel & Convention",
      instagram: {
        ...makeEmptyMetrics("instagram"),
        handle: "mambrukhotel",
        profileUrl: "https://www.instagram.com/mambrukhotel/",
        followers: null,
        syncedPostsTotal: 0,
        postsInPeriod: 0,
      },
      tiktok: makeEmptyMetrics("tiktok"),
      commentSentiment: {
        totalAllTime: 0,
        totalInPeriod: 0,
        positive: 0,
        neutral: 0,
        negative: 0,
        positiveRatioPct: null,
        topThemes: [],
      },
      latestPosts: [],
    };

    return {
      outlet: "resort",
      outletLabel: "Kamar & Resort",
      range: { from: "2026-11-01", to: "2026-11-25", label: "1 Nov - 25 Nov 2026" },
      generatedAt: "2026-12-01T06:00:00.000Z",
      sanghyangRows: [sanghyangRow],
      competitorRows: [directRival, parentHotelRival],
      benchmarks: {
        competitorsWithIgData: 1,
        competitorsWithTikTokData: 0,
        competitorsTotal: 2,
        medianCompetitorIgFollowers: 24500,
        medianCompetitorIgPostsInPeriod: 18,
        medianCompetitorIgAvgLikesPeriod: 85.4,
        medianCompetitorIgErFollowersPeriodPct: 0.37,
      },
    };
  };

  it("SnUnderlineTabs mendukung mode tombol keyboard dan mode tautan tanpa em dash", () => {
    const selected: string[] = [];
    const btnTree = renderExpanded(SnUnderlineTabs, {
      ariaLabel: "Tab uji",
      activeKey: "ringkasan",
      onSelect: (k: string) => selected.push(k),
      items: [
        { key: "ringkasan", label: "Ringkasan" },
        { key: "sosmed", label: "Sosmed Kompetitor", badge: 5 },
      ],
    });
    const tabs = findElements(btnTree, (el) => el.type === "button" && el.props.role === "tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[0].props["aria-selected"]).toBe(true);
    expect(tabs[1].props["aria-selected"]).toBe(false);
    (tabs[1].props.onClick as () => void)();
    expect(selected).toEqual(["sosmed"]);

    const linkTree = renderExpanded(SnUnderlineTabs, {
      ariaLabel: "Tab tautan",
      activeKey: "sosmed",
      items: [
        { key: "ringkasan", label: "Ringkasan", href: "/marketing?bagian=insight-pasar&lihat=ringkasan" },
        { key: "sosmed", label: "Sosmed Kompetitor", href: "/marketing?bagian=insight-pasar&lihat=sosmed" },
      ],
    });
    const text = collectText(linkTree);
    expect(text).toContain("Ringkasan");
    expect(text).toContain("Sosmed Kompetitor");
    expect(text).not.toContain("—");
  });

  it("SnEntityHeader dan SnMarketRail menampilkan 4 metrik nyata non-BPS, ringkasan toggle, dan bebas em dash / nama mesin AI", () => {
    const headerTree = renderExpanded(SnEntityHeader, {
      selectedOutlet: "resort",
      sectionLabel: "Insight Pasar",
      title: "Kamar & Resort",
      periodLabel: "1 Nov - 25 Nov 2026",
      rating: 4.5,
      ratingCaption: "1.240 ulasan Google",
      verdict: { label: "Baik", detail: "84% memuji", tone: "good" },
      metrics: [
        { label: "Ulasan", value: "142" },
        { label: "Kompetitor", value: "6" },
        { label: "Promo", value: "3 / 9" },
        { label: "Berita", value: "5" },
      ],
      onSelectOutlet: vi.fn(),
    });
    const headerText = collectText(headerTree).replace(/\s+/g, " ");
    expect(headerText).toContain("Marketing");
    expect(headerText).toContain("Insight Pasar");
    expect(headerText).toContain("Kamar & Resort");
    expect(headerText).toContain("4,5 / 5");
    expect(headerText).toContain("84% memuji");
    expect(headerText).toContain("Kompetitor");
    expect(headerText).toContain("3 / 9");
    expect(headerText).toContain("Berita");
    expect(headerText).not.toContain("Peringkat");
    expect(headerText).not.toContain("—");

    resetHooks();
    const railProps = {
      selectedOutlet: "resort" as const,
      selectedOutletLabel: "Kamar & Resort",
      rating: 4.5,
      reviewCount: 1240,
      competitorCount: 6,
      ownPromoCount: 3,
      rivalPromoCount: 9,
      newsCount: 5,
      sentiment: { positive: 84, neutral: 10, negative: 6, total: 100 },
      executiveSummary: "Ringkasan pasar periode November tanpa nama mesin Gemini.",
      lastSyncText: "1 Des 2026, 06.15 WIB",
      totalReviewsText: "142 ulasan tercatat",
      onReloadData: vi.fn(),
      onDownloadPdf: vi.fn(),
      onOpenMethodology: vi.fn(),
    };
    let railTree = renderWithHooks(SnMarketRail, railProps);
    let railText = collectText(railTree).replace(/\s+/g, " ");
    expect(railText).toContain("Statistik Pasar");
    expect(railText).toContain("4,5 / 5");
    expect(railText).toContain("6 aktif");
    expect(railText).toContain("Promo Aktif");
    expect(railText).toContain("Kita 3 · Pesaing 9");
    expect(railText).toContain("5 kabar");
    expect(railText).toContain("Sentimen Tamu");
    expect(railText).toMatch(/84\s*%\s*Pujian/);
    expect(railText).toContain("Unduh PDF");
    expect(railText).toContain("Metodologi");
    expect(railText).not.toContain("Pangsa Pasar");
    expect(railText).not.toContain("TPK BPS");
    expect(railText).not.toContain("Indeks Harga");
    expect(railText).not.toContain("Market Cap");
    expect(railText).not.toContain("Lantai P25");
    expect(railText).not.toContain("Buka Strategy");
    expect(railText).not.toContain("—");
    expect(railText).not.toMatch(/\b(gemini|claude|openai|chatgpt|gpt|llm)\b/i);

    const toggleSummaryBtn = findElements(railTree, (el) => el.type === "button" && collectText(el).includes("Buka"))[0];
    expect(toggleSummaryBtn).toBeDefined();
    (toggleSummaryBtn.props.onClick as () => void)();
    railTree = renderWithHooks(SnMarketRail, railProps);
    railText = collectText(railTree);
    expect(railText).toContain("Tutup");
  });

  it("SnPromoFeedList menampilkan 4 kolom metadata, menyembunyikan harga kosong event tanpa Belum ada data, bebas em dash, dan menolak URL javascript:", () => {
    const items: SnRadarPromo[] = [
      {
        id: "own-p1",
        competitorName: "Sanghyang Indah Spa Resort",
        isOwn: true,
        platform: "website",
        title: "Paket Akhir Tahun Keluarga",
        description: "Menginap 2 malam termasuk sarapan.",
        promotionType: "paket_bundling",
        status: "active",
        startsAt: "2026-11-15",
        endsAt: "2026-12-31",
        price: 1850000,
        discount: 15,
        sourceUrl: "https://sanghyang.com/offers/akhir-tahun",
        kind: "promo",
      },
      {
        id: "rival-p1",
        competitorName: "Aston Anyer Beach Hotel",
        isOwn: false,
        platform: "instagram",
        title: "Live Music Malam Tahun Baru",
        description: "Acara pantai dianalisis oleh Gemini.",
        status: "upcoming",
        startsAt: "2026-12-31",
        endsAt: null,
        price: null,
        discount: null,
        sourceUrl: "javascript:alert(1)",
        kind: "event",
      },
    ];

    const tree = renderExpanded(SnPromoFeedList, { items, showDescription: true });
    const text = collectText(tree).replace(/\s+/g, " ");

    expect(text).toContain("Sanghyang");
    expect(text).toContain("Kompetitor");
    expect(text).toContain("Tempat");
    expect(text).toContain("Kategori");
    expect(text).toContain("Status & Periode");
    expect(text).toContain("Sumber");
    expect(text).toContain("Paket Akhir Tahun Keluarga");
    expect(text).toContain("Rp 1.850.000");
    expect(text).toContain("Acara terjadwal");
    expect(text).not.toContain("Belum ada data");
    expect(text).not.toContain("—");
    expect(text).not.toMatch(/\b(gemini|claude|openai|chatgpt|gpt|llm)\b/i);

    const links = findElements(tree, (el) => el.type === "a");
    expect(links.map((l) => l.props.href)).toEqual(["https://sanghyang.com/offers/akhir-tahun"]);
  });

  it("SnCompetitorSocialPanel menampilkan Sanghyang vs kompetitor, parent_hotel, nilai null sebagai Belum ada data, bebas AI & URL tidak aman, dan menangani 401", async () => {
    const sample = makeSampleSocialCompare();
    const tree = renderExpanded(SnCompetitorSocialPanel, {
      outlet: "resort",
      startDate: "2026-11-01",
      endDate: "2026-11-25",
      initialData: sample,
    });
    const text = collectText(tree).replace(/\s+/g, " ");

    expect(text).toContain("Sanghyang Indah Spa Resort");
    expect(text).toContain("Aston Anyer Beach Hotel");
    expect(text).toContain("Lighthouse Restaurant & Bar");
    expect(text).toContain("Via akun hotel induk");
    expect(text).toContain("Mambruk Hotel & Convention");
    expect(text).toContain("Belum ada data");
    expect(text).toContain("7.822");
    expect(text).toContain("24.500");
    expect(text).not.toContain("—");
    expect(text).not.toMatch(/\b(gemini|claude|openai|chatgpt|gpt|llm)\b/i);

    const postLinks = findElements(tree, (el) => el.type === "a");
    expect(postLinks.some((a) => String(a.props.href ?? "").startsWith("javascript:"))).toBe(false);
    expect(postLinks.some((a) => a.props.href === "https://www.instagram.com/astonanyer/reel/DgSafe01/")).toBe(true);

    // Penanganan HTTP 401 tanpa menyalahkan port 3002
    resetHooks();
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ ok: false, error: "Sesi login telah berakhir. Silakan login ulang." }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    const props401 = { outlet: "resort" as const, startDate: "2026-11-01", endDate: "2026-11-25" };
    renderWithHooks(SnCompetitorSocialPanel, props401);
    await flushEffects();
    const errTree = renderWithHooks(SnCompetitorSocialPanel, props401);
    const errText = collectText(errTree);
    expect(errText).toContain("Sesi login telah berakhir. Silakan login ulang.");
    expect(errText).not.toContain("port 3002");
  });

  it("InsightPasarView merender 9 tab terpadu, ringkasan tanpa BPS/Langkah Minggu Ini/Sintesis, Berita (alias langkah), serta Promo & Event dengan auto-bandingkan dari dropdown", async () => {
    const sampleSocial = makeSampleSocialCompare();
    const summaryPayload = {
      title: "Insight Pasar",
      generatedAt: "2026-12-01T06:00:00.000Z",
      range: { from: "2026-11-01", to: "2026-11-25", label: "1 Nov - 25 Nov 2026" },
      sanghyang: { rating: 4.5, reviewCount: 1240 },
      executiveSummary: "Kinerja layanan stabil sepanjang November.",
      syncStatus: { lastSyncAt: "2026-12-01T00:15:00.000Z", totalReviews: 142, verifiedReviews: 130 },
      outlets: [
        {
          id: "resort-id",
          key: "resort",
          name: "Sanghyang Indah Spa Resort",
          rating: 4.5,
          reviewCount: 1240,
          sentimentDistribution: { positive: 18, neutral: 2, negative: 2, total: 22 },
          topAspects: [{ aspect: "air panas alami", count: 9, positiveRatio: 90, negativeRatio: 5 }],
          reviews: [
            {
              id: "r-1",
              externalId: "gm-1",
              source: "Google Maps",
              sourceUrl: "https://maps.google.com/?cid=1",
              rating: 5,
              reviewDate: "2026-11-20",
              text: "Kolam air panas alami sangat nyaman untuk keluarga.",
              sentiment: "positive",
              themes: ["air panas alami"],
              verified: true,
            },
          ],
          findings: [
            {
              id: "f-1",
              type: "service",
              title: "Percepat respons check-in akhir pekan",
              summary: "Antrean sore Sabtu meningkat.",
              action: "improve",
              priority: "high",
              steps: ["Tambah petugas meja depan pada pukul 14.00-17.00"],
              evidenceIds: [],
            },
          ],
        },
      ],
      comparisons: [],
      ownPromos: [
        {
          id: "own-1",
          competitorName: "Sanghyang Indah Spa Resort",
          competitorOutlets: ["resort"],
          isOwn: true,
          platform: "website",
          title: "Paket Menginap Keluarga",
          status: "active",
          startsAt: "2026-11-01",
          endsAt: "2026-11-30",
          price: 1500000,
          kind: "promo",
        },
      ],
      competitorSocialRadar: [
        {
          id: "riv-1",
          competitorName: "Aston Anyer Beach Hotel",
          competitorOutlets: ["resort"],
          competitorIsLodging: true,
          platform: "instagram",
          title: "Diskon Kamar 20% November",
          status: "active",
          startsAt: "2026-11-05",
          endsAt: "2026-11-30",
          price: 1100000,
          discount: 20,
          kind: "promo",
        },
        {
          id: "riv-2",
          competitorName: "Aston Anyer Beach Hotel",
          competitorOutlets: ["resort"],
          competitorIsLodging: true,
          platform: "instagram",
          title: "Sunset Acoustic Weekend",
          status: "upcoming",
          startsAt: "2026-11-28",
          endsAt: null,
          price: null,
          discount: null,
          kind: "event",
        },
        {
          id: "riv-3",
          competitorName: "Mambruk Hotel & Convention",
          competitorOutlets: ["resort"],
          competitorIsLodging: true,
          platform: "website",
          title: "Paket Villa Akhir Pekan",
          status: "active",
          startsAt: "2026-11-10",
          endsAt: "2026-11-30",
          price: 1950000,
          discount: null,
          kind: "promo",
        },
      ],
      outletMarketShare: {
        resort: {
          outletKey: "resort",
          outletName: "Kamar & Resort",
          activeMonth: "November 2026",
          totalMarketSizeEstimated: 5_000_000_000,
          marketSharePercentage: 18.4,
          marketSegmentName: "Resort Bintang 4",
          marketRank: "#2 dari 7 resort",
          pricePositioningIndex: 104,
          pricePositioningCategory: "Balanced",
        },
      },
      news: [
        {
          title: "Festival Wisata Pesisir Anyer 2026",
          source: "Media Banten",
          date: "2026-11-21",
          category: "Acara",
          outlets: ["resort"],
          url: "https://example.com/berita-anyer",
          summary: "Rangkaian acara wisata akhir pekan di pesisir Anyer.",
        },
      ],
    };

    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify(summaryPayload), { status: 200, headers: { "content-type": "application/json" } }),
    ) as unknown as typeof fetch;

    // 1. Sub-tab ringkasan: 9 tab terpadu + SnEntityHeader (4 metrik non-BPS) + SnInsightOverview bersih
    const ringkasanProps = {
      startDate: "2026-11-01",
      endDate: "2026-11-25",
      isCustomRange: false,
      activeSubTab: "ringkasan" as const,
      initialOutlet: "resort",
      socialCompareInitialData: sampleSocial,
    };
    renderWithHooks(InsightPasarView, ringkasanProps);
    await flushEffects();
    const ringkasanTree = renderWithHooks(InsightPasarView, ringkasanProps);
    const entityHeaderEl = findElements(ringkasanTree, (el) => el.type === SnEntityHeader)[0];
    expect(entityHeaderEl).toBeDefined();
    // Tata letak 1 kolom lebar penuh (tanpa panel kanan SnMarketRail yang menjepit kolom kiri)
    expect(findElements(ringkasanTree, (el) => el.type === SnMarketRail)).toHaveLength(0);
    const actionsText = collectText(entityHeaderEl.props.actionsSlot as ReactNode).replace(/\s+/g, " ");
    expect(actionsText).toContain("Unduh PDF");
    expect(actionsText).toContain("Metodologi");
    expect(actionsText).toContain("Status & Sinkronisasi");
    const headerMetricLabels = (entityHeaderEl.props.metrics as Array<{ label: string }>).map((m) => m.label);
    expect(headerMetricLabels).toEqual(["Ulasan", "Kompetitor", "Promo", "Berita"]);

    const unifiedTabsInInsight = entityHeaderEl.props.tabsSlot as {
      type: unknown;
      props: { activeKey: string; items: Array<{ label: string }> };
    };
    expect(unifiedTabsInInsight?.type).toBe(SnUnderlineTabs);
    expect(unifiedTabsInInsight.props.activeKey).toBe("insight:ringkasan");
    const unifiedLabels = unifiedTabsInInsight.props.items.map((i) => i.label);
    expect(unifiedLabels).toEqual([
      "Ringkasan",
      "Kata Tamu",
      "Kompetitor",
      "Harga",
      "Promo & Event",
      "Berita",
      "Media Sosial",
      "Iklan",
      "Strategy",
    ]);

    const overviewEl = findElements(ringkasanTree, (el) => el.type === SnInsightOverview)[0];
    expect(overviewEl).toBeDefined();

    resetHooks();
    const overviewExpanded = expandElementTree(overviewEl);
    const overviewText = collectText(overviewExpanded).replace(/\s+/g, " ");
    expect(overviewText).toContain("Kata Tamu");
    expect(overviewText).toContain("Perbandingan Harga");
    expect(overviewText).toContain("Perbandingan Sosmed Kompetitor");
    expect(overviewText).toContain("Top 3 Promo & Event");
    expect(overviewText).toContain("Berita Terbaru");
    expect(overviewText).toContain("Festival Wisata Pesisir Anyer 2026");
    expect(overviewText).toContain("Lihat selengkapnya");
    expect(overviewText).not.toContain("Sintesis Head-to-Head");
    expect(overviewText).not.toContain("Langkah Minggu Ini");
    expect(overviewText).not.toContain("TPK BPS");
    expect(overviewText).not.toContain("Pangsa Pasar");
    expect(overviewText).not.toContain("Indeks Harga");
    expect(overviewText).not.toContain("Market Cap");

    // 2. Sub-tab berita (menerima alias lama "langkah"): hanya Berita Terbaru tanpa Langkah Minggu Ini
    resetHooks();
    const beritaProps = {
      ...ringkasanProps,
      activeSubTab: "langkah" as const,
    };
    renderWithHooks(InsightPasarView, beritaProps);
    await flushEffects();
    const beritaTree = renderWithHooks(InsightPasarView, beritaProps);
    const beritaText = collectText(beritaTree).replace(/\s+/g, " ");
    expect(beritaText).toContain("Berita Terbaru");
    expect(beritaText).toContain("Festival Wisata Pesisir Anyer 2026");
    expect(beritaText).not.toContain("Langkah minggu ini");
    expect(beritaText).not.toContain("Percepat respons check-in akhir pekan");

    // 3. Sub-tab promo: 1 baris kontrol (Semua/Promo/Event + dropdown pembanding otomatis), bebas tombol redundan
    resetHooks();
    const promoProps = {
      ...ringkasanProps,
      activeSubTab: "promo" as const,
    };
    renderWithHooks(InsightPasarView, promoProps);
    await flushEffects();
    let promoTree = renderWithHooks(InsightPasarView, promoProps);
    expect(findElements(promoTree, (el) => el.type === SnPromoFeedList)).toHaveLength(1);
    expect(findElements(promoTree, (el) => el.type === SnPromoTable)).toHaveLength(0);

    // Pastikan tombol pihak dan toggle Daftar/Bandingkan/Tabel yang tidak efektif sudah dihapus.
    const promoButtons = findElements(promoTree, (el) => el.type === "button").map((b) =>
      collectText(b).replace(/\s+/g, " ").trim(),
    );
    expect(promoButtons).toEqual(expect.arrayContaining(["Semua", "Promo", "Event"]));
    expect(promoButtons.some((t) => /Semua Pihak/i.test(t))).toBe(false);
    expect(promoButtons.some((t) => /^Sanghyang\s*\(/i.test(t))).toBe(false);
    expect(promoButtons.some((t) => /^Kompetitor\s*\(/i.test(t))).toBe(false);
    expect(promoButtons).not.toContain("Daftar");
    expect(promoButtons).not.toContain("Bandingkan");
    expect(promoButtons).not.toContain("Tabel");
    expect(promoButtons).not.toContain("Kembali ke semua");

    const initialFeedItems = findElements(promoTree, (el) => el.type === SnPromoFeedList)[0].props
      .items as SnRadarPromo[];
    expect(initialFeedItems.some((p) => p.isOwn)).toBe(true);
    expect(initialFeedItems.some((p) => p.competitorName === "Aston Anyer Beach Hotel")).toBe(true);
    expect(initialFeedItems.some((p) => p.competitorName === "Mambruk Hotel & Convention")).toBe(true);

    let compSelect = findElements(
      promoTree,
      (el) => el.type === "select" && el.props["aria-label"] === "Pilih kompetitor promo",
    )[0];
    expect(compSelect).toBeDefined();
    expect(compSelect.props.value).toBe("all");
    const selectText = collectText(compSelect).replace(/\s+/g, " ");
    expect(selectText).toContain("Semua promo & event (Sanghyang & kompetitor)");
    expect(selectText).toMatch(/Hanya Sanghyang\s*\(\s*1\s*\)/);
    expect(selectText).toMatch(/Bandingkan vs Aston Anyer Beach Hotel\s*\(\s*2\s*\)/);
    expect(selectText).toMatch(/Bandingkan vs Mambruk Hotel & Convention\s*\(\s*1\s*\)/);
    expect(collectText(promoTree)).not.toContain("—");

    // Memilih "own" menampilkan daftar terpadu khusus item Sanghyang saja
    (compSelect.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "own" },
    });
    promoTree = renderWithHooks(InsightPasarView, promoProps);
    const ownOnlyLists = findElements(promoTree, (el) => el.type === SnPromoFeedList);
    expect(ownOnlyLists).toHaveLength(1);
    const ownOnlyItems = ownOnlyLists[0].props.items as SnRadarPromo[];
    expect(ownOnlyItems).toHaveLength(1);
    expect(ownOnlyItems.every((p) => p.isOwn)).toBe(true);

    // Memilih satu kompetitor di dropdown OTOMATIS membuka tampilan perbandingan 2 kolom (Sanghyang vs kompetitor terpilih)
    compSelect = findElements(
      promoTree,
      (el) => el.type === "select" && el.props["aria-label"] === "Pilih kompetitor promo",
    )[0];
    (compSelect.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "Mambruk Hotel & Convention" },
    });
    promoTree = renderWithHooks(InsightPasarView, promoProps);
    const compareLists = findElements(promoTree, (el) => el.type === SnPromoFeedList);
    expect(compareLists).toHaveLength(2);
    expect(compareLists[0].props.compact).toBe(true);
    expect(compareLists[1].props.compact).toBe(true);
    expect((compareLists[0].props.items as SnRadarPromo[]).every((p) => p.isOwn)).toBe(true);
    expect(
      (compareLists[1].props.items as SnRadarPromo[]).every((p) => p.competitorName === "Mambruk Hotel & Convention"),
    ).toBe(true);
    expect((compareLists[1].props.items as SnRadarPromo[]).length).toBe(1);
    expect(
      findElements(promoTree, (el) => el.type === "select" && el.props["aria-label"] === "Pilih kompetitor promo"),
    ).toHaveLength(1);
    expect(collectText(promoTree)).not.toContain("—");

    // Filter jenis Event saat membandingkan tetap mempertahankan mode perbandingan 2 kolom (bukan keluar mendadak)
    const eventFilterBtn = findElements(promoTree, (el) => el.type === "button" && collectText(el).trim() === "Event")[0];
    expect(eventFilterBtn).toBeDefined();
    (eventFilterBtn.props.onClick as () => void)();
    promoTree = renderWithHooks(InsightPasarView, promoProps);
    const compareEventLists = findElements(promoTree, (el) => el.type === SnPromoFeedList);
    expect(compareEventLists).toHaveLength(2);
    expect((compareEventLists[1].props.items as SnRadarPromo[])).toHaveLength(0);
    expect(String(compareEventLists[1].props.emptyMessage)).toContain("Mambruk Hotel & Convention");

    const allKindBtn = findElements(promoTree, (el) => el.type === "button" && collectText(el).trim() === "Semua")[0];
    (allKindBtn.props.onClick as () => void)();
    promoTree = renderWithHooks(InsightPasarView, promoProps);

    // Klik tombol "Kembali ke semua" mengembalikan tampilan ke daftar terpadu
    const resetCompareBtn = findElements(
      promoTree,
      (el) => el.type === "button" && collectText(el).replace(/\s+/g, " ").trim() === "Kembali ke semua",
    )[0];
    expect(resetCompareBtn).toBeDefined();
    (resetCompareBtn.props.onClick as () => void)();
    promoTree = renderWithHooks(InsightPasarView, promoProps);
    expect(findElements(promoTree, (el) => el.type === SnPromoFeedList)).toHaveLength(1);
    const restoredItems = findElements(promoTree, (el) => el.type === SnPromoFeedList)[0].props
      .items as SnRadarPromo[];
    expect(restoredItems.some((p) => p.competitorName === "Aston Anyer Beach Hotel")).toBe(true);
    expect(restoredItems.some((p) => p.competitorName === "Mambruk Hotel & Convention")).toBe(true);

    // Kembali ke "all" lewat dropdown setelah membandingkan Aston juga mengembalikan daftar terpadu
    compSelect = findElements(
      promoTree,
      (el) => el.type === "select" && el.props["aria-label"] === "Pilih kompetitor promo",
    )[0];
    (compSelect.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "Aston Anyer Beach Hotel" },
    });
    promoTree = renderWithHooks(InsightPasarView, promoProps);
    expect(findElements(promoTree, (el) => el.type === SnPromoFeedList)).toHaveLength(2);
    expect((findElements(promoTree, (el) => el.type === SnPromoFeedList)[1].props.items as SnRadarPromo[])).toHaveLength(2);

    compSelect = findElements(
      promoTree,
      (el) => el.type === "select" && el.props["aria-label"] === "Pilih kompetitor promo",
    )[0];
    (compSelect.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "all" },
    });
    promoTree = renderWithHooks(InsightPasarView, promoProps);
    expect(findElements(promoTree, (el) => el.type === SnPromoFeedList)).toHaveLength(1);
  });

  it("InsightPasarView tab Promo & Event tetap rapi tanpa error saat outlet tidak memiliki promo kompetitor", async () => {
    const emptyRivalPayload = {
      title: "Insight Pasar",
      generatedAt: "2026-12-01T06:00:00.000Z",
      range: { from: "2026-11-01", to: "2026-12-01", label: "1 Nov - 1 Des 2026" },
      sanghyang: { rating: 4.5, reviewCount: 1240 },
      executiveSummary: null,
      syncStatus: { lastSyncAt: "2026-12-01T00:15:00.000Z", totalReviews: 12, verifiedReviews: 12 },
      outlets: [
        {
          id: "dbc-id",
          key: "dragon-beach-club",
          name: "Dragon Beach Club",
          rating: 4.8,
          reviewCount: 45,
          sentimentDistribution: { positive: 5, neutral: 0, negative: 0, total: 5 },
          topAspects: [],
          reviews: [],
          findings: [],
        },
      ],
      comparisons: [],
      ownPromos: [
        {
          id: "own-dbc-1",
          competitorName: "Dragon Beach Club",
          competitorOutlets: ["dragon-beach-club"],
          isOwn: true,
          platform: "instagram",
          title: "All item Disc 20% + Free Cocktail",
          status: "active",
          startsAt: "2026-11-21",
          endsAt: "2026-11-30",
          price: null,
          discount: 20,
          kind: "promo",
        },
      ],
      competitorSocialRadar: [],
      news: [],
    };
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify(emptyRivalPayload), { status: 200, headers: { "content-type": "application/json" } }),
    ) as unknown as typeof fetch;

    const props = {
      startDate: "2026-11-01",
      endDate: "2026-12-01",
      isCustomRange: false,
      activeSubTab: "promo" as const,
      initialOutlet: "dragon-beach-club",
    };
    renderWithHooks(InsightPasarView, props);
    await flushEffects();
    const tree = renderWithHooks(InsightPasarView, props);
    const compSelect = findElements(
      tree,
      (el) => el.type === "select" && el.props["aria-label"] === "Pilih kompetitor promo",
    )[0];
    expect(compSelect).toBeDefined();
    expect(compSelect.props.value).toBe("all");
    const selectText = collectText(compSelect).replace(/\s+/g, " ");
    expect(selectText).toContain("Semua promo & event");
    expect(selectText).toMatch(/Hanya Sanghyang\s*\(\s*1\s*\)/);
    expect(selectText).toContain("Belum ada promo kompetitor");

    const feeds = findElements(tree, (el) => el.type === SnPromoFeedList);
    expect(feeds).toHaveLength(1);
    expect((feeds[0].props.items as SnRadarPromo[])).toHaveLength(1);
    expect(collectText(tree)).not.toContain("—");
  });

  it("MediaSosialView menampilkan 2 sub-tab Akun Sanghyang | Kompetitor, tetap memuat Views terpantau, dan bebas Dicatat tim", async () => {
    const sampleSocial = makeSampleSocialCompare();
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          success: true,
          posts: [
            {
              id: "row-ms-1",
              outletKey: "resort",
              platform: "instagram",
              postType: "reels",
              postedAt: "2026-11-24",
              publishedAt: "2026-11-24T09:00:00.000Z",
              postUrl: "https://www.instagram.com/sanghyangresort/reel/DgTest01/",
              account: "sanghyangresort",
              caption: "Pemandangan pantai sore di Sanghyang",
              metrics: { views: 1034, likes: 25, comments: 1, shares: null, inquiriesWa: null },
              sources: ["meta", "extension"],
              imageUrl: "https://scontent.cdninstagram.com/ok.jpg",
              audit: evaluateSocialPromoPost({
                outletKey: "resort",
                platform: "instagram",
                postType: "reels",
                postedAt: "2026-11-24",
                postUrl: "https://www.instagram.com/sanghyangresort/reel/DgTest01/",
                caption: "Pemandangan pantai sore di Sanghyang",
                metrics: { views: 1034, likes: 25, comments: 1, shares: null, inquiriesWa: null },
              }),
            },
          ],
          officialAccounts: [],
          accounts: [{ username: "sanghyangresort", outlet: null }],
          meta: { keyInstalled: true, connected: ["sanghyangresort"], unreadable: [], problem: null, perAccountLimit: 25 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const props = {
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      activeOutlet: "resort" as const,
      socialCompareInitialData: sampleSocial,
    };

    renderWithHooks(MediaSosialView, props);
    await flushEffects();
    let tree = renderWithHooks(MediaSosialView, props);
    const kontenText = collectText(tree).replace(/\s+/g, " ");
    expect(kontenText).toContain("Tayangan terpantau");
    expect(kontenText).toContain("1.034 tayangan");
    expect(kontenText).not.toContain("Dicatat tim");
    expect(kontenText).not.toContain("Catat postingan tayang");
    expect(kontenText).not.toContain("Audit Promo Outlet");

    // Navigasi Marketing terpadu berada di 1 bilah SnUnderlineTabs (activeKey="media-sosial")
    const tabsEl = findElements(tree, (el) => el.type === SnUnderlineTabs)[0];
    expect(tabsEl).toBeDefined();
    expect(tabsEl.props.activeKey).toBe("media-sosial");

    // Hanya 2 pil sub-tab: Akun Sanghyang | Kompetitor
    const subTabs = findElements(tree, (el) => el.type === "button" && el.props.role === "tab");
    expect(subTabs.map((b) => collectText(b).trim())).toEqual(["Akun Sanghyang", "Kompetitor"]);

    // Pindah ke sub-tampilan Kompetitor melalui pil filter tipis di bawah bilah tab
    const compareTabBtn = subTabs[1];
    expect(compareTabBtn).toBeDefined();
    (compareTabBtn.props.onClick as () => void)();
    tree = renderWithHooks(MediaSosialView, props);
    const compareEl = findElements(tree, (el) => el.type === SnCompetitorSocialPanel)[0];
    expect(compareEl).toBeDefined();

    resetHooks();
    const compareExpanded = expandElementTree(compareEl);
    const compareText = collectText(compareExpanded).replace(/\s+/g, " ");
    expect(compareText).toContain("Sanghyang Indah Spa Resort");
    expect(compareText).toContain("Aston Anyer Beach Hotel");
    expect(compareText).not.toContain("Dicatat tim");

    // Cek mode compact MarketingFilterBar (chip ponsel Periode: ... tanpa em dash)
    resetHooks();
    const filterTree = renderExpanded(MarketingFilterBar, {
      section: "insight-pasar",
      view: "ringkasan",
      outlet: "resort",
      activeStartDate: "2026-11-01",
      activeEndDate: "2026-11-25",
      isCustomRange: true,
      maxDate: "2026-12-01",
      compact: true,
    });
    const filterText = collectText(filterTree).replace(/\s+/g, " ");
    expect(filterText).toContain("Periode:");
    expect(filterText).toContain("Terapkan");
    expect(filterText).toContain("Reset");
    expect(filterText).not.toContain("—");
  });
});

describe("KISS & YAGNI detail kartu kompetitor & modal harga: ringkas maksimal 1 paragraf", () => {
  beforeEach(() => resetHooks());

  it("SnComparisonCard merangkum bukti detail menjadi maksimal 1 paragraf tanpa daftar panjang, kutipan bahasa Inggris, atau 4 subjudul berulang", () => {
    const astonComp = {
      id: "aston-id",
      name: "Aston Anyer Beach Hotel",
      competitorName: "Aston Anyer Beach Hotel",
      outletName: "Sanghyang Indah Spa Resort",
      specs: {
        roadKm: 11.8,
        starRating: 4,
        roomCount: 101,
        websiteUrl: "https://anyer.astonhotelsinternational.com",
        mapsUrl: "https://maps.google.com/?q=Aston+Anyer",
        facilities: {
          roomSizeRangeLabel: "24–125 m²",
          smartTv: false,
          bathtub: true,
          infinityPool: true,
          poolType: "Infinity Pool",
          usp: "Resor modern pesisir kontemporer dengan ikonik Aquavillas di atas permukaan laut.",
        },
        visual: {
          ambience: "Suasana tropis yang tenang, cerah, dan hangat dengan pemandangan pantai langsung.",
          photoUrls: ["https://example.com/a.jpg"],
        },
        sources: [
          { label: "Situs resmi llms.archipelagointernational.com, 15 November 2026", url: "https://anyer.astonhotelsinternational.com" },
        ],
      },
      evidence: {
        strengths: [
          {
            text: "Rating Google Maps 4,7 dari 17.721 ulasan, di atas Sanghyang Indah Spa Resort (4,4 dari 3.060 ulasan).",
            basis: "rating",
            sources: [{ label: "Rating Google Maps Aston Anyer Beach Hotel, 25 November 2026", url: "https://maps.google.com/?q=1" }],
          },
          {
            text: "Tamu memuji kamar & kebersihan: 48 dari 48 ulasan yang membahasnya.",
            basis: "ulasan",
            quote: "pengalaman yang baik selama di aston, kamar dan pelayananna memuaskan",
            sources: [{ label: "Ulasan Google Maps, November 2026", url: "https://maps.google.com/?q=2" }],
          },
          {
            text: "Hotel Pier: kutipan situs resmi (bahasa Inggris).",
            basis: "fakta",
            quote: "Hotel Pier is Aston Anyer Beach Hotel's signature dining destination...",
            sources: [{ label: "Situs resmi llms.archipelagointernational.com, 15 November 2026", url: "https://anyer.astonhotelsinternational.com/pier" }],
          },
        ],
        gaps: [
          {
            text: "Keluhan tamu (2/5) soal pelayanan & staf.",
            basis: "ulasan",
            quote: "Tolong tingkatkan pelayanan anda...",
            sources: [{ label: "Ulasan Google Maps, November 2026", url: "https://maps.google.com/?q=3" }],
          },
          {
            text: "Keluhan tamu (1/5).",
            basis: "ulasan",
            quote: "CS ini hotel parah...",
            sources: [{ label: "Ulasan Google Maps, November 2026", url: "https://maps.google.com/?q=4" }],
          },
        ],
        opportunities: [
          {
            text: "Tonjolkan pelayanan & staf di Sanghyang Indah Spa Resort: tamu Aston Anyer Beach Hotel mengeluhkannya (1 ulasan), sedangkan 8 ulasan Sanghyang Indah Spa Resort memujinya.",
            basis: "tema",
            sources: [{ label: "Ulasan Google Maps, November 2026", url: "https://maps.google.com/?q=5" }],
          },
        ],
        observed: [
          {
            text: "Tarif OTA termurah per malam (semua tipe kamar), check-in 2 Des 2026 sampai 15 Des 2026: hari biasa Rp 1.109.056 (13 Des 2026, Agoda) sampai Rp 1.823.040 (9 Des 2026); akhir pekan Rp 1.305.344 (11 Des 2026, Agoda) sampai Rp 2.712.320 (12 Des 2026).",
            basis: "harga",
            sources: [{ label: "Google Travel, pemeriksaan 1 Desember 2026", url: null }],
          },
          {
            text: "deskripsi tempat: kutipan situs resmi (bahasa Inggris).",
            basis: "fakta",
            quote: "Escape the bustle of Jakarta...",
            sources: [{ label: "Situs resmi llms.archipelagointernational.com, 15 November 2026", url: "https://anyer.astonhotelsinternational.com" }],
          },
        ],
      },
    } as Parameters<typeof SnComparisonCard>[0]["comp"];

    const summary = summarizeComparisonDetail(astonComp, false);
    expect(summary.length).toBeGreaterThan(40);
    expect(summary.length).toBeLessThanOrEqual(450);
    expect(summary).not.toContain("\n");
    expect(summary).not.toMatch(/bahasa Inggris|Escape the bustle|Hotel Pier is Aston/i);

    const tree = renderExpanded(SnComparisonCard, {
      comp: astonComp,
      ratingInfo: { rating: 4.7, reviewCount: 17721 },
    });
    const detailsEls = findElements(tree, (el) => el.type === "details");
    expect(detailsEls).toHaveLength(1);
    const detailsNode = detailsEls[0];

    // Di dalam <details> tidak boleh ada daftar <ul>, kutipan <q>, atau 4 subjudul berulang
    expect(findElements(detailsNode, (el) => el.type === "ul")).toHaveLength(0);
    expect(findElements(detailsNode, (el) => el.type === "q")).toHaveLength(0);
    // Hanya maksimal 1 paragraf ringkasan di dalam <details>
    const detailParagraphs = findElements(detailsNode, (el) => el.type === "p");
    expect(detailParagraphs.length).toBeLessThanOrEqual(2); // 1 paragraf ringkasan + opsional 1 baris sumber
    const detailsText = collectText(detailsNode).replace(/\s+/g, " ");
    expect(detailsText).toContain("Ringkasan detail");
    expect(detailsText).not.toContain("Keunggulan Kompetitor:");
    expect(detailsText).not.toContain("Kelemahan & Celah Layanan:");
    expect(detailsText).not.toContain("Peluang Rebut Pasar:");
    expect(detailsText).not.toContain("Fakta teramati:");
    expect(detailsText).not.toMatch(/bahasa Inggris|Hotel Pier is Aston|CS ini hotel parah/i);
    expect(detailsText).not.toContain("—");
  });

  it("SnHotelDetailModal dan SnFnbDetailModal menyatukan narasi menjadi 1 paragraf ringkas tanpa blok teks berulang", () => {
    const hotelEntry = {
      name: "Aston Anyer Beach Hotel",
      role: "competitor",
      starLabel: "Bintang 4",
      distanceLabel: "11,8 km",
      ratingLabel: "4,7 (17.721 ulasan)",
      websiteUrl: "https://anyer.astonhotelsinternational.com",
      mapsUrl: "https://maps.google.com/?q=Aston+Anyer",
      auditRationale: "Kompetitor hotel bintang 4 berjarak 11,8 km dengan rating lebih tinggi dari Sanghyang.",
      facilityNarrative: [
        { text: "101 kamar dengan luas 24–125 m².", sources: [{ label: "Situs resmi", url: "https://anyer.astonhotelsinternational.com" }] },
        { text: "Kolam renang infinity langsung menghadap pantai.", sources: [{ label: "Situs resmi", url: "https://anyer.astonhotelsinternational.com" }] },
      ],
      roomCount: 101,
      roomCountLabel: "101 kamar",
      areaSummaryLabel: "24–125 m²",
      smartTvLabel: "TV biasa",
      bathtubLabel: "Ada",
      poolLabel: "Infinity Pool",
      roomTypes: [],
      specs: {
        category: "hotel",
        facilities: {
          usp: "Resor modern pesisir dengan Aquavillas di atas laut.",
          designStyle: "Modern pesisir kontemporer.",
          ambience: "Suasana tropis tenang.",
          keyElements: ["Aquavillas", "Infinity Pool", "Private Beach"],
        },
        visual: {
          designStyle: "Modern pesisir kontemporer.",
          ambience: "Suasana tropis tenang.",
          keyElements: ["Aquavillas", "Infinity Pool"],
          photoUrls: [],
        },
        sources: [{ label: "Situs resmi Aston", url: "https://anyer.astonhotelsinternational.com" }],
      },
    } as unknown as Parameters<typeof SnHotelDetailModal>[0]["hotel"];

    const hotelTree = renderExpanded(SnHotelDetailModal, { hotel: hotelEntry, onClose: vi.fn() });
    const hotelText = collectText(hotelTree).replace(/\s+/g, " ");
    expect(hotelText).toContain("Ringkasan");
    expect(hotelText).not.toContain("Ringkasan fasilitas");
    expect(hotelText).not.toContain("Gaya desain & karakter visual");
    expect(hotelText).not.toContain("Sumber grounding");

    const fnbEntry = {
      name: "Kamalika Beach Cafe & Resto",
      role: "competitor",
      distanceLabel: "1,4 km",
      ratingLabel: "4,5 (310 ulasan)",
      mapsUrl: "https://maps.google.com/?q=Kamalika",
      websiteUrl: null,
      auditRationale: "Resto pantai pesaing langsung Sunset Grill dengan harga menu lebih rendah.",
      menuItemCount: 2,
      menuRangeLabel: "Rp 25.000 – Rp 95.000",
      menuDetailLabel: "2 item menu",
      facilitiesLabel: "Area makan semi-terbuka langsung menghadap pantai dengan panggung santai.",
      countedItems: [{ name: "Ikan Bakar", price: 55000, category: "Seafood" }],
      excludedItems: [],
      menuSources: [{ label: "Daftar menu Google Maps", url: "https://maps.google.com/?q=Kamalika" }],
      menuChecked: [],
      specs: {
        facilities: { usp: "Konsep kafe pantai kasual harga terjangkau." },
        visual: {
          ambience: "Santai menghadap sunset.",
          materialsAndLighting: "Kayu dan lampu gantung hangat.",
          keyElements: ["Beanbag pantai", "Panggung akustik"],
          photoUrls: [],
        },
        sources: [{ label: "Google Maps Kamalika", url: "https://maps.google.com/?q=Kamalika" }],
      },
    } as unknown as Parameters<typeof SnFnbDetailModal>[0]["entry"];

    resetHooks();
    const fnbTree = renderExpanded(SnFnbDetailModal, { entry: fnbEntry, onClose: vi.fn() });
    const fnbText = collectText(fnbTree).replace(/\s+/g, " ");
    expect(fnbText).toContain("Ringkasan");
    expect(fnbText).toContain("Ikan Bakar");
    expect(fnbText).not.toContain("Fasilitas Venue, Konsep & Suasana");
    expect(fnbText).not.toContain("Material & Pencahayaan:");
    expect(fnbText).not.toContain("Sumber grounding");
  });

  it("SnResortMatrixSection merender rincian tipe kamar dalam sub-tabel sejajar tanpa rowSpan/colSpan berantakan atau conflictNote terpotong", () => {
    const matrix = {
      outletKey: "resort",
      outletName: "Kamar & Resort",
      kind: "resort",
      columns: [
        "No",
        "Tempat",
        "Bintang",
        "Jarak",
        "Tipe Kamar",
        "Luas",
        "Tarif kamar (biasa / akhir pekan)",
        "Rating Google",
        "Kamar",
        "Smart TV",
        "Bathtub",
        "Kolam / Air Panas",
        "Gaya Desain",
      ],
      note: "Tarif perbandingan terbaru.",
      hotelEntries: [
        {
          no: 4,
          competitorId: "nemuru-id",
          name: "Nemuru Grand Anyer Palazo",
          role: "competitor",
          starLabel: "Bintang 4",
          distanceLabel: "1,8 km",
          areaSummaryLabel: "29–49 m²",
          otaRateLabel: "Rp 462.815–Rp 1.700.000",
          breakfastSummaryLabel: "Termasuk sarapan",
          ratingLabel: "4,5 (272)",
          roomCount: null,
          roomCountLabel: "Belum ada data",
          smartTvLabel: "Smart TV",
          bathtubLabel: "Tidak",
          poolLabel: "Kolam Renang",
          designStyleLabel: "Modern tropis",
          websiteUrl: "https://be.dip.id/nemuru",
          mapsUrl: null,
          auditRationale: "Hotel bintang 4 terdekat dari Sanghyang.",
          roomTypes: [
            {
              name: "Town House 1 Bed Room - King Bed",
              category: "villa",
              bedrooms: 1,
              areaLabel: "38–42 m²",
              smartTvLabel: "Smart TV",
              bathtubLabel: "Tidak",
              breakfastLabel: "Termasuk sarapan",
              highlights: ["1 kamar tidur ranjang king (2 tamu)"],
              sourcePriority: "official",
              sourceLabel: "Booking engine resmi be.dip.id",
              sourceUrl: "https://be.dip.id/nemuru",
              conflictNote:
                "Nama tipe, fasilitas Smart TV, dan tarif memakai booking engine resmi be.dip.id (OTA tiket.com/Agoda memakai variasi nama '1-Bedroom Town House Villa'); luas 38–42 m² dilengkapi dari Traveloka/Klook/Hotels.com.",
              officialRate: {
                weekdayPrice: 800000,
                weekendPrice: 1100000,
                weekdayCheckIn: "2026-12-02",
                weekendCheckIn: "2026-12-05",
                weekdayBreakfast: true,
                weekendBreakfast: true,
                ratePlan: "ROOM BREAKFAST",
                breakfastLabel: "Termasuk sarapan",
                sourceLabel: "Booking engine resmi be.dip.id",
                sourceUrl: "https://be.dip.id/nemuru",
              },
              otaLowest: {
                weekdayPrice: 462815,
                weekendPrice: 475685,
                otaName: "Traveloka.com",
                otaUrl: "https://www.traveloka.com/nemuru",
                weekdayCheckIn: "2026-12-03",
                weekendCheckIn: "2026-12-04",
              },
            },
          ],
        },
      ],
    } as unknown as Parameters<typeof SnResortMatrixSection>[0]["matrix"];

    let tree = renderExpanded(SnResortMatrixSection, { matrix });
    const expandBtn = findElements(
      tree,
      (el) => el.type === "button" && String(el.props["aria-label"] ?? "").includes("Buka rincian tipe kamar"),
    )[0];
    expect(expandBtn).toBeDefined();
    (expandBtn.props.onClick as () => void)();

    tree = renderExpanded(SnResortMatrixSection, { matrix });
    const drawerRows = findElements(tree, (el) => el.type === "tr" && el.props["data-row"] === "room-types-drawer");
    expect(drawerRows).toHaveLength(1);

    // Tidak lagi memakai sub-baris rowSpan=2 atau colSpan=4 yang merusak kesejajaran kolom induk
    expect(findElements(tree, (el) => el.type === "td" && el.props.rowSpan === 2)).toHaveLength(0);
    expect(findElements(tree, (el) => el.type === "td" && el.props.colSpan === 4)).toHaveLength(0);

    // Sub-tabel punya header sendiri dan menyatukan nama tipe kamar + lencana 1 KT di 1 sel yang sama
    const drawerNode = drawerRows[0];
    const nestedTable = findElements(drawerNode, (el) => el.type === "table")[0];
    expect(nestedTable).toBeDefined();
    const nestedHeaders = findElements(nestedTable, (el) => el.type === "th" && el.props.scope === "col").map((th) =>
      collectText(th).trim(),
    );
    expect(nestedHeaders).toEqual(["Tipe Kamar", "Luas", "Tarif Situs Resmi", "Tarif OTA Termurah", "Fasilitas Kamar"]);

    const roomCell = findElements(nestedTable, (el) => el.type === "th" && el.props.scope === "row")[0];
    expect(roomCell).toBeDefined();
    const roomCellText = collectText(roomCell).replace(/\s+/g, " ");
    expect(roomCellText).toContain("Town House 1 Bed Room - King Bed");
    expect(roomCellText).toContain("1 KT");
    expect(roomCellText).toContain("1 kamar tidur ranjang king (2 tamu)");

    const drawerText = collectText(drawerNode).replace(/\s+/g, " ");
    expect(drawerText).toContain("Rp 800.000");
    expect(drawerText).toContain("Rp 462.815");
    expect(drawerText).toContain("38–42 m²");
    // conflictNote panjang tidak boleh dibuang mentah ke kolom kanan hingga terpotong
    expect(drawerText).not.toContain("OTA tiket.com/Agoda memakai variasi nama");
    expect(drawerText).not.toContain("—");
  });

  it("SnResortMatrixSection menyelaraskan header ringkasan 5 kolom selebar penuh dengan sub-detail Rincian tipe kamar tanpa ruang kosong kanan", () => {
    const matrix = {
      outletKey: "resort",
      outletName: "Kamar & Resort",
      kind: "resort",
      columns: [
        "No",
        "Tempat",
        "Bintang",
        "Jarak",
        "Tipe Kamar",
        "Luas",
        "Tarif kamar (biasa / akhir pekan)",
        "Rating Google",
        "Kamar",
        "Smart TV",
        "Bathtub",
        "Kolam / Air Panas",
        "Gaya Desain",
        "Audit pembanding",
      ],
      note: "Tarif perbandingan terbaru.",
      hotelEntries: [
        {
          no: 1,
          competitorId: "aston-id",
          name: "Aston Anyer Beach Hotel",
          role: "competitor",
          starLabel: "Bintang 4",
          distanceLabel: "11,8 km (15 mnt)",
          areaSummaryLabel: "24–125 m²",
          otaRateLabel: "Rp 1.109.056–Rp 4.908.879 / Rp 1.305.344–Rp 4.855.573",
          breakfastSummaryLabel: "Termasuk sarapan",
          ratingLabel: "4,7 (17.721)",
          roomCount: 101,
          roomCountLabel: "101",
          smartTvLabel: "Smart TV",
          bathtubLabel: "Sebagian (4/7)",
          poolLabel: "Infinity Pool",
          designStyleLabel: "Resor modern pesisir kontemporer dengan ikonik Aquavillas.",
          websiteUrl: "https://anyer.astonhotelsinternational.com",
          mapsUrl: null,
          auditRationale: "Hotel bintang 4 kompetitor langsung.",
          specs: { visual: { photoUrls: ["https://example.com/a.jpg", "https://example.com/b.jpg"] } },
          roomTypes: [
            {
              name: "Aquavillas",
              category: "villa",
              bedrooms: 1,
              areaLabel: "125 m²",
              smartTvLabel: "Smart TV",
              bathtubLabel: "Ada",
              breakfastLabel: "Termasuk sarapan",
              highlights: ["Overwater villas"],
              sourcePriority: "official",
              sourceLabel: "Situs resmi astonhotelsinternational.com",
              sourceUrl: "https://anyer.astonhotelsinternational.com",
              officialRate: null,
              officialUnavailableReason: "Booking engine situs resmi melarang pembacaan tarif otomatis",
              otaLowest: null,
            },
          ],
        },
      ],
    } as unknown as Parameters<typeof SnResortMatrixSection>[0]["matrix"];

    let tree = renderExpanded(SnResortMatrixSection, { matrix });
    const outerTable = findElements(tree, (el) => el.type === "table")[0];
    expect(outerTable).toBeDefined();
    const outerClass = String(outerTable.props.className ?? "");
    expect(outerClass).toContain("table-fixed");
    expect(outerClass).toContain("w-full");
    expect(outerClass).not.toContain("min-w-[980px]");

    // Header ringkasan harus ringkas 5 kolom agar seimbang dengan sub-detail dan tidak melebar 13 kolom
    const outerThead = findElements(outerTable, (el) => el.type === "thead")[0];
    const parentHeaders = findElements(outerThead, (el) => el.type === "th" && el.props.scope === "col").map((th) =>
      collectText(th).trim(),
    );
    expect(parentHeaders).toEqual([
      "Tempat",
      "Kamar & Luas",
      "Tarif Kamar (Biasa / Akhir Pekan)",
      "Rating Google",
      "Fasilitas & Gaya",
    ]);

    // Baris induk punya 5 sel yang serasi dan tetap memuat seluruh informasi inti tanpa data tiruan
    const parentRow = findElements(outerTable, (el) => el.type === "tr" && el.props["data-row"] === "tempat")[0];
    expect(parentRow).toBeDefined();
    const parentCells = findElements(parentRow, (el) => el.type === "th" || el.type === "td");
    expect(parentCells).toHaveLength(5);
    const parentText = collectText(parentRow).replace(/\s+/g, " ");
    expect(parentText).toContain("Aston Anyer Beach Hotel");
    expect(parentText).toContain("Bintang 4");
    expect(parentText).toContain("11,8 km (15 mnt)");
    expect(parentText).toContain("101 kamar");
    expect(parentText).toContain("24–125 m²");
    expect(parentText).toContain("Biasa:");
    expect(parentText).toContain("Akhir pekan:");
    expect(parentText).toContain("Rp 1.109.056–Rp 4.908.879");
    expect(parentText).toContain("Rp 1.305.344–Rp 4.855.573");
    expect(parentText).toContain("4,7");
    expect(parentText).toContain("(17.721)");
    expect(parentText).toContain("Smart TV");
    expect(parentText).toContain("Sebagian (4/7)");
    expect(parentText).toContain("Infinity Pool");
    expect(parentText).toContain("Resor modern pesisir kontemporer");

    // Buka detail kamar: drawer harus membentang penuh (tanpa max-w-[900px] / sticky) dan colSpan=5
    const expandBtn = findElements(
      tree,
      (el) => el.type === "button" && String(el.props["aria-label"] ?? "").includes("Buka rincian tipe kamar"),
    )[0];
    (expandBtn.props.onClick as () => void)();
    tree = renderExpanded(SnResortMatrixSection, { matrix });

    const drawerRow = findElements(tree, (el) => el.type === "tr" && el.props["data-row"] === "room-types-drawer")[0];
    expect(drawerRow).toBeDefined();
    const drawerTd = findElements(drawerRow, (el) => el.type === "td")[0];
    expect(drawerTd.props.colSpan).toBe(5);

    const drawerDivs = findElements(drawerTd, (el) => el.type === "div");
    expect(drawerDivs.some((d) => String(d.props.className ?? "").includes("max-w-[900px]"))).toBe(false);
    expect(drawerDivs.some((d) => String(d.props.className ?? "").includes("sticky"))).toBe(false);

    const nestedTable = findElements(drawerTd, (el) => el.type === "table")[0];
    expect(String(nestedTable.props.className ?? "")).toContain("w-full");
    expect(String(nestedTable.props.className ?? "")).toContain("table-fixed");
    expect(collectText(tree)).not.toContain("—");
  });

  it("SnFnbMatrixSection memakai struktur ringkas 5 kolom lebar penuh tanpa kolom No tersembunyi di balik sticky", () => {
    const matrix = {
      outletKey: "sunset-grill",
      outletName: "Sunset Grill",
      kind: "fnb",
      columns: [
        "No",
        "Tempat",
        "Jarak",
        "Rating Google",
        "Kisaran Menu / Paket",
        "Rincian Menu & Harga",
        "Fasilitas & Suasana",
        "Audit pembanding",
      ],
      note: "Daftar menu terverifikasi.",
      fnbEntries: [
        {
          no: 1,
          competitorId: "sg-own",
          name: "Sunset Grill",
          role: "sanghyang",
          parentName: null,
          roadKm: 0,
          distanceLabel: "Lokasi kita",
          ratingLabel: "4,6 (120)",
          menuRangeLabel: "Rp 45.000 – Rp 280.000",
          menuDetailLabel: "Ikan Bakar Rp 140.000, Udang Bakar Rp 120.000",
          facilitiesLabel: "Restoran tepi pantai terbuka menghadap matahari terbenam.",
          auditRationale: "Outlet milik Sanghyang.",
          menuItemCount: 24,
          websiteUrl: "https://sanghyang.com",
          mapsUrl: null,
        },
        {
          no: 2,
          competitorId: "kamalika-id",
          name: "Kamalika Beach Cafe & Resto",
          role: "inti",
          parentName: null,
          roadKm: 1.4,
          distanceLabel: "1,4 km (4 mnt)",
          ratingLabel: "4,5 (310)",
          menuRangeLabel: "Rp 25.000 – Rp 95.000",
          menuDetailLabel: "Ikan Bakar Rp 55.000",
          facilitiesLabel: "Area makan semi-terbuka di pantai.",
          auditRationale: "Kompetitor terdekat.",
          menuItemCount: 12,
          comparableGap: { percent: -35, items: 4 },
          websiteUrl: null,
          mapsUrl: null,
        },
      ],
      itemComparisons: [],
    } as unknown as Parameters<typeof SnFnbMatrixSection>[0]["matrix"];

    const tree = renderExpanded(SnFnbMatrixSection, { matrix });
    const table = findElements(tree, (el) => el.type === "table")[0];
    expect(table).toBeDefined();
    const tableClass = String(table.props.className ?? "");
    expect(tableClass).toContain("table-fixed");
    expect(tableClass).toContain("w-full");
    expect(tableClass).not.toContain("min-w-[780px]");

    const headers = findElements(table, (el) => el.type === "th" && el.props.scope === "col").map((th) =>
      collectText(th).trim(),
    );
    expect(headers).toEqual([
      "Tempat",
      "Rating Google",
      "Kisaran Menu / Paket",
      "Rincian Menu & Harga",
      "Fasilitas & Suasana",
    ]);

    const bodyRows = findElements(
      findElements(table, (el) => el.type === "tbody")[0],
      (el) => el.type === "tr",
    );
    expect(bodyRows).toHaveLength(2);
    for (const row of bodyRows) {
      const cells = findElements(row, (el) => el.type === "th" || el.type === "td");
      expect(cells).toHaveLength(5);
    }
    const text = collectText(table).replace(/\s+/g, " ");
    expect(text).toContain("Kamalika Beach Cafe & Resto");
    expect(text).toContain("1,4 km (4 mnt)");
    expect(text).toContain("4,5");
    expect(text).toContain("(310)");
    expect(text).not.toContain("—");
  });
});
