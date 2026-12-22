import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildMetaInsightWindows,
  getMetaConfig,
  loadAllInstagramPosts,
  loadInstagramAccountInsights,
  loadInstagramAccounts,
  loadInstagramDemographics,
  loadInstagramMedia,
  loadInstagramMediaComments,
  loadInstagramMediaInsights,
  loadInstagramMediaInsightsBatch,
} from "./meta-instagram";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data });
const fail = (status: number, message = "x") => ({ ok: false, status, json: async () => ({ error: { message, code: status === 401 ? 190 : 1 } }) });
const ENV = { META_ACCESS_TOKEN: "valid_token" };

describe("meta-instagram loader", () => {
  it("extracts config cleanly from env", () => {
    const config = getMetaConfig({ META_ACCESS_TOKEN: '"EAAQtesttoken123"', META_BUSINESS_ID: "1157089496793977", META_APP_ID: "1149800084571159" });
    expect(config.token).toBe("EAAQtesttoken123");
    expect(config.businessId).toBe("1157089496793977");
    expect(config.appId).toBe("1149800084571159");
  });

  it("without a token returns nothing and says the key is not installed", async () => {
    expect(await loadInstagramAccounts({})).toEqual([]);
    expect(await loadInstagramMedia("123", "testoutlet", 10, {})).toEqual([]);
    const all = await loadAllInstagramPosts({});
    expect(all.accounts).toEqual([]);
    expect(all.posts).toEqual([]);
    expect(all.problem).toMatch(/belum dipasang/);
    expect(all.unreadable).toEqual([]);
  });

  it("sends the key in the Authorization header, never in the address (23 Nov security review)", async () => {
    const fakeFetch = vi.fn().mockResolvedValue(ok({ data: [] }));
    globalThis.fetch = fakeFetch as unknown as typeof fetch;
    await loadInstagramAccounts(ENV);
    const [url, init] = fakeFetch.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain("valid_token");
    expect(url).not.toContain("access_token");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer valid_token");
  });

  it("lists the connected accounts", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      ok({
        data: [
          { id: "1", username: "sanghyangresort", name: "Sanghyang Resort" },
          { id: "2", username: "sunsetgrillsanghyang", name: "Sunset Grill" },
        ],
      }),
    ) as unknown as typeof fetch;
    const accounts = await loadInstagramAccounts(ENV);
    expect(accounts.map((a) => a.username)).toEqual(["sanghyangresort", "sunsetgrillsanghyang"]);
  });

  it("attaches the outlet username to media items", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      ok({ data: [{ id: "m1", caption: "Promo weekend seafood", media_type: "IMAGE", permalink: "https://instagr.am/p/1", timestamp: "2026-11-20T10:00:00Z", like_count: 15, comments_count: 2 }] }),
    ) as unknown as typeof fetch;
    const media = await loadInstagramMedia("2", "sunsetgrillsanghyang", 5, ENV);
    expect(media).toHaveLength(1);
    expect(media[0].outlet_username).toBe("sunsetgrillsanghyang");
    expect(media[0].like_count).toBe(15);
  });

  it("explains a refused or expired key instead of showing an empty feed", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(fail(401, "Error validating access token: Session has expired")) as unknown as typeof fetch;
    const all = await loadAllInstagramPosts(ENV);
    expect(all.posts).toEqual([]);
    expect(all.problem).toMatch(/kedaluwarsa|dicabut|ditolak/);
    expect(all.problem).not.toContain("valid_token");
  });

  it("keeps the accounts that work and names the one that cannot be read", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/instagram_accounts")) return ok({ data: [{ id: "1", username: "a" }, { id: "2", username: "b" }] });
      if (url.includes("/1/media")) return ok({ data: [{ id: "m1", media_type: "IMAGE", permalink: "p", timestamp: "2026-11-20T10:00:00Z" }] });
      return fail(400, "no permission");
    }) as unknown as typeof fetch;
    const all = await loadAllInstagramPosts(ENV);
    expect(all.posts.map((p) => p.outlet_username)).toEqual(["a"]);
    expect(all.problem).toContain("@b");
    // Media Sosial menandai akun ini "tersambung tetapi tidak bisa dibaca", bukan "belum tersambung".
    expect(all.unreadable).toEqual(["b"]);
  });
});

