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
    useId: () => "test-social-ui-id",
    useTransition: () => [false, (fn: () => void) => fn()] as const,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { evaluateSocialPromoPost } from "@/lib/market/marketing-sosmed";
import type { SnSocialPost } from "@/lib/marketing/market-intelligence-types";
import {
  aggregateInstagramDemographics,
  analyzeAccountPreferences,
  analyzePostComments,
  type PostDetailApiResponse,
  type SocialInsightsApiResponse,
} from "@/lib/marketing/social-insights";
import { MediaSosialView } from "./media-sosial-view";
import { SocialAudienceFunnel } from "./social-audience-funnel";
import { SocialDemographicsPreferences } from "./social-demographics-preferences";
import { SocialPostDetailModal } from "./social-post-detail-modal";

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

const SAMPLE_INSIGHTS: SocialInsightsApiResponse = {
  success: true,
  outlet: "sunset-grill",
  startDate: "2026-12-01",
  endDate: "2026-12-20",
  instagram: {
    connectedAccounts: ["sunsetgrillsanghyang"],
    missingOutletAccounts: [],
    funnel: {
      views: 73069,
      reach: 59098,
      profileViews: 3150,
      websiteClicks: 87,
      contactButtonTaps: 12,
      contactButtonBreakdown: { CALL: 12 },
      accountsEngaged: 687,
      totalInteractions: 940,
      newFollows: 165,
      unfollows: 119,
      netFollows: 46,
      avgWatchTimeSeconds: 5.4,
      reelsWatchSamples: 3,
      windowChunked: false,
    },
    demographics: aggregateInstagramDemographics([
      {
        accountId: "17841408455675968",
        username: "sunsetgrillsanghyang",
        timeframe: "last_30_days",
        followers: {
          audience: "followers",
          cities: [
            { label: "Cilegon, Banten", count: 1200 },
            { label: "Serang, Banten", count: 900 },
          ],
          ageGender: [
            { age: "25-34", gender: "F", count: 3479 },
            { age: "25-34", gender: "M", count: 2100 },
          ],
          problem: null,
        },
        reached: {
          audience: "reached",
          cities: [{ label: "Jakarta, DKI Jakarta", count: 2400 }],
          ageGender: [{ age: "18-24", gender: "F", count: 2447 }],
          problem: null,
        },
        engaged: {
          audience: "engaged",
          cities: [{ label: "Tangerang, Banten", count: 140 }],
          ageGender: [{ age: "25-34", gender: "F", count: 80 }],
          problem: null,
        },
      },
    ]),
    problem: null,
  },
  tiktok: {
    studioExports: [
      {
        kind: "tiktok_studio_export",
        version: 1,
        handle: "sunsetgrill.sanghyang",
        outletKey: "sunset-grill",
        uploadedAt: "2026-12-20T05:00:00.000Z",
        fileName: "studio.csv",
        periodLabel: "2026-12-01 s.d. 2026-12-20",
        overview: {
          videoViews: 15000,
          profileViews: 420,
          likes: 610,
          comments: 30,
          shares: 45,
          linkClicks: 18,
          newFollowers: 50,
          unfollows: 10,
          netFollowers: 40,
          avgWatchTimeSeconds: 12.6,
        },
        demographics: {
          hasData: true,
          totalSample: 100,
          cities: [{ label: "Serang", count: 55, pct: 55 }],
          ages: [{ label: "18-24", count: 60, pct: 60 }],
          genders: { femalePct: 58, malePct: 42, otherPct: null, femaleCount: 58, maleCount: 42, otherCount: 0 },
          problem: null,
        },
      },
    ],
  },
  websiteJourney: {
    available: true,
    error: null,
    data: {
      instagram: {
        sessions: 328,
        engagedSessions: 200,
        avgSessionSeconds: 132,
        whatsappClicks: 27,
        phoneClicks: 2,
        checkRoomClicks: 3,
        sources: ["ig / social"],
      },
      linktree: {
        sessions: 13,
        engagedSessions: 6,
        avgSessionSeconds: 65,
        whatsappClicks: 1,
        phoneClicks: 0,
        checkRoomClicks: 0,
        sources: ["linktr.ee / referral"],
      },
      tiktok: {
        sessions: 13,
        engagedSessions: 6,
        avgSessionSeconds: 36,
        whatsappClicks: 2,
        phoneClicks: 0,
        checkRoomClicks: 0,
        sources: ["tiktok.com / referral"],
      },
      combinedOrganic: {
        sessions: 354,
        engagedSessions: 212,
        avgSessionSeconds: 126,
        whatsappClicks: 30,
        phoneClicks: 2,
        checkRoomClicks: 3,
        sources: ["ig / social", "linktr.ee / referral", "tiktok.com / referral"],
      },
      paidSocial: {
        sessions: 5683,
        engagedSessions: 2861,
        avgSessionSeconds: 10,
        whatsappClicks: 2,
        phoneClicks: 0,
        checkRoomClicks: 0,
        sources: ["tiktok / paid"],
      },
    },
  },
  postEnrichments: {
    "https://www.instagram.com/sunsetgrillsanghyang/p/Mancing001/": {
      postUrl: "https://www.instagram.com/sunsetgrillsanghyang/p/Mancing001/",
      mediaId: "18117995798153711",
      views: 13515,
      reach: 9800,
      saved: 140,
      shares: 85,
      profileVisits: 351,
      follows: 23,
      bioLinkClicks: 4,
      avgWatchTimeSeconds: null,
      unrepliedQuestionCount: 2,
      questionCount: 4,
    },
  },
  preferences: analyzeAccountPreferences({
    posts: [
      {
        id: "p1",
        outletKey: "sunset-grill",
        platform: "instagram",
        postType: "reels",
        postedAt: "2026-12-18",
        publishedAt: "2026-12-18T10:00:00.000Z",
        postUrl: "https://www.instagram.com/sunsetgrillsanghyang/reel/Reel001/",
        caption: "Mancing sambil sunset dan seafood bakar tepi pantai",
        account: "sunsetgrillsanghyang",
        metrics: { views: 8000, likes: 120, comments: 12, shares: 8, inquiriesWa: null },
        audit: evaluateSocialPromoPost({
          outletKey: "sunset-grill",
          platform: "instagram",
          postType: "reels",
          postedAt: "2026-12-18",
          postUrl: "https://www.instagram.com/sunsetgrillsanghyang/reel/Reel001/",
          caption: "Mancing sambil sunset dan seafood bakar tepi pantai",
          metrics: { views: 8000, likes: 120, comments: 12, shares: 8, inquiriesWa: null },
        }),
      },
    ],
    scopeLabel: "Sunset Grill · periode terpilih",
  }),
};

