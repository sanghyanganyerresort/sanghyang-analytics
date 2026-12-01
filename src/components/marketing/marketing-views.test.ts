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
import { StrategyView } from "./strategy-view";
import { MediaSosialView, PostThumbnail, SocialPostGridCard } from "./media-sosial-view";
import { SnLastUpdateDetails, SnUpdateAllButton } from "./sn-update-all";
import { SnWeeklyActions } from "./sn-market-steps";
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
import { sanitizeStrategyText, type SnOutletFinding, type SnSocialPost } from "@/lib/marketing/market-intelligence-types";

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
    const text = collectText(tree);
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
    expect(text).toContain("Views terpantau");
    expect(text).toContain("1.034 views");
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

describe("Temuan audit pemasaran: sanitizeStrategyText dan SnWeeklyActions WhatsApp label", () => {
  const origNavigator = globalThis.navigator;
  const origWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    resetHooks();
    Object.defineProperty(globalThis, "window", {
      value: { setTimeout: vi.fn(() => 0) },
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "navigator", { value: origNavigator, configurable: true });
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
    }
  });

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

  it("uses official OUTLET_LABELS instead of outletKey.toUpperCase() in SnWeeklyActions copyToWhatsApp", () => {
    const written: string[] = [];
    Object.defineProperty(globalThis, "navigator", {
      value: {
        clipboard: {
          writeText: vi.fn(async (text: string) => {
            written.push(text);
          }),
        },
      },
      configurable: true,
    });

    const findings: SnOutletFinding[] = [
      {
        id: "f1",
        type: "price",
        title: "Tinjau harga paket makan malam",
        summary: "Selisih harga cukup jauh.",
        action: "improve",
        priority: "high",
        steps: ["Bandingkan porsi dengan menu kompetitor inti"],
        evidenceIds: [],
      },
    ];

    const cases: Array<[string, string, string]> = [
      ["sunset-grill", "*Outlet:* Sunset Grill", "SUNSET-GRILL"],
      ["dbistro", "*Outlet:* D'Bistro", "DBISTRO"],
      ["resort", "*Outlet:* Kamar & Resort", "RESORT"],
      ["all", "*Outlet:* Semua Outlet", "ALL"],
    ];

    for (const [outletKey, expectedLabel, forbiddenUpper] of cases) {
      resetHooks();
      written.length = 0;
      const tree = renderWithHooks(SnWeeklyActions, { findings, outletKey });
      const copyBtn = findElements(
        tree,
        (el) => el.type === "button" && collectText(el).includes("Salin ringkasan aksi (WhatsApp)"),
      )[0];
      expect(copyBtn, outletKey).toBeDefined();
      (copyBtn.props.onClick as () => void)();
      expect(written[0], outletKey).toContain(expectedLabel);
      expect(written[0], outletKey).not.toContain(`*Outlet:* ${forbiddenUpper}`);
    }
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

  it("SocialPromoAuditView menyebut promo dan event, menolak tautan post_url tidak aman, dan bebas em dash", () => {
    const tree = renderExpanded(SocialPromoAuditView, {
      audits: [
        {
          event: {
            id: "ev-unsafe-url",
            post_date: "2026-11-21",
            platform: "instagram",
            outlet_name: "Dragon Beach Club (Indoor)",
            promo_title: "Promo Botol Member",
            menu_keyword: "MARTELL",
            post_url: "javascript:alert(1)",
            source_post_id: "src-1",
          },
          lift: {
            verdict: "MENUNGGU_DATA",
            reason: "Menunggu data kasir terbaru.",
            beforeQty: 0,
            beforeAmount: 0,
            beforeDays: 1,
            afterQty: 0,
            afterAmount: 0,
            afterDays: 0,
            qtyPct: null,
            days: [
              { date: "2026-11-14", qty: 0, amount: 0, hasData: true, after: false, isPost: false },
              { date: "2026-11-21", qty: 0, amount: 0, hasData: false, after: true, isPost: true },
            ],
          },
          menus: [],
        },
      ],
      problem: null,
      dataUntil: "2026-11-25",
      startDate: "2026-11-01",
      endDate: "2026-11-29",
      outlet: "dragon-beach-club",
      outletLabel: "Dragon Beach Club",
      outletPromo: { panels: [], dataUntil: "2026-11-25", problem: null },
    });
    const text = collectText(tree).replace(/\s+/g, " ");
    expect(text).toContain("seluruh promo dan event");
    expect(text).toContain("rincian penjualan barang kasir VHP");
    expect(text).not.toContain("promo aktif dan event");
    expect(text).not.toMatch(/daftar tim marketing/i);
    expect(text).not.toContain("—");
    expect(findElements(tree, (el) => el.type === "a" && collectText(el).includes("Buka di Instagram"))).toHaveLength(0);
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
    expect(text).toContain("terapi air panas alami langsung dari kawah gunung krakatau");
    expect(text).toContain("5 / 5");
    expect(text).toContain("Semua tersimpan");
    expect(text).not.toContain("Tidak ada ulasan pada periode dan saringan yang dipilih.");
  });
});