describe("the app only reads from Meta (owner, 24 Nov: the key may do more, the app may not)", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !/\.test\./.test(f) ? [p] : []; });
  const users = files(join(process.cwd(), "src")).filter((f) => /graph\.facebook\.com|META_ACCESS_TOKEN/.test(readFileSync(f, "utf8")));

  it("only talks to Meta from audited read-only adapter files", () => {
    expect(users.map((f) => f.split("\\").join("/").split("/src/")[1]).sort()).toEqual([
      "lib/market/adapters/instagram-graph.ts",
      "lib/marketing/meta-instagram.ts",
    ]);
  });

  it("never sends a write request from any Meta client file", () => {
    for (const file of users) {
      const code = readFileSync(file, "utf8");
      expect(code, file).not.toMatch(/method\s*:/);
      expect(code, file).not.toMatch(/ body\s*:/);
      expect(code, file).not.toMatch(/["'`](POST|DELETE|PUT|PATCH)["'`]/);
    }
  });

  it("calls fetch with GET only", async () => {
    const fakeFetch = vi.fn().mockResolvedValue(ok({ data: [{ id: "1", username: "a" }] }));
    globalThis.fetch = fakeFetch as unknown as typeof fetch;
    await loadAllInstagramPosts(ENV);
    expect(fakeFetch.mock.calls.length).toBe(2);
    for (const [, init] of fakeFetch.mock.calls as [string, RequestInit][]) expect(init.method ?? "GET").toBe("GET");
  });
});

