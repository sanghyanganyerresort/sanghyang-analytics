import { isValidElement, type ReactElement, type ReactNode } from "react";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  redirects: [] as string[],
  currentUser: {
    id: "u-farras",
    role: "staff",
    propertyId: "prop-1",
    propertyName: "Sanghyang Indah Spa Resort",
    username: "farras",
  } as {
    id: string;
    role: string;
    propertyId: string | null;
    propertyName: string | null;
    username: string;
  } | null,
  marketingRefused: null as Response | null,
  tiktokLoaded: 0,
  strategyLoaded: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: vi.fn(),
    get: vi.fn(),
    getAll: () => [],
  }),
}));
vi.mock("@/lib/market/refresh-heartbeat", () => ({
  lastRefreshAt: async () => "2026-12-01T00:00:00Z",
}));
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = runtime.cursor++;
      if (!(idx in runtime.slots)) {
        runtime.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = runtime.slots[idx] as T;
        runtime.slots[idx] = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      };
      return [runtime.slots[idx] as T, setState] as const;
    },
    useMemo: <T,>(factory: () => T) => factory(),
    useCallback: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    useRef: <T,>(initial: T) => {
      const idx = runtime.cursor++;
      if (!(idx in runtime.slots)) {
        runtime.slots[idx] = { current: initial };
      }
      return runtime.slots[idx] as { current: T };
    },
    useId: () => "test-rbac-id",
    useEffect: vi.fn(),
    useTransition: () => [false, (fn: () => void) => fn()] as const,
  };
});
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    runtime.redirects.push(url);
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/auth/role", () => ({
  currentUser: async () => runtime.currentUser,
}));
vi.mock("@/lib/marketing/web", async () => {
  const { isDashboardOnlyUser, isDataSheetsOnlyUser, isStrictDataSheetsOnlyUser } = await import(
    "@/lib/auth/capabilities"
  );
  return {
    HTML_HEADERS: { "content-type": "text/html; charset=utf-8" },
    marketingAccess: async () => {
      if (runtime.marketingRefused) return runtime.marketingRefused;
      if (!runtime.currentUser) return new Response("Silakan login.", { status: 401 });
      if (
        isDataSheetsOnlyUser(runtime.currentUser.username) ||
        isStrictDataSheetsOnlyUser(runtime.currentUser.username) ||
        isDashboardOnlyUser(runtime.currentUser.username)
      ) {
        return new Response("Anda tidak memiliki izin untuk mengakses fitur ini.", { status: 403 });
      }
      return null;
    },
    adsBalanceData: async () => ({ balance: null, at: "2026-12-01T00:00:00Z" }),
    weeklyReportPage: async () => "<html>Google Ads Report</html>",
    importWaBookings: async () => null,
    sanghyangPage: async () => "<html>Sanghyang Google Ads</html>",
  };
});
vi.mock("@/lib/marketing/outlet-promo-audit-data", () => ({
  loadOutletPromoAudit: async () => {
    runtime.strategyLoaded += 1;
    return { panels: [], dataUntil: null, problem: null };
  },
}));
vi.mock("@/lib/marketing/resort-demographics-server", () => ({
  loadVhpResortDemographics: async (startDate: string, endDate: string) => ({
    hasData: false,
    startDate,
    endDate,
    coveredDateFrom: null,
    coveredDateTo: null,
    daysWithData: 0,
    availableDataRange: null,
    syncedBusinessDate: null,
    lastSyncedAt: null,
    totalGuests: 0,
    totalRoomStays: 0,
    genders: {
      femaleCount: 0,
      maleCount: 0,
      unknownCount: 0,
      knownCount: 0,
      femalePct: null,
      malePct: null,
      coveragePct: null,
      correctedFromTitleCount: 0,
    },
    ages: [],
    ageKnownCount: 0,
    ageUnknownCount: 0,
    ageCoveragePct: null,
    cities: [],
    cityKnownCount: 0,
    cityUnknownCount: 0,
    cityCoveragePct: null,
    provinces: [],
    provinceKnownCount: 0,
    provinceUnknownCount: 0,
    provinceCoveragePct: null,
    nationalities: [],
    nationalityKnownCount: 0,
    nationalityUnknownCount: 0,
    domesticPct: null,
    internationalPct: null,
    dailyTrend: [],
    problem: null,
  }),
}));
vi.mock("@/lib/marketing/tiktok-ads-data", () => ({
  loadTikTokAdsDashboardData: async () => {
    runtime.tiktokLoaded += 1;
    return {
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
      summary: {
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
        hasPeriodActivity: false,
        totals: {
          spend: 0,
          impressions: 0,
          reach: 0,
          clicks: 0,
          conversions: 0,
          videoViews: 0,
          likes: 0,
          comments: 0,
          shares: 0,
          follows: 0,
          profileVisits: 0,
          ctrPct: null,
          cpc: null,
          cpm: null,
          costPerConversion: null,
        },
        campaignStats: [],
        dailyInPeriod: [],
      },
      latestObservedAt: "2026-11-26T12:48:00Z",
      latestDataDay: "2026-11-12",
    };
  },
}));
vi.mock("@/lib/marketing/ga4", () => ({
  ga4SourceQuality: async () => ({
    sourceMedium: "tiktok / paid",
    sessions: 120,
    avgDurationSec: 45,
    waClicks: 8,
    phoneClicks: 2,
    bookingStarts: 4,
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({}),
}));

import MarketingPage from "@/app/(app)/marketing/page";
import { GET as GET_LAPORAN, POST as POST_LAPORAN } from "@/app/(app)/marketing/laporan/route";
import { GET as GET_SANGHYANG } from "@/app/(app)/marketing/sanghyang/route";
import { createGenerateContentPost } from "@/app/api/market-intelligence/generate-content/route";
import { createAdminScrapingHandlers } from "@/app/api/admin/scraping/route";
import { createExtensionDownloadGet } from "@/app/api/admin/social-extension/download/route";
import { createCompetitorsHandlers } from "@/app/api/competitors/route";
import { createBrowserSyncHandlers } from "@/app/api/marketing-sosmed/browser-sync/route";
import { createMarketingSosmedHandlers } from "@/app/api/marketing-sosmed/route";
import { createGoalsHandlers } from "@/app/api/market-intelligence/goals/route";
import { createMarketIntelligenceHandlers } from "@/app/api/market-intelligence/route";
import { createInsightsGet, createInsightsPost } from "@/app/api/market-intelligence/insights/route";
import { createRefreshHandlers } from "@/app/api/market-intelligence/refresh/route";
import { saveKnowledgeGraphNav } from "@/app/(app)/pengaturan/knowledge-graph-nav-action";
import { InsightPasarView } from "@/components/marketing/insight-pasar-view";
import { MediaSosialView } from "@/components/marketing/media-sosial-view";
import { SnInsightOverview } from "@/components/marketing/sn-insight-overview";
import { SnMarketRail } from "@/components/marketing/sn-market-rail";
import { SnUnderlineTabs } from "@/components/marketing/sn-underline-tabs";
import { TikTokAdsView } from "@/components/marketing/tiktok-ads-view";
import { SkeuoDashboard, type SkeuoDashboardProps } from "@/components/dashboard/skeuo-dashboard";
import {
  createDmlWebSheet,
  deleteDmlWebLine,
  deleteDmlWebSheet,
  saveDmlWebLine,
} from "@/lib/actions/dml-web";
import {
  approveEngMr,
  consumeEngStock,
  createEngBapp,
  createEngJob,
  createEngMr,
  createEngSpk,
  markEngMrArrived,
  receiveEngJob,
  setEngUserAccess,
  startEngWork,
} from "@/lib/actions/engineering";
import {
  deleteHkMovement,
  deleteHkWebItem,
  ensureCurrentWebStockMonths,
  openHkWebMonth,
  pullStoreSheetAndRefreshOpening,
  recordHkDailyMovements,
  saveHkWebItem,
  updateHkMovement,
} from "@/lib/actions/hk-stock";
import { saveDivisionBudgets, saveMenuRules, saveRoomTypes } from "@/lib/actions/settings";
import { syncSheetsNow } from "@/lib/actions/sheets";
import { ignorePromoEvent, pullPromos } from "@/lib/actions/social-promo";
import { saveOutletTargets } from "@/lib/actions/targets";
import { syncTikTokAdsFromApi, uploadTikTokAdsReport } from "@/lib/actions/tiktok-ads";
import { createUser, resetPassword, setUserActive } from "@/lib/actions/users";
import { deleteWeeklyMeeting } from "@/lib/actions/weekly-meeting";
import {
  beginRefresh,
  consumePendingRefreshRevalidation,
  endRefresh,
} from "@/lib/market/refresh-progress";
import {
  READ_ONLY_FORBIDDEN_MESSAGE,
  RESTRICTED_FEATURE_FORBIDDEN_MESSAGE,
  forecastAccess,
  fullMarketingAccess,
  fullMarketingMutationAccess,
  marketingMutationAccess,
  requireFullMarketingApiAccess,
  requireFullMarketingMutationApiAccess,
  requireMarketingMutationApiAccess,
} from "./rbac";

function setUser(username: string | null, role = "staff") {
  runtime.currentUser =
    username === null
      ? null
      : {
          id: `u-${username}`,
          role,
          propertyId: "prop-1",
          propertyName: "Sanghyang Indah Spa Resort",
          username,
        };
}

function resetHooks() {
  runtime.slots = [];
  runtime.cursor = 0;
}

function expandTree(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expandTree);
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<Record<string, unknown>>;
  if (typeof el.type === "function") {
    return expandTree((el.type as (p: Record<string, unknown>) => ReactNode)(el.props));
  }
  const nextProps: Record<string, unknown> = { ...el.props };
  for (const [key, val] of Object.entries(el.props)) {
    if (key === "children" || isValidElement(val) || Array.isArray(val)) {
      nextProps[key] = expandTree(val as ReactNode);
    }
  }
  return { ...el, props: nextProps };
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
  for (const [key, val] of Object.entries(el.props)) {
    if (key === "children" || isValidElement(val) || Array.isArray(val)) {
      findElements(val as ReactNode, predicate, out);
    }
  }
  return out;
}

function textContent(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (isValidElement(node)) return textContent((node as ReactElement<{ children?: ReactNode }>).props.children);
  return "";
}

describe("RBAC server guards & API terbatas (Marketing penuh: farras/demon/fadil; Forecast: khusus farras)", () => {
  beforeEach(() => {
    resetHooks();
    runtime.redirects = [];
    runtime.marketingRefused = null;
    runtime.tiktokLoaded = 0;
    runtime.strategyLoaded = 0;
    setUser("farras");
  });

  it("fullMarketingAccess mengizinkan farras/demon/fadil dan menolak staf biasa (staf_a/staf_b)/devita (403); forecastAccess hanya mengizinkan farras", async () => {
    setUser(null);
    expect((await fullMarketingAccess())?.status).toBe(401);
    expect((await forecastAccess())?.status).toBe(401);

    // staf biasa dan devita ditolak di Marketing terbatas maupun Forecast
    for (const denied of ["staf_a", "staf_b", "devita"]) {
      setUser(denied, "staff");
      const mRes = await fullMarketingAccess();
      expect(mRes?.status, denied).toBe(403);
      expect(await mRes?.text(), denied).toBe(RESTRICTED_FEATURE_FORBIDDEN_MESSAGE);

      const fRes = await forecastAccess();
      expect(fRes?.status, denied).toBe(403);

      const apiRes = await requireFullMarketingApiAccess();
      expect(apiRes?.status, denied).toBe(403);
      expect(await apiRes?.json(), denied).toEqual({
        ok: false,
        error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE,
      });
    }

    // demon, fadil, dan akun all-in awi/trian mendapat akses penuh Marketing, tetapi TETAP ditolak di Forecast Dasbor (403)
    for (const marketingUser of ["demon", "fadil", "awi", "trian"]) {
      setUser(marketingUser, marketingUser === "demon" ? "admin" : "staff");
      expect(await fullMarketingAccess(), marketingUser).toBeNull();
      expect(await requireFullMarketingApiAccess(), marketingUser).toBeNull();
      const fRes = await forecastAccess();
      expect(fRes?.status, `forecast ${marketingUser}`).toBe(403);
      expect(await fRes?.text(), `forecast ${marketingUser}`).toBe(RESTRICTED_FEATURE_FORBIDDEN_MESSAGE);
    }

    // farras mendapat akses penuh Marketing dan Forecast Dasbor
    setUser("farras", "admin");
    expect(await fullMarketingAccess()).toBeNull();
    expect(await forecastAccess()).toBeNull();
    expect(await requireFullMarketingApiAccess()).toBeNull();
  });

  it("POST /api/market-intelligence/generate-content membalas HTTP 403 untuk staf biasa (staf_a/staf_b) dan meloloskan farras/demon/fadil", async () => {
    const handler = createGenerateContentPost({
      generate: async () => ({
        headline: "Promo Uji",
        drafts: [],
      } as never),
    });

    for (const denied of ["staf_a", "staf_b"]) {
      setUser(denied, "staff");
      const res = await handler(
        new Request("http://localhost:3001/api/market-intelligence/generate-content", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ outlet: "resort", promoTitle: "Promo Akhir Pekan" }),
        }),
      );
      expect(res.status, denied).toBe(403);
    }

    for (const allowed of ["farras", "demon", "fadil"]) {
      setUser(allowed, allowed === "fadil" ? "staff" : "admin");
      const res = await handler(
        new Request("http://localhost:3001/api/market-intelligence/generate-content", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        }),
      );
      // Lolos RBAC (400/422 validasi payload, bukan 403/401)
      expect(res.status, allowed).not.toBe(403);
      expect(res.status, allowed).not.toBe(401);
    }
  });

  it("API terbatas (/api/competitors, /api/market-intelligence, /api/market-intelligence/insights, /marketing/laporan, /marketing/sanghyang) menolak staf biasa (staf_a/staf_b) (403) dan meloloskan farras/demon/fadil", async () => {
    const compHandlers = createCompetitorsHandlers();
    const miHandlers = createMarketIntelligenceHandlers();
    const insightsGet = createInsightsGet();

    for (const denied of ["staf_a", "staf_b"]) {
      setUser(denied, "staff");

      expect((await compHandlers.GET(new Request("http://localhost:3001/api/competitors"))).status, `competitors GET ${denied}`).toBe(403);
      expect((await miHandlers.GET(new Request("http://localhost:3001/api/market-intelligence"))).status, `mi GET ${denied}`).toBe(403);
      expect((await insightsGet(new Request("http://localhost:3001/api/market-intelligence/insights"))).status, `insights GET ${denied}`).toBe(403);
      expect(
        (
          await createInsightsPost(
            new Request("http://localhost:3001/api/market-intelligence/insights", { method: "POST" }),
          )
        ).status,
        `insights POST ${denied}`,
      ).toBe(403);
      expect((await GET_LAPORAN(new Request("http://localhost:3001/marketing/laporan"))).status, `laporan GET ${denied}`).toBe(403);
      expect((await POST_LAPORAN(new Request("http://localhost:3001/marketing/laporan", { method: "POST" }))).status, `laporan POST ${denied}`).toBe(403);
      expect((await GET_SANGHYANG(new Request("http://localhost:3001/marketing/sanghyang"))).status, `sanghyang GET ${denied}`).toBe(403);
    }

    for (const allowed of ["farras", "demon", "fadil"]) {
      setUser(allowed, allowed === "fadil" ? "staff" : "admin");
      expect((await GET_LAPORAN(new Request("http://localhost:3001/marketing/laporan"))).status, `laporan GET ${allowed}`).toBe(200);
      expect((await GET_SANGHYANG(new Request("http://localhost:3001/marketing/sanghyang"))).status, `sanghyang GET ${allowed}`).toBe(200);
    }
  });

  it("Server Actions TikTok Ads menolak staf biasa (staf_a/staf_b) dan lolos RBAC untuk farras, demon, serta fadil", async () => {
    for (const denied of ["staf_a", "staf_b"]) {
      setUser(denied, "staff");
      const uploadRes = await uploadTikTokAdsReport(undefined, new FormData());
      expect(uploadRes, denied).toEqual({ error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE });

      const syncRes = await syncTikTokAdsFromApi();
      expect(syncRes, denied).toEqual({ error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE });
    }

    for (const allowed of ["farras", "demon", "fadil"]) {
      setUser(allowed, allowed === "fadil" ? "staff" : "admin");
      const uploadRes = await uploadTikTokAdsReport(undefined, new FormData());
      expect(uploadRes?.error, allowed).not.toBe(RESTRICTED_FEATURE_FORBIDDEN_MESSAGE);
      expect(uploadRes?.error, allowed).toContain("Pilih file laporan TikTok Ads");
    }
  });

  it("requireMarketingMutationApiAccess dan requireFullMarketingMutationApiAccess menolak gm (read-only) & owner/direksi (dashboard-only) dengan 403, meloloskan farras/demon/fadil", async () => {
    setUser(null);
    expect((await marketingMutationAccess())?.status).toBe(401);
    expect((await fullMarketingMutationAccess())?.status).toBe(401);
    expect((await requireMarketingMutationApiAccess())?.status).toBe(401);
    expect((await requireFullMarketingMutationApiAccess())?.status).toBe(401);

    // GM: read-only penuh, akses baca Marketing penuh tetap terbuka, seluruh mutasi ditolak 403 READ_ONLY
    setUser("gm", "admin");
    expect(await fullMarketingAccess(), "read fullMarketing gm").toBeNull();
    expect(await requireFullMarketingApiAccess(), "read api fullMarketing gm").toBeNull();
    expect((await forecastAccess())?.status, "forecast gm").toBe(403);

    const gmMut = await marketingMutationAccess();
    expect(gmMut?.status, "marketingMutationAccess gm").toBe(403);
    expect(await gmMut?.text(), "marketingMutationAccess text gm").toBe(READ_ONLY_FORBIDDEN_MESSAGE);

    const gmFullMut = await fullMarketingMutationAccess();
    expect(gmFullMut?.status, "fullMarketingMutationAccess gm").toBe(403);
    expect(await gmFullMut?.text(), "fullMarketingMutationAccess text gm").toBe(READ_ONLY_FORBIDDEN_MESSAGE);

    const gmApiMut = await requireMarketingMutationApiAccess();
    expect(gmApiMut?.status, "requireMarketingMutationApiAccess gm").toBe(403);
    expect(await gmApiMut?.json(), "requireMarketingMutationApiAccess json gm").toEqual({
      ok: false,
      error: READ_ONLY_FORBIDDEN_MESSAGE,
    });

    const gmFullApiMut = await requireFullMarketingMutationApiAccess();
    expect(gmFullApiMut?.status, "requireFullMarketingMutationApiAccess gm").toBe(403);
    expect(await gmFullApiMut?.json(), "requireFullMarketingMutationApiAccess json gm").toEqual({
      ok: false,
      error: READ_ONLY_FORBIDDEN_MESSAGE,
    });

    // Direksi (direksi) & amy: dashboard-only / strictDataSheetsOnly, akses baca & mutasi Marketing terbatas ditolak 403
    for (const restrictedUser of ["direksi", "amy"]) {
      setUser(restrictedUser, "admin");
      expect((await fullMarketingAccess())?.status, `read fullMarketing ${restrictedUser}`).toBe(403);
      expect((await requireFullMarketingApiAccess())?.status, `read api fullMarketing ${restrictedUser}`).toBe(403);
      expect((await forecastAccess())?.status, `forecast ${restrictedUser}`).toBe(403);
      expect((await marketingMutationAccess())?.status, `marketingMutationAccess ${restrictedUser}`).toBe(403);
      expect((await fullMarketingMutationAccess())?.status, `fullMarketingMutationAccess ${restrictedUser}`).toBe(403);
      expect((await requireMarketingMutationApiAccess())?.status, `apiMut ${restrictedUser}`).toBe(403);
      expect((await requireFullMarketingMutationApiAccess())?.status, `fullApiMut ${restrictedUser}`).toBe(403);
    }

    // staf biasa (staf_a/staf_b) boleh mutasi Marketing standar, tetapi tetap ditolak di mutasi Marketing terbatas
    for (const stdUser of ["staf_a", "staf_b"]) {
      setUser(stdUser, "staff");
      expect(await marketingMutationAccess(), `std mut ${stdUser}`).toBeNull();
      expect(await requireMarketingMutationApiAccess(), `std api mut ${stdUser}`).toBeNull();
      const fullRefused = await requireFullMarketingMutationApiAccess();
      expect(fullRefused?.status, `full api mut ${stdUser}`).toBe(403);
      expect(await fullRefused?.json(), `full api mut json ${stdUser}`).toEqual({
        ok: false,
        error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE,
      });
    }

    // farras/demon/fadil lolos kedua penjaga mutasi
    for (const allowed of ["farras", "demon", "fadil"]) {
      setUser(allowed, allowed === "fadil" ? "staff" : "admin");
      expect(await marketingMutationAccess(), `mut ${allowed}`).toBeNull();
      expect(await fullMarketingMutationAccess(), `full mut ${allowed}`).toBeNull();
      expect(await requireMarketingMutationApiAccess(), `api mut ${allowed}`).toBeNull();
      expect(await requireFullMarketingMutationApiAccess(), `full api mut ${allowed}`).toBeNull();
    }
  });

  it("seluruh 10 API mutasi Marketing menolak gm (READ_ONLY) & direksi (403) dan GET scraping/refresh tidak memicu revalidasi untuk gm", async () => {
    const scrapingHandlers = createAdminScrapingHandlers();
    const extDownload = createExtensionDownloadGet();
    const compHandlers = createCompetitorsHandlers();
    const browserSyncHandlers = createBrowserSyncHandlers();
    const sosmedHandlers = createMarketingSosmedHandlers();
    const genContentPost = createGenerateContentPost({
      generate: async () => ({ headline: "Uji", drafts: [] } as never),
    });
    const goalsHandlers = createGoalsHandlers();
    const refreshHandlers = createRefreshHandlers();
    const miHandlers = createMarketIntelligenceHandlers();

    for (const readOnlyUser of ["gm", "direksi"]) {
      setUser(readOnlyUser, "admin");
      const allowedErrors = new Set([READ_ONLY_FORBIDDEN_MESSAGE, RESTRICTED_FEATURE_FORBIDDEN_MESSAGE]);

      const checks: Array<{ label: string; res: Response }> = [
        {
          label: "POST /api/admin/scraping",
          res: await scrapingHandlers.POST(
            new Request("http://localhost:3001/api/admin/scraping", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ job: "remote" }),
            }),
          ),
        },
        {
          label: "GET /api/admin/social-extension/download",
          res: await extDownload(),
        },
        {
          label: "POST /api/competitors",
          res: await compHandlers.POST(
            new Request("http://localhost:3001/api/competitors", { method: "POST", body: "{}" }),
          ),
        },
        {
          label: "PATCH /api/competitors",
          res: await compHandlers.PATCH(
            new Request("http://localhost:3001/api/competitors?id=11111111-1111-4111-8111-111111111111", {
              method: "PATCH",
              body: "{}",
            }),
          ),
        },
        {
          label: "DELETE /api/competitors",
          res: await compHandlers.DELETE(
            new Request("http://localhost:3001/api/competitors?id=11111111-1111-4111-8111-111111111111", {
              method: "DELETE",
            }),
          ),
        },
        {
          label: "POST /api/marketing-sosmed/browser-sync",
          res: await browserSyncHandlers.POST(
            new NextRequest("http://localhost:3001/api/marketing-sosmed/browser-sync", {
              method: "POST",
              body: "{}",
            }),
          ),
        },
        {
          label: "POST /api/marketing-sosmed",
          res: await sosmedHandlers.POST(),
        },
        {
          label: "POST /api/market-intelligence/generate-content",
          res: await genContentPost(
            new Request("http://localhost:3001/api/market-intelligence/generate-content", {
              method: "POST",
              body: "{}",
            }),
          ),
        },
        {
          label: "PUT /api/market-intelligence/goals",
          res: await goalsHandlers.PUT(
            new Request("http://localhost:3001/api/market-intelligence/goals", {
              method: "PUT",
              body: "{}",
            }),
          ),
        },
        {
          label: "POST /api/market-intelligence/insights",
          res: await createInsightsPost(
            new Request("http://localhost:3001/api/market-intelligence/insights", { method: "POST" }),
          ),
        },
        {
          label: "POST /api/market-intelligence/refresh",
          res: await refreshHandlers.POST(
            new Request("http://localhost:3001/api/market-intelligence/refresh", { method: "POST" }),
          ),
        },
        {
          label: "POST /api/market-intelligence",
          res: await miHandlers.POST(
            new Request("http://localhost:3001/api/market-intelligence", { method: "POST", body: "{}" }),
          ),
        },
      ];

      for (const { label, res } of checks) {
        expect(res.status, `${readOnlyUser} ${label}`).toBe(403);
        const body = (await res.json()) as { ok: boolean; error: string };
        expect(body.ok, `${readOnlyUser} ${label}`).toBe(false);
        if (readOnlyUser === "gm") {
          expect(body.error, `${readOnlyUser} ${label}`).toBe(READ_ONLY_FORBIDDEN_MESSAGE);
        } else {
          expect(allowedErrors.has(body.error), `${readOnlyUser} ${label}: ${body.error}`).toBe(true);
        }
      }

      if (readOnlyUser === "gm") {
        // GET /api/admin/scraping?lite=1 dan GET /api/market-intelligence/refresh?revalidate=1 tetap 200 tetapi tidak mengonsumsi/memicu revalidasi
        beginRefresh("lokal");
        endRefresh(false);
        const liteRes = await scrapingHandlers.GET(new Request("http://localhost:3001/api/admin/scraping?lite=1"));
        expect(liteRes.status, `${readOnlyUser} scraping GET lite`).toBe(200);
        const refRes = await refreshHandlers.GET(
          new Request("http://localhost:3001/api/market-intelligence/refresh?revalidate=1"),
        );
        expect(refRes.status, `${readOnlyUser} refresh GET revalidate=1`).toBe(200);
        const refBody = (await refRes.json()) as { revalidated: boolean };
        expect(refBody.revalidated, `${readOnlyUser} refresh revalidated`).toBe(false);
        expect(
          consumePendingRefreshRevalidation(),
          `${readOnlyUser} pending revalidation tidak boleh dikonsumsi akun read-only`,
        ).toBe(true);
      } else {
        // Direksi (direksi): GET /api/admin/scraping?lite=1 ditolak 403 karena fullMarketingAccess menolak dashboard-only
        const direksiLiteRes = await scrapingHandlers.GET(new Request("http://localhost:3001/api/admin/scraping?lite=1"));
        expect(direksiLiteRes.status, "direksi scraping GET lite").toBe(403);
      }
    }
  });

  it("seluruh 11 berkas Server Actions mutasi menolak gm/direksi meskipun role admin", async () => {
    const jobId = "11111111-1111-4111-8111-111111111111";
    const mrId = "22222222-2222-4222-8222-222222222222";

    for (const readOnlyUser of ["gm", "direksi"]) {
      setUser(readOnlyUser, "admin");

      // 1. dml-web.ts (4 aksi)
      expect(await createDmlWebSheet({ listDate: "2026-12-06" }), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(
        await saveDmlWebLine({ sheetName: "06-12-26", outlet: "MAIN KITCHEN", itemName: "Telur", qtyReq: 1 }),
        readOnlyUser,
      ).toEqual({ ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE });
      expect(await deleteDmlWebLine("line-1", "Alasan uji"), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await deleteDmlWebSheet("06-12-26", "Alasan uji"), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });

      // 2. hk-stock.ts (8 aksi)
      expect(await openHkWebMonth("2026-12-01", "hk"), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await ensureCurrentWebStockMonths("2026-12-01", ["hk"]), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(
        await recordHkDailyMovements({
          store: "hk",
          movementDate: "2026-12-06",
          entries: [{ itemCode: "2200003", qtyIn: 1, qtyOut: 0, location: "" }],
        }),
        readOnlyUser,
      ).toEqual({ ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE });
      expect(
        await saveHkWebItem({
          store: "hk",
          periodMonth: "2026-12-01",
          mode: "create",
          itemCode: "",
          itemName: "Sabun",
          unit: "Pcs",
          stockAwal: 1,
          averagePrice: 1000,
        }),
        readOnlyUser,
      ).toEqual({ ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE });
      expect(
        await updateHkMovement({
          id: "mov-1",
          movementDate: "2026-12-06",
          qtyIn: 1,
          qtyOut: 0,
          location: "",
          changeNote: "Alasan uji",
        }),
        readOnlyUser,
      ).toEqual({ ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE });
      expect(await deleteHkMovement("mov-1", "Alasan uji"), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(
        await deleteHkWebItem({
          store: "hk",
          periodMonth: "2026-12-01",
          itemCode: "2200003",
          changeNote: "Alasan uji",
        }),
        readOnlyUser,
      ).toEqual({ ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE });
      expect(await pullStoreSheetAndRefreshOpening("hk"), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });

      // 3. engineering.ts (10 aksi)
      expect(await createEngJob("wo", { title: "Uji", location: "Lobby" }), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await receiveEngJob(jobId, 1), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await startEngWork(jobId, 1, "sendiri"), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await consumeEngStock(jobId, 1, [{ itemCode: "ENG-01", qty: 1 }]), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await createEngMr(jobId, 1, { lines: [] }), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await approveEngMr(mrId, jobId), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await markEngMrArrived(mrId, jobId), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await createEngSpk(jobId, 1, { workDays: 1, paymentDays: 7 }), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await createEngBapp(new FormData()), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(
        await setEngUserAccess({ username: "devita", canCreateWo: true, canEngineer: true, canView: true }),
        readOnlyUser,
      ).toEqual({ ok: false, error: READ_ONLY_FORBIDDEN_MESSAGE });

      const expectedMarketingError =
        readOnlyUser === "gm" ? READ_ONLY_FORBIDDEN_MESSAGE : "Tidak ada akses ke Marketing.";

      // 4. social-promo.ts (2 aksi)
      expect(await pullPromos(), readOnlyUser).toEqual({ error: expectedMarketingError });
      expect(await ignorePromoEvent("promo-1"), readOnlyUser).toEqual({ error: expectedMarketingError });

      // 5. tiktok-ads.ts (2 aksi)
      expect(await uploadTikTokAdsReport(undefined, new FormData()), readOnlyUser).toEqual({
        error: expectedMarketingError,
      });
      expect(await syncTikTokAdsFromApi(), readOnlyUser).toEqual({ error: expectedMarketingError });

      // 6. weekly-meeting.ts (deleteWeeklyMeeting saja)
      expect(await deleteWeeklyMeeting("meeting-1", 1), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });

      // 7. settings.ts (3 aksi)
      expect(await saveRoomTypes(undefined, new FormData()), readOnlyUser).toEqual({
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await saveDivisionBudgets(undefined, new FormData()), readOnlyUser).toEqual({
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await saveMenuRules(undefined, new FormData()), readOnlyUser).toEqual({
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });

      // 8. targets.ts (1 aksi)
      expect(await saveOutletTargets(undefined, new FormData()), readOnlyUser).toEqual({
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });

      // 9. users.ts (3 aksi)
      expect(await createUser(undefined, new FormData()), readOnlyUser).toEqual({
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await resetPassword(undefined, new FormData()), readOnlyUser).toEqual({
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
      expect(await setUserActive(undefined, new FormData()), readOnlyUser).toEqual({
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });

      // 10. sheets.ts (1 aksi)
      expect(await syncSheetsNow(), readOnlyUser).toEqual({
        ok: false,
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });

      // 11. knowledge-graph-nav-action.ts (1 aksi)
      expect(await saveKnowledgeGraphNav(true), readOnlyUser).toEqual({
        error: READ_ONLY_FORBIDDEN_MESSAGE,
      });
    }
  });
});

describe("MarketingPage & Views RBAC: tab terbatas terbuka untuk farras/demon/fadil, bersih hilang dari DOM untuk staf biasa (staf_a/staf_b)", () => {
  beforeEach(() => {
    resetHooks();
    runtime.redirects = [];
    runtime.marketingRefused = null;
    runtime.tiktokLoaded = 0;
    runtime.strategyLoaded = 0;
  });

  it("mengalihkan langsung seluruh URL tab terbatas ke ringkasan untuk staf biasa (staf_a/staf_b) tanpa memuat data TikTok/Strategy", async () => {
    const blockedQueries = [
      { tab: "kompetitor" },
      { tab: "berita" },
      { tab: "iklan" },
      { tab: "strategy" },
      { bagian: "insight-pasar", lihat: "kompetitor", outlet: "resort" },
      { bagian: "insight-pasar", lihat: "berita", outlet: "dbistro" },
      { bagian: "insight-pasar", lihat: "langkah" },
      { bagian: "iklan", lihat: "google" },
      { bagian: "iklan", lihat: "tiktok", startDate: "2026-11-01", endDate: "2026-11-30" },
      { bagian: "meta" },
      { bagian: "strategy", outlet: "sunset-grill" },
    ];

    for (const username of ["staf_a", "staf_b"]) {
      setUser(username, "staff");
      for (const q of blockedQueries) {
        runtime.redirects = [];
        await expect(MarketingPage({ searchParams: Promise.resolve(q) })).rejects.toThrow(/^NEXT_REDIRECT:/);
        expect(runtime.redirects[0], `${username} ${JSON.stringify(q)}`).toMatch(
          /^\/marketing\?bagian=insight-pasar&lihat=ringkasan/,
        );
      }
    }
    expect(runtime.tiktokLoaded).toBe(0);
    expect(runtime.strategyLoaded).toBe(0);

    // Akun khusus Data Sheets (devita) langsung dialihkan ke /data-sheets bahkan di tab Marketing ringkasan
    setUser("devita", "staff");
    runtime.redirects = [];
    await expect(
      MarketingPage({ searchParams: Promise.resolve({ bagian: "insight-pasar", lihat: "ringkasan" }) }),
    ).rejects.toThrow("NEXT_REDIRECT:/data-sheets");
    expect(runtime.redirects).toEqual(["/data-sheets"]);

    // Akun khusus Dashboard (Direksi: direksi) langsung dialihkan ke / bahkan di tab Marketing ringkasan
    for (const direksiUser of ["direksi"]) {
      setUser(direksiUser, "admin");
      runtime.redirects = [];
      await expect(
        MarketingPage({ searchParams: Promise.resolve({ bagian: "insight-pasar", lihat: "ringkasan" }) }),
        direksiUser,
      ).rejects.toThrow("NEXT_REDIRECT:/");
      expect(runtime.redirects, direksiUser).toEqual(["/"]);
    }
  });

  it("farras, demon, dan fadil dapat membuka Iklan: TikTok Ads dan Strategy dengan seluruh 9 tab terpadu identik", async () => {
    const expectedTabs = [
      "Ringkasan",
      "Kata Tamu",
      "Kompetitor",
      "Harga",
      "Promo & Event",
      "Berita",
      "Media Sosial",
      "Iklan",
      "Strategy",
    ];

    for (const username of ["farras", "demon", "fadil"]) {
      runtime.tiktokLoaded = 0;
      runtime.strategyLoaded = 0;
      setUser(username, username === "fadil" ? "staff" : "admin");

      const tiktokTree = await MarketingPage({
        searchParams: Promise.resolve({ bagian: "iklan", lihat: "tiktok", startDate: "2026-11-01", endDate: "2026-11-30" }),
      });
      expect(runtime.tiktokLoaded, `tiktok ${username}`).toBe(1);
      const tabsEl = findElements(tiktokTree, (el) => el.type === SnUnderlineTabs)[0];
      expect(tabsEl, `tabs ${username}`).toBeDefined();
      const labels = (tabsEl.props.items as Array<{ label: string }>).map((item) => item.label);
      expect(labels, `labels ${username}`).toEqual(expectedTabs);
      const tiktokEl = findElements(tiktokTree, (el) => el.type === TikTokAdsView)[0];
      expect(tiktokEl, `TikTokAdsView ${username}`).toBeDefined();

      const strategyTree = await MarketingPage({
        searchParams: Promise.resolve({ bagian: "strategy", outlet: "resort", startDate: "2026-11-01", endDate: "2026-11-30" }),
      });
      expect(runtime.strategyLoaded, `strategy ${username}`).toBe(1);
      const strategyTabs = findElements(strategyTree, (el) => el.type === SnUnderlineTabs)[0];
      expect((strategyTabs.props.items as Array<{ label: string }>).map((item) => item.label), `strategy labels ${username}`).toEqual(expectedTabs);
    }
  });

  it("staf biasa di InsightPasarView dan MediaSosialView hanya merender 5 tab di DOM tanpa tombol disabled dan fallback jika dipaksa sub-tab terbatas", async () => {
    setUser("staf_a");
    const insightPageTree = await MarketingPage({
      searchParams: Promise.resolve({ bagian: "insight-pasar", lihat: "ringkasan" }),
    });
    const insightEl = findElements(insightPageTree, (el) => el.type === InsightPasarView)[0];
    expect(insightEl).toBeDefined();
    expect(insightEl.props.allowRestrictedTabs).toBe(false);

    const mediaPageTree = await MarketingPage({
      searchParams: Promise.resolve({ bagian: "media-sosial" }),
    });
    const mediaEl = findElements(mediaPageTree, (el) => el.type === MediaSosialView)[0];
    expect(mediaEl).toBeDefined();
    expect(mediaEl.props.allowRestrictedTabs).toBe(false);

    // Render langsung InsightPasarView dengan allowRestrictedTabs=false (bahkan bila dipaksa activeSubTab="kompetitor")
    resetHooks();
    const insightTree = expandTree(
      InsightPasarView({
        startDate: "2026-11-01",
        endDate: "2026-11-30",
        isCustomRange: true,
        activeSubTab: "kompetitor",
        initialOutlet: "resort",
        allowRestrictedTabs: false,
      }),
    );
    const navEl = findElements(
      insightTree,
      (el) => el.type === "nav" && el.props["aria-label"] === "Navigasi Marketing",
    )[0];
    expect(navEl).toBeDefined();
    const navText = textContent(navEl);
    expect(navText).toContain("Ringkasan");
    expect(navText).toContain("Kata Tamu");
    expect(navText).toContain("Harga");
    expect(navText).toContain("Promo & Event");
    expect(navText).toContain("Media Sosial");
    expect(navText).not.toContain("Kompetitor");
    expect(navText).not.toContain("Berita");
    expect(navText).not.toContain("Iklan");
    expect(navText).not.toContain("Strategy");
    // Pastikan tidak ada tombol disabled atau href terbatas yang tersisa di bilah tab
    const navDisabled = findElements(navEl, (el) => Boolean(el.props.disabled || el.props["aria-disabled"]));
    expect(navDisabled).toHaveLength(0);
    const navHrefs = findElements(navEl, (el) => typeof el.props.href === "string").map((el) => String(el.props.href));
    expect(navHrefs).toHaveLength(5);
    expect(navHrefs.some((h) => /kompetitor|berita|iklan|strategy/i.test(h))).toBe(false);

    // Render langsung MediaSosialView dengan allowRestrictedTabs=false
    resetHooks();
    const mediaTree = expandTree(
      MediaSosialView({
        startDate: "2026-11-01",
        endDate: "2026-11-30",
        isCustomRange: true,
        activeOutlet: "resort",
        allowRestrictedTabs: false,
      }),
    );
    const mediaNavEl = findElements(
      mediaTree,
      (el) => el.type === "nav" && el.props["aria-label"] === "Navigasi Marketing",
    )[0];
    expect(mediaNavEl).toBeDefined();
    const mediaNavText = textContent(mediaNavEl);
    expect(mediaNavText).not.toContain("Kompetitor");
    expect(mediaNavText).not.toContain("Berita");
    expect(mediaNavText).not.toContain("Iklan");
    expect(mediaNavText).not.toContain("Strategy");
  });

  it("SnInsightOverview (allowBeritaTab=false) dan SnMarketRail tidak memuat kartu/tombol/tautan ke 4 tab tertutup", () => {
    resetHooks();
    const overviewRestricted = expandTree(
      SnInsightOverview({
        summary: {
          outlets: [],
          news: [
            {
              title: "Acara Pantai Anyer",
              source: "Banten News",
              url: "https://example.com/berita",
              date: "2026-11-28T00:00:00Z",
              category: "Acara",
              outlets: ["resort"],
            },
          ],
          ownPromos: [],
          competitorSocialRadar: [],
        } as never,
        selectedOutlet: "resort",
        selectedOutletLabel: "Resort & Kamar",
        startDate: "2026-11-01",
        endDate: "2026-11-30",
        onSelectTab: vi.fn(),
        tabHref: (t) => `/marketing?bagian=insight-pasar&lihat=${t}`,
        allowBeritaTab: false,
        socialCompareInitialData: {
          outlet: "resort",
          period: { startDate: "2026-11-01", endDate: "2026-11-30" },
          own: null,
          competitors: [],
          updatedAt: "2026-11-30T00:00:00Z",
        } as never,
      }),
    );
    const overviewText = textContent(overviewRestricted);
    expect(overviewText).not.toContain("Berita Terbaru");
    expect(overviewText).not.toContain("Acara Pantai Anyer");
    const overviewHrefs = findElements(overviewRestricted, (el) => typeof el.props.href === "string").map((el) =>
      String(el.props.href),
    );
    expect(overviewHrefs.some((h) => /lihat=(?:kompetitor|berita|langkah)|bagian=(?:iklan|strategy)/i.test(h))).toBe(false);

    resetHooks();
    const railTree = expandTree(
      SnMarketRail({
        selectedOutlet: "resort",
        selectedOutletLabel: "Resort & Kamar",
        rating: 4.5,
        reviewCount: 100,
        competitorCount: 6,
        ownPromoCount: 2,
        rivalPromoCount: 4,
        newsCount: 3,
        sentiment: { positive: 80, neutral: 10, negative: 10, total: 100 },
        executiveSummary: "Ringkasan singkat.",
        lastSyncText: "1 Des 2026 WIB",
        onReloadData: vi.fn(),
        onDownloadPdf: vi.fn(),
        onOpenMethodology: vi.fn(),
      }),
    );
    const railLinks = findElements(railTree, (el) => typeof el.props.href === "string").map((el) =>
      String(el.props.href),
    );
    expect(railLinks.some((h) => /kompetitor|berita|iklan|strategy/i.test(h))).toBe(false);
  });
});

describe("SkeuoDashboard RBAC: menghilangkan Forecast sepenuhnya dari DOM untuk non-farras", () => {
  beforeEach(resetHooks);

  it("menghapus tombol Prediksi, kurva ungu #4F46E5, dan keterangan prediksi saat allowForecast=false atau revenueForecast=null", () => {
    const baseProps: SkeuoDashboardProps = {
      data: {
        meeting: {
          id: "m1",
          meeting_date: "2026-11-29",
          period_start: "2026-11-01",
          period_end: "2026-11-29",
          title: "Meeting Mingguan Nov 2026",
          notes: null,
          revenue_filename: "revenue.xlsx",
          purchase_filename: "purchase.xlsx",
          inventory_filename: "(Belum diunggah)",
          total_revenue: 100_000_000,
          total_purchase: 25_000_000,
          total_inventory: 0,
          purchase_to_revenue_pct: 25,
          inventory_to_revenue_ratio: 0,
          has_outlet_inventory: false,
          version: 1,
          created_at: "2026-11-29T10:00:00.000Z",
        },
        outlets: [
          {
            outlet_name: "Front Office",
            revenue_amount: 100_000_000,
            revenue_qty: 10,
            revenue_share_pct: 100,
            inventory_amount: null,
            prev_revenue_amount: null,
            revenue_available: true,
          },
        ],
        suppliers: [],
        purchaseGroups: [],
        purchaseItems: [],
        inventoryItems: [],
        outletItems: [],
        previous: null,
      },
      hkLedger: null,
      hkLocations: [],
      hkUnpricedEntries: 0,
      hkSyncedAt: null,
      dmlPurchases: [],
      dmlTotalAmount: 0,
      dmlSheetsUsed: [],
      revenueMerged: [],
      monthToDate: null,
      inventory: { departments: [], stockTotal: null, usageTotal: null, notConnected: [] },
      revenueCharts: {
        months: [],
        days: [
          { date: "2026-11-28", outlets: { "Front Office": 45_000_000 } },
          { date: "2026-11-29", outlets: { "Front Office": 55_000_000 } },
        ],
        categories: [],
        lastDay: "2026-11-29",
      },
      revenueForecast: {
        version: 2,
        propertyId: "prop-1",
        dataUntil: "2026-11-29",
        horizonDays: 30,
        forecastFrom: "2026-11-30",
        forecastTo: "2026-12-29",
        trainedAt: "2026-11-29T18:05:00.000Z",
        winnerModelId: "huber_robust",
        winnerModel: "Regresi Robust Multi-Faktor",
        overallWapePct: 14.2,
        overallMae: 4_200_000,
        leaderboard: [],
        totalByDay: {
          "2026-11-29": { predicted: 50_000_000, low: 45_000_000, high: 55_000_000, isFuture: false, drivers: [] },
          "2026-11-30": { predicted: 40_000_000, low: 35_000_000, high: 45_000_000, isFuture: true, drivers: ["promo aktif"] },
        },
        outletsByDay: {
          "Front Office": {
            "2026-11-29": { predicted: 50_000_000, low: 45_000_000, high: 55_000_000, isFuture: false, drivers: [] },
            "2026-11-30": { predicted: 40_000_000, low: 35_000_000, high: 45_000_000, isFuture: true, drivers: ["promo aktif"] },
          },
        },
        outletMeta: {},
      },
      allowForecast: false,
      subtitle: "Periode 1–29 Nov 2026",
      headerActions: null,
      banner: null,
      filter: null,
      notices: null,
    };

    const restrictedTree = expandTree(SkeuoDashboard(baseProps));
    const restrictedText = textContent(restrictedTree);
    expect(restrictedText).not.toContain("Prediksi");
    expect(restrictedText).not.toContain("garis ungu = prediksi");
    expect(restrictedText).not.toContain("prediksi (maks");
    expect(findElements(restrictedTree, (el) => el.type === "path" && el.props.stroke === "#4F46E5")).toHaveLength(0);

    // Sebaliknya untuk farras (allowForecast=true): tombol Prediksi & kurva muncul utuh
    resetHooks();
    const farrasTree = expandTree(SkeuoDashboard({ ...baseProps, allowForecast: true }));
    const farrasText = textContent(farrasTree);
    expect(farrasText).toContain("Prediksi");
    expect(farrasText).toContain("garis ungu = prediksi (maks 30 hr)");
    expect(findElements(farrasTree, (el) => el.type === "path" && el.props.stroke === "#4F46E5").length).toBeGreaterThan(0);
  });
});