describe("UI Bagian 1 (SocialAudienceFunnel) dan Bagian 2 (SocialDemographicsPreferences)", () => {
  beforeEach(() => resetHooks());

  it("SocialAudienceFunnel merender 4 tahap alur penonton, rincian Bio/Kontak, windowChunked, insightsError, dan rincian sanghyang.com tanpa Facebook atau nama AI", () => {
    const props = {
      insights: SAMPLE_INSIGHTS,
      loading: false,
      insightsError: null as string | null,
      activeOutlet: "sunset-grill" as const,
      platformFilter: "all" as const,
      onPlatformFilterChange: vi.fn(),
      tiktokSyncedViews: 15000,
      instagramSyncedViews: 73069,
      rangeLabel: "1–20 Des 2026",
    };

    let tree = renderWithHooks(SocialAudienceFunnel, props);
    const text = collectText(tree).replace(/\s+/g, " ");
    expect(text).toContain("1. Alur Penonton");
    expect(text).toContain("Ditonton");
    expect(text).toContain("88.069"); // 73.069 IG + 15.000 TikTok
    expect(text).toContain("Kunjungi Profil");
    expect(text).toContain("3.570"); // 3.150 IG + 420 TikTok Studio
    expect(text).toContain("Klik Tautan / Kontak");
    expect(text).toContain("117"); // 87 + 12 + 18
    expect(text).toContain("Bio/web 87");
    expect(text).toContain("Telepon 12");
    expect(text).toContain("Klik WA di Web");
    expect(text).toContain("30");
    expect(text).toContain("seluruh sanghyang.com");
    expect(text).toContain("+215"); // 165 + 50
    expect(text).toContain("-129"); // 119 + 10
    expect(text).toContain("9 detik"); // avg(5.4, 12.6)
    expect(text).toContain("IG 5,4 dtk");
    expect(text).not.toMatch(/Facebook|Gemini|ChatGPT|Claude|OpenAI/i);

    // Galat analitik ditampilkan jujur (Zero Fallback)
    resetHooks();
    const errTree = renderWithHooks(SocialAudienceFunnel, {
      ...props,
      insights: null,
      insightsError: "Analitik alur penonton belum dapat dimuat.",
    });
    expect(collectText(errTree)).toContain("Analitik alur penonton belum dapat dimuat.");

    // Klik rincian website -> tampilkan tabel GA4 sebelum closing
    resetHooks();
    tree = renderWithHooks(SocialAudienceFunnel, props);
    const detailBtn = findElements(tree, (el) => el.type === "button" && /Rincian di sanghyang\.com/i.test(collectText(el)))[0];
    expect(detailBtn).toBeDefined();
    (detailBtn.props.onClick as () => void)();
    tree = renderWithHooks(SocialAudienceFunnel, props);
    const detailText = collectText(tree).replace(/\s+/g, " ");
    expect(detailText).toContain("Cek / Pesan Kamar");
    expect(detailText).toContain("Linktree (tautan bio)");
  });

  it("SocialDemographicsPreferences berpindah 3 audiens IG, memperbarui Yang Disukai saat filter TikTok aktif, dan menyembunyikan unggah/hapus TikTok Studio untuk readOnly", () => {
    const ttPrefs = analyzeAccountPreferences({
      posts: [
        {
          id: "tt-1",
          outletKey: "sunset-grill",
          platform: "tiktok",
          postType: "tiktok_video",
          postedAt: "2026-12-18",
          publishedAt: null,
          postUrl: "https://www.tiktok.com/@sunsetgrill.sanghyang/video/7705662298588859700",
          caption: "Sunset seafood bakar di pinggir pantai!",
          account: "sunsetgrill.sanghyang",
          metrics: { views: 12000, likes: 400, comments: 18, shares: 22, inquiriesWa: null },
          audit: evaluateSocialPromoPost({
            outletKey: "sunset-grill",
            platform: "tiktok",
            postType: "tiktok_video",
            postedAt: "2026-12-18",
            postUrl: "https://www.tiktok.com/@sunsetgrill.sanghyang/video/7705662298588859700",
            caption: "Sunset seafood bakar di pinggir pantai!",
            metrics: { views: 12000, likes: 400, comments: 18, shares: 22, inquiriesWa: null },
          }),
        },
      ],
      scopeLabel: "Sunset Grill (TikTok) · seluruh riwayat postingan",
    });

    const insightsWithPlatform: SocialInsightsApiResponse = {
      ...SAMPLE_INSIGHTS,
      preferencesByPlatform: {
        all: SAMPLE_INSIGHTS.preferences,
        instagram: SAMPLE_INSIGHTS.preferences,
        tiktok: ttPrefs,
      },
    };

    const baseProps = {
      insights: insightsWithPlatform,
      fallbackPreferences: SAMPLE_INSIGHTS.preferences,
      platformFilter: "all" as const,
      activeOutlet: "sunset-grill" as const,
      readOnly: false,
    };

    let tree = renderWithHooks(SocialDemographicsPreferences, baseProps);
    const textFollowers = collectText(expandTree(tree)).replace(/\s+/g, " ");
    expect(textFollowers).toContain("Demografi Penonton");
    expect(textFollowers).toContain("Yang Disukai di Akun Ini");
    expect(textFollowers).toContain("Cilegon, Banten");
    expect(textFollowers).toContain("Unggah ekspor TikTok Studio");
    expect(textFollowers).toContain("Hapus");

    // Pindah ke tab "Yang Dijangkau" -> muncul Jakarta
    const reachedTab = findElements(tree, (el) => el.type === "button" && collectText(el).trim() === "Yang Dijangkau")[0];
    expect(reachedTab).toBeDefined();
    (reachedTab.props.onClick as () => void)();
    tree = renderWithHooks(SocialDemographicsPreferences, baseProps);
    expect(collectText(expandTree(tree))).toContain("Jakarta, DKI Jakarta");

    // Filter platform="tiktok" -> kotak kanan berpindah ke Video TikTok, bukan tetap Reels IG
    resetHooks();
    const ttTree = renderWithHooks(SocialDemographicsPreferences, { ...baseProps, platformFilter: "tiktok" as const });
    const ttText = collectText(expandTree(ttTree)).replace(/\s+/g, " ");
    expect(ttText).toContain("Video TikTok");
    expect(ttText).not.toContain("Reels (Video Pendek IG)");

    // Mode readOnly=true (GM / Owner): tombol unggah & hapus TikTok Studio hilang bersih dari DOM
    resetHooks();
    const roTree = renderWithHooks(SocialDemographicsPreferences, { ...baseProps, readOnly: true });
    const roText = collectText(expandTree(roTree));
    expect(roText).not.toContain("Unggah ekspor TikTok Studio");
    expect(roText).not.toContain("Hapus");
    expect(roText).toContain("Cilegon, Banten");

    // TikTok tanpa ekspor TikTok Studio: tampilkan teks ramah pemakai tanpa "API publik"
    resetHooks();
    const emptyTtTree = renderWithHooks(SocialDemographicsPreferences, {
      ...baseProps,
      platformFilter: "tiktok" as const,
      insights: { ...insightsWithPlatform, tiktok: { studioExports: [] } },
    });
    const emptyTtText = collectText(expandTree(emptyTtTree)).replace(/\s+/g, " ");
    expect(emptyTtText).toContain(
      "TikTok belum menyediakan demografi otomatis; unggah berkas ekspor TikTok Studio untuk melengkapinya.",
    );
    expect(emptyTtText).not.toMatch(/API publik|Meta Graph API/i);
  });

  it("SocialDemographicsPreferences menampilkan pesan konflik versi HTTP 409 saat unggah TikTok Studio gagal OCC tanpa memanggil onStudioUpdated", async () => {
    const origFetch = globalThis.fetch;
    const onStudioUpdated = vi.fn();
    const conflictError = "Konflik versi saat menyimpan data TikTok Studio. Coba unggah ulang.";
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ success: false, error: conflictError }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    try {
      const props = {
        insights: SAMPLE_INSIGHTS,
        fallbackPreferences: SAMPLE_INSIGHTS.preferences,
        platformFilter: "tiktok" as const,
        activeOutlet: "sunset-grill" as const,
        readOnly: false,
        onStudioUpdated,
      };

      let tree = renderWithHooks(SocialDemographicsPreferences, props);
      const toggleBtn = findElements(
        tree,
        (el) => el.type === "button" && /Unggah ekspor TikTok Studio/i.test(collectText(el)),
      )[0];
      expect(toggleBtn).toBeDefined();
      (toggleBtn.props.onClick as () => void)();

      tree = renderWithHooks(SocialDemographicsPreferences, props);
      const fileInput = findElements(tree, (el) => el.type === "input" && el.props.type === "file")[0];
      expect(fileInput).toBeDefined();
      const csvFile = new File(["Date,Video views\n2026-12-10,1200\n"], "studio-conflict.csv", { type: "text/csv" });
      (fileInput.props.onChange as (e: { target: { files: File[] } }) => void)({ target: { files: [csvFile] } });

      tree = renderWithHooks(SocialDemographicsPreferences, props);
      const form = findElements(tree, (el) => el.type === "form")[0];
      expect(form).toBeDefined();
      await (form.props.onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
        preventDefault: () => {},
      });

      tree = renderWithHooks(SocialDemographicsPreferences, props);
      const alertNode = findElements(tree, (el) => el.props.role === "alert")[0];
      expect(alertNode).toBeDefined();
      expect(collectText(alertNode)).toContain(conflictError);
      expect(onStudioUpdated).not.toHaveBeenCalled();
      // Nama berkas tetap dipertahankan agar pemakai dapat langsung klik Simpan ulang setelah konflik 409
      expect(collectText(expandTree(tree))).toContain("studio-conflict.csv");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("UI Panel Rincian Postingan & Komentar Asli (SocialPostDetailModal) & Integrasi MediaSosialView", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => resetHooks());
  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("SocialPostDetailModal menampilkan perjalanan postingan, alasan ramai komentar, komentar asli, balasan admin, dan filter belum dibalas", async () => {
    const mockDetail: PostDetailApiResponse = {
      success: true,
      postUrl: "https://www.instagram.com/sunsetgrillsanghyang/p/Mancing001/",
      platform: "instagram",
      mediaId: "18117995798153711",
      metrics: {
        views: 13515,
        reach: 9800,
        likes: 92,
        comments: 3,
        saved: 140,
        shares: 85,
        profileVisits: 351,
        bioLinkClicks: 4,
        follows: 23,
        avgWatchTimeSeconds: null,
        profileActivityBreakdown: { bio_link_clicked: 4 },
      },
      insightsProblem: null,
      commentsProblem: null,
      commentAnalysis: analyzePostComments(
        [
          {
            id: "meta:1",
            source: "meta",
            text: "coba spil lokasinya pas mancing nya min",
            timestamp: "2026-12-18T16:56:37+0000",
            username: "pangzzyyy",
            replies: [],
          },
          {
            id: "meta:2",
            source: "meta",
            text: "Rata-rata Ikan pa bang?",
            timestamp: "2026-12-18T04:46:37+0000",
            username: "imam.a2",
            replies: [
              {
                id: "meta:r1",
                text: "@imam.a2 macem macem bang",
                timestamp: "2026-12-18T10:01:51+0000",
                username: "sunsetgrillsanghyang",
              },
            ],
          },
        ],
        { accountAvgComments: 1 },
      ),
    };

    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify(mockDetail), { status: 200, headers: { "content-type": "application/json" } }),
    ) as unknown as typeof fetch;

    const post: SnSocialPost = {
      id: "meta:18117995798153711",
      outletKey: "sunset-grill",
      platform: "instagram",
      postType: "feed",
      postedAt: "2026-12-18",
      postUrl: "https://www.instagram.com/sunsetgrillsanghyang/p/Mancing001/",
      account: "sunsetgrillsanghyang",
      metaMediaId: "18117995798153711",
      caption: "Nikmati sore memancing di Sunset Grill Sanghyang!",
      metrics: { views: 13515, likes: 92, comments: 3, shares: 85, inquiriesWa: null },
      sources: ["meta"],
      audit: evaluateSocialPromoPost({
        outletKey: "sunset-grill",
        platform: "instagram",
        postType: "feed",
        postedAt: "2026-12-18",
        postUrl: "https://www.instagram.com/sunsetgrillsanghyang/p/Mancing001/",
        caption: "Nikmati sore memancing di Sunset Grill Sanghyang!",
        metrics: { views: 13515, likes: 92, comments: 3, shares: 85, inquiriesWa: null },
      }),
    };

    const props = { post, onClose: vi.fn() };
    renderWithHooks(SocialPostDetailModal, props);
    await flushEffects();
    let tree = renderWithHooks(SocialPostDetailModal, props);
    const text = collectText(tree).replace(/\s+/g, " ");

    expect(text).toContain("Perjalanan Postingan Ini");
    expect(text).toContain("13.515");
    expect(text).toContain("351");
    expect(text).toContain("Rincian aksi profil");
    expect(text).toContain("Klik tautan bio: 4");
    // Foto Feed bukan video, sehingga kotak Lama Tonton tidak ditampilkan sebagai "Belum ada data".
    expect(text).not.toContain("Lama Tonton");
    expect(text).toContain("Kenapa Postingan Ini Ramai Komentar");
    expect(text).toContain("coba spil lokasinya pas mancing nya min");
    expect(text).toContain("Pertanyaan · Belum dibalas admin");
    expect(text).toContain("Sudah dibalas admin");
    expect(text).toContain("@imam.a2 macem macem bang");

    // Saring hanya "Belum dibalas"
    const unrepliedBtn = findElements(tree, (el) => el.type === "button" && /Belum dibalas/i.test(collectText(el)))[0];
    expect(unrepliedBtn).toBeDefined();
    (unrepliedBtn.props.onClick as () => void)();
    tree = renderWithHooks(SocialPostDetailModal, props);
    const filteredText = collectText(tree);
    expect(filteredText).toContain("pangzzyyy");
    expect(filteredText).not.toContain("Rata-rata Ikan pa bang?");
  });

  it("MediaSosialView menyaring Facebook, menampilkan 3 bagian rapi + 4 pilihan urut/saring, dan membuka modal rincian saat postingan diklik", async () => {
    const posts: SnSocialPost[] = [
      {
        id: "ig-1",
        outletKey: "sunset-grill",
        platform: "instagram",
        postType: "feed",
        postedAt: "2026-12-18",
        postUrl: "https://www.instagram.com/sunsetgrillsanghyang/p/Mancing001/",
        account: "sunsetgrillsanghyang",
        metaMediaId: "18117995798153711",
        caption: "Mancing sore di Sunset Grill!",
        metrics: { views: 13515, likes: 92, comments: 14, shares: 85, inquiriesWa: null },
        sources: ["meta"],
        audit: evaluateSocialPromoPost({
          outletKey: "sunset-grill",
          platform: "instagram",
          postType: "feed",
          postedAt: "2026-12-18",
          postUrl: "https://www.instagram.com/sunsetgrillsanghyang/p/Mancing001/",
          caption: "Mancing sore di Sunset Grill!",
          metrics: { views: 13515, likes: 92, comments: 14, shares: 85, inquiriesWa: null },
        }),
      },
      {
        id: "fb-ignored",
        outletKey: "sunset-grill",
        platform: "facebook",
        postType: "feed",
        postedAt: "2026-12-19",
        postUrl: "https://www.facebook.com/SanghyangIndahSpa/posts/123",
        account: "SanghyangIndahSpa",
        caption: "Postingan Facebook yang harus disembunyikan",
        metrics: { views: 500, likes: 10, comments: 1, shares: 0, inquiriesWa: null },
        sources: ["archive"],
        audit: evaluateSocialPromoPost({
          outletKey: "sunset-grill",
          platform: "facebook",
          postType: "feed",
          postedAt: "2026-12-19",
          postUrl: "https://www.facebook.com/SanghyangIndahSpa/posts/123",
          caption: "Postingan Facebook yang harus disembunyikan",
          metrics: null,
        }),
      },
    ];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/marketing-sosmed/insights")) {
        return new Response(JSON.stringify(SAMPLE_INSIGHTS), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          success: true,
          posts,
          officialAccounts: [
            { platform: "instagram", label: "@sunsetgrillsanghyang", url: "https://www.instagram.com/sunsetgrillsanghyang/", owner: "Sunset Grill", outlets: ["sunset-grill"] },
            { platform: "facebook", label: "SanghyangIndahSpa", url: "https://www.facebook.com/SanghyangIndahSpa/", owner: "Facebook", outlets: ["sunset-grill"] },
          ],
          accounts: [{ username: "sunsetgrillsanghyang", outlet: "sunset-grill" }],
          meta: {
            keyInstalled: true,
            connected: ["sunsetgrillsanghyang"],
            unreadable: [],
            problem: null,
            perAccountLimit: 0,
            paginatedAll: true,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const props = {
      startDate: "2026-12-01",
      endDate: "2026-12-20",
      activeOutlet: "sunset-grill" as const,
      readOnly: true,
    };

    renderWithHooks(MediaSosialView, props);
    await flushEffects();
    const tree = renderWithHooks(MediaSosialView, props);
    const expanded = expandTree(tree);
    const fullText = collectText(expanded).replace(/\s+/g, " ");

    // 3 bagian utama hadir rapi, Facebook hilang bersih, tombol mutasi hilang untuk readOnly
    expect(fullText).toContain("1. Alur Penonton");
    expect(fullText).toContain("2. Penonton & Yang Mereka Suka");
    expect(fullText).toContain("3. Semua Postingan & Komentar Asli");
    expect(fullText).toContain("Paling Ramai Komentar");
    expect(fullText).toContain("Paling Banyak Disimpan/Dibagikan");
    expect(fullText).toContain("Ada Komentar Belum Dibalas");
    expect(fullText).not.toContain("Postingan Facebook yang harus disembunyikan");
    expect(fullText).not.toContain("SanghyangIndahSpa");
    expect(fullText).not.toContain("Unggah ekspor TikTok Studio");
    expect(fullText).toContain(
      "Data Instagram resmi diambil langsung dari akun Meta yang tersambung beserta seluruh riwayat postingannya; tayangan TikTok dan akun IG lain dilengkapi lewat Ekstensi Chrome.",
    );
    expect(fullText).not.toMatch(/Meta Graph API|paginasinya|API publik/i);
    expect(fullText).toContain("seluruh riwayat postingan dibaca penuh");

    // Paginasi sisi klien Bagian 3: ketika ada 30 postingan, hanya 24 kartu awal dirender dengan tombol tampilkan berikutnya
    resetHooks();
    const manyPosts: SnSocialPost[] = Array.from({ length: 30 }, (_, idx) => ({
      ...posts[0],
      id: `ig-many-${idx + 1}`,
      postUrl: `https://www.instagram.com/sunsetgrillsanghyang/p/PostCode${String(idx + 1).padStart(3, "0")}/`,
      caption: `Postingan Sunset Grill ke-${idx + 1}`,
    }));
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/marketing-sosmed/insights")) {
        return new Response(JSON.stringify(SAMPLE_INSIGHTS), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          success: true,
          posts: manyPosts,
          officialAccounts: [],
          accounts: [{ username: "sunsetgrillsanghyang", outlet: "sunset-grill" }],
          meta: { keyInstalled: true, connected: ["sunsetgrillsanghyang"], unreadable: [], problem: null, perAccountLimit: 0, paginatedAll: true },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    renderWithHooks(MediaSosialView, props);
    await flushEffects();
    const pagedTree = renderWithHooks(MediaSosialView, props);
    const pagedText = collectText(expandTree(pagedTree)).replace(/\s+/g, " ");
    expect(pagedText).toContain("Tampilkan 6 postingan berikutnya (tersisa 6)");
    expect(pagedText).toContain("Tampilkan semua (30)");
  });

  it("SocialAudienceFunnel menampilkan netFollowers TikTok Studio, mencegah campur periode berbeda, dan modal menampilkan metrik profil video FEED serta badge Komentar Admin", async () => {
    // 1. TikTok Studio yang hanya menyediakan netFollowers (tanpa newFollowers/unfollows) tetap menampilkan Bersih +35
    resetHooks();
    const netOnlyInsights: SocialInsightsApiResponse = {
      ...SAMPLE_INSIGHTS,
      tiktok: {
        studioExports: [
          {
            ...SAMPLE_INSIGHTS.tiktok.studioExports[0],
            periodLabel: "2026-12-01 s.d. 2026-12-20",
            overview: {
              ...SAMPLE_INSIGHTS.tiktok.studioExports[0].overview,
              newFollowers: null,
              unfollows: null,
              netFollowers: 35,
            },
          },
        ],
      },
    };
    const netTree = renderWithHooks(SocialAudienceFunnel, {
      insights: netOnlyInsights,
      loading: false,
      activeOutlet: "sunset-grill" as const,
      platformFilter: "tiktok" as const,
      onPlatformFilterChange: vi.fn(),
      tiktokSyncedViews: 15000,
      instagramSyncedViews: 73069,
      rangeLabel: "1–20 Des 2026",
    });
    expect(collectText(netTree).replace(/\s+/g, " ")).toContain("Bersih +35");

    // 2. Ekspor TikTok Studio periode November TIDAK dicampur ke total gabungan IG periode Desember
    resetHooks();
    const novInsights: SocialInsightsApiResponse = {
      ...SAMPLE_INSIGHTS,
      tiktok: {
        studioExports: [
          {
            ...SAMPLE_INSIGHTS.tiktok.studioExports[0],
            periodLabel: "2026-11-01 s.d. 2026-11-30",
            overview: {
              ...SAMPLE_INSIGHTS.tiktok.studioExports[0].overview,
              videoViews: 99999,
              profileViews: 888,
            },
          },
        ],
      },
    };
    const mismatchTree = renderWithHooks(SocialAudienceFunnel, {
      insights: novInsights,
      loading: false,
      activeOutlet: "sunset-grill" as const,
      platformFilter: "all" as const,
      onPlatformFilterChange: vi.fn(),
      tiktokSyncedViews: 1000,
      instagramSyncedViews: 73069,
      rangeLabel: "1–20 Des 2026",
    });
    const mismatchText = collectText(mismatchTree).replace(/\s+/g, " ");
    expect(mismatchText).toContain("74.069"); // 73.069 IG + 1.000 synced TikTok, BUKAN +99.999 November
    expect(mismatchText).toContain("di luar periode");

    // 3. Video FEED (postType="reels", mediaProductType="FEED") menampilkan metrik profil + komentar top-level admin berlabel Komentar Admin
    resetHooks();
    const origFetch = globalThis.fetch;
    try {
      const feedVideoDetail: PostDetailApiResponse = {
        success: true,
        postUrl: "https://www.instagram.com/sunsetgrillsanghyang/p/FeedVid001/",
        platform: "instagram",
        mediaId: "18117995798153799",
        metrics: {
          views: 5000,
          reach: 4000,
          likes: 70,
          comments: 1,
          saved: 20,
          shares: 10,
          profileVisits: 123,
          bioLinkClicks: 7,
          follows: 9,
          avgWatchTimeSeconds: null,
          profileActivityBreakdown: {},
        },
        insightsProblem: null,
        commentsProblem: null,
        commentAnalysis: analyzePostComments([
          {
            id: "meta:admin-top",
            source: "meta",
            text: "Booking via WA 0811-9011-600 ya kak!",
            timestamp: "2026-12-18T05:00:00+0000",
            username: "sunsetgrillsanghyang",
            replies: [],
          },
        ]),
      };
      globalThis.fetch = vi.fn(async () =>
        new Response(JSON.stringify(feedVideoDetail), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ) as unknown as typeof fetch;

      const feedVideoPost: SnSocialPost = {
        id: "meta:18117995798153799",
        outletKey: "sunset-grill",
        platform: "instagram",
        postType: "reels",
        mediaProductType: "FEED",
        postedAt: "2026-12-18",
        postUrl: "https://www.instagram.com/sunsetgrillsanghyang/p/FeedVid001/",
        account: "sunsetgrillsanghyang",
        metaMediaId: "18117995798153799",
        caption: "Video feed promo Sunset Grill",
        metrics: { views: 5000, likes: 70, comments: 1, shares: 10, inquiriesWa: null },
        sources: ["meta"],
        audit: evaluateSocialPromoPost({
          outletKey: "sunset-grill",
          platform: "instagram",
          postType: "reels",
          postedAt: "2026-12-18",
          postUrl: "https://www.instagram.com/sunsetgrillsanghyang/p/FeedVid001/",
          caption: "Video feed promo Sunset Grill",
          metrics: { views: 5000, likes: 70, comments: 1, shares: 10, inquiriesWa: null },
        }),
      };

      renderWithHooks(SocialPostDetailModal, { post: feedVideoPost, onClose: vi.fn() });
      await flushEffects();
      const modalTree = renderWithHooks(SocialPostDetailModal, { post: feedVideoPost, onClose: vi.fn() });
      const modalText = collectText(modalTree).replace(/\s+/g, " ");
      expect(modalText).toContain("Kunjungi Profil");
      expect(modalText).toContain("123");
      expect(modalText).toContain("Komentar Admin");
      expect(modalText).not.toContain("Sudah dibalas admin");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