describe("meta-instagram pagination, funnel insights, demographics, media insights, and comments", () => {
  it("paginates across multiple pages via after cursor when paginateAll is true, deduplicates IDs, and stops on cursor cycles", async () => {
    const fakeFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/instagram_accounts")) {
        return ok({ data: [{ id: "10", username: "sunsetgrillsanghyang", name: "Sunset Grill", followers_count: 11048, media_count: 625 }] });
      }
      if (url.includes("after=c2")) {
        return ok({
          data: [{ id: "m3", media_type: "IMAGE", permalink: "https://www.instagram.com/p/C3/", timestamp: "2026-10-01T10:00:00Z" }],
          paging: { cursors: { after: "c2" }, next: "https://graph.facebook.com/v21.0/10/media?after=c2" },
        });
      }
      if (url.includes("after=c1")) {
        return ok({
          data: [
            { id: "m2", media_type: "VIDEO", media_product_type: "REELS", permalink: "https://www.instagram.com/reel/C2/", timestamp: "2026-11-01T10:00:00Z" },
            { id: "m1", media_type: "IMAGE", permalink: "https://www.instagram.com/p/C1/", timestamp: "2026-12-01T10:00:00Z" },
          ],
          paging: { cursors: { after: "c2" }, next: "https://graph.facebook.com/v21.0/10/media?after=c2" },
        });
      }
      return ok({
        data: [{ id: "m1", media_type: "IMAGE", permalink: "https://www.instagram.com/p/C1/", timestamp: "2026-12-01T10:00:00Z" }],
        paging: { cursors: { after: "c1" }, next: "https://graph.facebook.com/v21.0/10/media?after=c1" },
      });
    });
    globalThis.fetch = fakeFetch as unknown as typeof fetch;

    const all = await loadAllInstagramPosts(ENV, { paginateAll: true });
    expect(all.posts.map((p) => p.id)).toEqual(["m1", "m2", "m3"]);
    expect(all.accounts[0].followers_count).toBe(11048);
    expect(all.problem).toBeNull();
    expect(all.truncated).toBe(false);
  });

  it("preserves already-fetched pages when a later cursor page fails", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/instagram_accounts")) return ok({ data: [{ id: "10", username: "sanghyangresort", name: "Sanghyang" }] });
      if (url.includes("after=c1")) return fail(500, "temporary error");
      return ok({
        data: [{ id: "m1", media_type: "IMAGE", permalink: "https://www.instagram.com/p/C1/", timestamp: "2026-12-01T10:00:00Z" }],
        paging: { cursors: { after: "c1" }, next: "https://graph.facebook.com/v21.0/10/media?after=c1" },
      });
    }) as unknown as typeof fetch;

    const all = await loadAllInstagramPosts(ENV, { paginateAll: true });
    expect(all.posts.map((p) => p.id)).toEqual(["m1"]);
    expect(all.truncated).toBe(true);
    expect(all.unreadable).toEqual([]);
    expect(all.problem).toContain("@sanghyangresort");
  });

  it("splits date ranges longer than 28 days into non-overlapping Meta-safe windows, rejects future ranges, and anchors long ranges to latest 168 days", () => {
    const now = new Date("2026-12-20T12:00:00Z");
    const single = buildMetaInsightWindows("2026-12-01", "2026-12-20", now);
    expect(single).toHaveLength(1);
    const multi = buildMetaInsightWindows("2026-10-01", "2026-12-20", now);
    expect(multi.length).toBeGreaterThanOrEqual(3);
    for (const w of multi) {
      expect(w.until - w.since).toBeLessThanOrEqual(28 * 86_400);
    }
    expect(buildMetaInsightWindows("2026-12-25", "2026-12-01", now)).toEqual([]);
    // Rentang masa depan harus kosong, tidak pernah mengembalikan angka kemarin (Zero Mock Data).
    expect(buildMetaInsightWindows("2026-12-25", "2026-12-30", now)).toEqual([]);
    // Rentang 1 tahun dipangkas ke 168 hari terakhir (bukan 168 hari terlama).
    const fullYear = buildMetaInsightWindows("2026-01-01", "2026-12-20", now);
    expect(fullYear).toHaveLength(6);
    expect(fullYear[fullYear.length - 1].until).toBe(Math.floor(now.getTime() / 1000));
  });

  it("loads account funnel insights mapping FOLLOWER->newFollows and NON_FOLLOWER->unfollows accurately", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("follows_and_unfollows")) {
        return ok({
          data: [
            {
              name: "follows_and_unfollows",
              total_value: {
                breakdowns: [
                  {
                    dimension_keys: ["follow_type"],
                    results: [
                      { dimension_values: ["FOLLOWER"], value: 165 },
                      { dimension_values: ["NON_FOLLOWER"], value: 119 },
                    ],
                  },
                ],
              },
            },
          ],
        });
      }
      if (url.includes("contact_button_type")) {
        return ok({
          data: [
            {
              name: "profile_links_taps",
              total_value: {
                breakdowns: [
                  {
                    dimension_keys: ["contact_button_type"],
                    results: [{ dimension_values: ["CALL"], value: 12 }],
                  },
                ],
              },
            },
          ],
        });
      }
      return ok({
        data: [
          { name: "views", total_value: { value: 73069 } },
          { name: "reach", total_value: { value: 59098 } },
          { name: "profile_views", total_value: { value: 3150 } },
          { name: "website_clicks", total_value: { value: 87 } },
          { name: "profile_links_taps", total_value: { value: 12 } },
          { name: "accounts_engaged", total_value: { value: 687 } },
          { name: "total_interactions", total_value: { value: 940 } },
        ],
      });
    }) as unknown as typeof fetch;

    const ins = await loadInstagramAccountInsights(
      { id: "17841408455675968", username: "sunsetgrillsanghyang", followers_count: 11048, media_count: 625 },
      "2026-12-01",
      "2026-12-20",
      ENV,
      new Date("2026-12-20T12:00:00Z"),
    );
    expect(ins.views).toBe(73069);
    expect(ins.reach).toBe(59098);
    expect(ins.profileViews).toBe(3150);
    expect(ins.websiteClicks).toBe(87);
    expect(ins.profileLinksTaps).toBe(12);
    expect(ins.contactButtonBreakdown).toEqual({ CALL: 12 });
    expect(ins.newFollows).toBe(165);
    expect(ins.unfollows).toBe(119);
    expect(ins.netFollows).toBe(46);
    expect(ins.windowCapped).toBe(false);
    expect(ins.problem).toBeNull();
  });

  it("sets missing unfollows to 0 when FOLLOWER is returned in follows_and_unfollows, and does not mislabel call taps as bioLinkClicks", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("follows_and_unfollows")) {
        return ok({
          data: [
            {
              name: "follows_and_unfollows",
              total_value: {
                breakdowns: [{ dimension_keys: ["follow_type"], results: [{ dimension_values: ["FOLLOWER"], value: 12 }] }],
              },
            },
          ],
        });
      }
      if (url.includes("profile_activity")) {
        return ok({
          data: [
            {
              name: "profile_activity",
              values: [{ value: 5 }],
              total_value: {
                value: 5,
                breakdowns: [{ dimension_keys: ["action_type"], results: [{ dimension_values: ["call"], value: 5 }] }],
              },
            },
          ],
        });
      }
      return ok({ data: [] });
    }) as unknown as typeof fetch;

    const ins = await loadInstagramAccountInsights(
      { id: "17841408455675968", username: "sunsetgrillsanghyang" },
      "2026-12-10",
      "2026-12-20",
      ENV,
      new Date("2026-12-20T12:00:00Z"),
    );
    expect(ins.newFollows).toBe(12);
    expect(ins.unfollows).toBe(0);
    expect(ins.netFollows).toBe(12);

    const mediaIns = await loadInstagramMediaInsights("18117995798153711", { mediaType: "IMAGE", mediaProductType: "FEED" }, ENV);
    expect(mediaIns.profileActivityBreakdown).toEqual({ call: 5 });
    expect(mediaIns.bioLinkClicks).toBe(0);
  });

  it("loads all 3 Instagram audience demographics (followers, reached, engaged) for city and age,gender with v20+ this_month timeframe", async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      calledUrls.push(url);
      if (url.includes("breakdown=city")) {
        return ok({
          data: [
            {
              total_value: {
                breakdowns: [
                  {
                    dimension_keys: ["city"],
                    results: [
                      { dimension_values: ["Cilegon, Banten"], value: 420 },
                      { dimension_values: ["Jakarta, DKI Jakarta"], value: 680 },
                    ],
                  },
                ],
              },
            },
          ],
        });
      }
      return ok({
        data: [
          {
            total_value: {
              breakdowns: [
                {
                  dimension_keys: ["age", "gender"],
                  results: [
                    { dimension_values: ["25-34", "F"], value: 300 },
                    { dimension_values: ["25-34", "M"], value: 200 },
                  ],
                },
              ],
            },
          },
        ],
      });
    }) as unknown as typeof fetch;

    const demo = await loadInstagramDemographics({ id: "17841408455675968", username: "sunsetgrillsanghyang" }, ENV);
    expect(demo.timeframe).toBe("this_month");
    expect(calledUrls).toHaveLength(6);
    expect(calledUrls.every((u) => u.includes("timeframe=this_month"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("timeframe=last_30_days"))).toBe(false);
    expect(demo.followers.cities[0]).toEqual({ label: "Jakarta, DKI Jakarta", count: 680 });
    expect(demo.reached.ageGender).toHaveLength(2);
    expect(demo.engaged.problem).toBeNull();
  });

  it("uses watch-time metrics for REELS (never profile_visits) and profile_activity for FEED posts", async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      calledUrls.push(url);
      if (url.includes("ig_reels_avg_watch_time")) {
        return ok({
          data: [
            { name: "ig_reels_avg_watch_time", values: [{ value: 5377 }] },
            { name: "ig_reels_video_view_total_time", values: [{ value: 8740000 }] },
          ],
        });
      }
      if (url.includes("profile_visits")) {
        return ok({
          data: [
            { name: "profile_visits", values: [{ value: 351 }] },
            { name: "follows", values: [{ value: 23 }] },
          ],
        });
      }
      if (url.includes("profile_activity")) {
        return ok({
          data: [
            {
              name: "profile_activity",
              values: [{ value: 4 }],
              total_value: {
                value: 4,
                breakdowns: [{ dimension_keys: ["action_type"], results: [{ dimension_values: ["bio_link_clicked"], value: 4 }] }],
              },
            },
          ],
        });
      }
      return ok({
        data: [
          { name: "views", values: [{ value: 13515 }] },
          { name: "reach", values: [{ value: 9200 }] },
          { name: "saved", values: [{ value: 140 }] },
          { name: "shares", values: [{ value: 85 }] },
        ],
      });
    }) as unknown as typeof fetch;

    const reelIns = await loadInstagramMediaInsights("18027906515945494", { mediaType: "VIDEO", mediaProductType: "REELS" }, ENV);
    expect(reelIns.avgWatchTimeSeconds).toBe(5.4);
    expect(reelIns.totalWatchTimeSeconds).toBe(8740);
    expect(calledUrls.some((u) => u.includes("18027906515945494") && u.includes("profile_visits"))).toBe(false);

    const feedIns = await loadInstagramMediaInsights("18117995798153711", { mediaType: "IMAGE", mediaProductType: "FEED" }, ENV);
    expect(feedIns.views).toBe(13515);
    expect(feedIns.saved).toBe(140);
    expect(feedIns.shares).toBe(85);
    expect(feedIns.profileVisits).toBe(351);
    expect(feedIns.follows).toBe(23);
    expect(feedIns.bioLinkClicks).toBe(4);

    const invalid = await loadInstagramMediaInsights("not-a-number", {}, ENV);
    expect(invalid.problem).toMatch(/tidak valid/);

    const batch = await loadInstagramMediaInsightsBatch(
      [
        { id: "18027906515945494", mediaProductType: "REELS" },
        { id: "18117995798153711", mediaProductType: "FEED" },
      ],
      ENV,
      2,
    );
    expect(batch.size).toBe(2);
  });

  it("loads paginated media comments with replies", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("after=p2")) {
        return ok({
          data: [{ id: "c2", text: "Spill lokasi min", timestamp: "2026-12-18T10:00:00+0000", username: "tamu2", like_count: 1 }],
        });
      }
      return ok({
        data: [
          {
            id: "c1",
            text: "Rata-rata ikan apa bang?",
            timestamp: "2026-12-18T04:46:37+0000",
            username: "imam.a2",
            like_count: 0,
            replies: {
              data: [
                {
                  id: "r1",
                  text: "@imam.a2 macem macem bang",
                  timestamp: "2026-12-18T10:01:51+0000",
                  username: "sunsetgrillsanghyang",
                  like_count: 0,
                },
              ],
            },
          },
        ],
        paging: { cursors: { after: "p2" }, next: "https://graph.facebook.com/v21.0/18117995798153711/comments?after=p2" },
      });
    }) as unknown as typeof fetch;

    const res = await loadInstagramMediaComments("18117995798153711", {}, ENV);
    expect(res.problem).toBeNull();
    expect(res.comments).toHaveLength(2);
    expect(res.comments[0].replies[0].username).toBe("sunsetgrillsanghyang");
    expect(res.comments[1].text).toBe("Spill lokasi min");
  });

  it("surfaces sub-metric failures (follows_and_unfollows & Reels watch time) honestly instead of swallowing them", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("follows_and_unfollows") || url.includes("ig_reels_avg_watch_time")) {
        return fail(500, "temporary sub-metric error");
      }
      return ok({ data: [{ name: "views", total_value: { value: 1200 }, values: [{ value: 1200 }] }] });
    }) as unknown as typeof fetch;

    const accIns = await loadInstagramAccountInsights(
      { id: "17841408455675968", username: "sunsetgrillsanghyang" },
      "2026-12-01",
      "2026-12-20",
      ENV,
      new Date("2026-12-20T12:00:00Z"),
    );
    expect(accIns.views).toBe(1200);
    expect(accIns.problem).toContain("ikuti/batal ikuti");

    const reelIns = await loadInstagramMediaInsights(
      "18027906515945494",
      { mediaType: "VIDEO", mediaProductType: "REELS" },
      ENV,
    );
    expect(reelIns.views).toBe(1200);
    expect(reelIns.problem).toContain("Lama tonton Reels");
  });
});
