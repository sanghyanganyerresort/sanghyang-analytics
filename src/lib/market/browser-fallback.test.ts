import { describe, expect, it, vi } from "vitest";
import { createCrawl4AIFallback, normalizeCrawl4AiEndpoint } from "./browser-fallback";

describe("normalizeCrawl4AiEndpoint", () => {
  it("menambahkan /crawl ketika URL hanya berisi origin/root dan mempertahankan path kustom", () => {
    expect(normalizeCrawl4AiEndpoint("http://127.0.0.1:8000")).toBe("http://127.0.0.1:8000/crawl");
    expect(normalizeCrawl4AiEndpoint("http://127.0.0.1:8000/")).toBe("http://127.0.0.1:8000/crawl");
    expect(normalizeCrawl4AiEndpoint("http://127.0.0.1:8000/crawl")).toBe("http://127.0.0.1:8000/crawl");
    expect(normalizeCrawl4AiEndpoint("https://crawler.example/api/v1/extract")).toBe("https://crawler.example/api/v1/extract");
  });
});

describe("createCrawl4AIFallback", () => {
  it("menembak POST /crawl dengan timeout signal dan membaca bentuk respons CrawlArticleResult (title + full_text)", async () => {
    let calledUrl = "";
    let calledSignal: AbortSignal | null | undefined;
    let calledBody: Record<string, unknown> | null = null;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calledUrl = String(input);
      calledSignal = init?.signal;
      calledBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          url: "https://news.example.id/anyer-ramai",
          title: "Wisata Pantai Anyer Ramai Akhir Pekan",
          full_text: "Kunjungan wisatawan ke pantai Anyer meningkat signifikan pada akhir pekan ini.",
          markdown: null,
          error: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const fallback = createCrawl4AIFallback({ endpoint: "http://127.0.0.1:8000", fetcher });
    expect(fallback).toBeDefined();
    const res = await fallback!("https://news.example.id/anyer-ramai");

    expect(calledUrl).toBe("http://127.0.0.1:8000/crawl");
    expect(calledSignal).toBeTruthy();
    expect(calledBody).toEqual({ url: "https://news.example.id/anyer-ramai", bypass_cache: true });
    expect(res).toEqual({
      article: {
        title: "Wisata Pantai Anyer Ramai Akhir Pekan",
        canonicalUrl: "https://news.example.id/anyer-ramai",
        content: "Kunjungan wisatawan ke pantai Anyer meningkat signifikan pada akhir pekan ini.",
      },
    });
  });

  it("menolak respons Crawl4AI yang membawa field error", async () => {
    const fetcher = vi.fn(async () =>
      new Response(
        JSON.stringify({
          url: "https://news.example.id/blocked",
          title: "Error",
          full_text: "blocked",
          error: "Crawl failed: HTTP 403",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const fallback = createCrawl4AIFallback({ endpoint: "http://127.0.0.1:8000", fetcher });
    const res = await fallback!("https://news.example.id/blocked");
    expect("error" in res).toBe(true);
    if ("error" in res) {
      expect(res.error.message).toMatch(/403/);
    }
  });
});
