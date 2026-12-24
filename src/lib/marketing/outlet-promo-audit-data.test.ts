import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  loadAllInstagramPosts: vi.fn(),
}));

vi.mock("./meta-instagram", () => ({
  META_RECENT_POSTS_PER_ACCOUNT: 50,
  loadAllInstagramPosts: state.loadAllInstagramPosts,
}));

vi.mock("@/lib/cache/cached", () => ({
  withCache: <T,>(fn: () => Promise<T>) => fn(),
  withPropertySupabaseCache: <T,>({ query }: { query: () => Promise<T> }) => query(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, cache: <T extends (...args: unknown[]) => unknown>(fn: T) => fn };
});

import { clearOutletPromoMetaMemo, loadCachedMetaSnapshot } from "./outlet-promo-audit-data";

describe("loadCachedMetaSnapshot failure circuit breaker (Zero Fallback)", () => {
  beforeEach(() => {
    clearOutletPromoMetaMemo();
    state.loadAllInstagramPosts.mockReset();
  });

  afterEach(() => {
    clearOutletPromoMetaMemo();
  });

  it("melempar galat jujur, menahan panggilan berulang selama jeda 30 detik, dan pulih setelah clearOutletPromoMetaMemo", async () => {
    state.loadAllInstagramPosts.mockRejectedValueOnce(new Error("Meta timeout 15s"));

    await expect(loadCachedMetaSnapshot()).rejects.toThrow("Meta timeout 15s");
    expect(state.loadAllInstagramPosts).toHaveBeenCalledTimes(1);

    // Permintaan kedua segera gagal cepat tanpa memukul upstream Meta ulang (mencegah lonjakan latensi p95)
    await expect(loadCachedMetaSnapshot()).rejects.toThrow("Meta timeout 15s");
    expect(state.loadAllInstagramPosts).toHaveBeenCalledTimes(1);

    // Setelah memo/cooldown dibersihkan (mis. saat refresh manual), panggilan baru boleh mencoba Meta lagi
    clearOutletPromoMetaMemo();
    state.loadAllInstagramPosts.mockResolvedValueOnce({
      posts: [{ id: "1", account: "sanghyangresort", caption: "Promo", permalink: "https://instagram.com/p/1", timestamp: "2026-12-20T00:00:00Z" }],
      accounts: [{ username: "sanghyangresort" }],
      unreadable: [],
      problem: null,
    });

    const snap = await loadCachedMetaSnapshot();
    expect(state.loadAllInstagramPosts).toHaveBeenCalledTimes(2);
    expect(snap.posts).toHaveLength(1);
    expect(snap.connected).toEqual(["sanghyangresort"]);
  });
});
