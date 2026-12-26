import { extractFromHtml } from "@extractus/article-extractor";
import { alamatAman } from "../urlaman";
import { generateWithRetry, getAiCircuitBreakerReason, pesanGalatAi } from "../gemini";
import type { ScrapeFailure, ScrapedArticle } from "./scraper";

type BrowserPage = {
  goto(url: string, options: { waitUntil: "networkidle2"; timeout: number }): Promise<unknown>;
  content(): Promise<string>;
  title(): Promise<string>;
  setRequestInterception?(enabled: boolean): Promise<void>;
  on?(event: "request", handler: (request: BrowserRequest) => void | Promise<void>): void;
};

type BrowserRequest = {
  url(): string;
  continue(): Promise<void>;
  abort(): Promise<void>;
};

type Browser = {
  newPage(): Promise<BrowserPage>;
  close(): Promise<void>;
};

export type BrowserLauncher = () => Promise<Browser>;
export type BrowserFallbackResult = { article: ScrapedArticle } | { error: ScrapeFailure };
export type BrowserFallback = (url: string) => Promise<BrowserFallbackResult>;
type Crawl4AIResponse = {
  title?: string | null;
  full_text?: string | null;
  markdown?: string | null;
  fit_markdown?: string | null;
  url?: string;
  metadata?: { title?: string | null };
  error?: string | null;
};
type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const CRAWL4AI_TIMEOUT_MS = 20_000;

/**
 * Menormalkan alamat layanan Crawl4AI: bila hanya origin/root (`http://127.0.0.1:8000` atau `/`),
 * arahkan ke endpoint resmi `POST /crawl` pada `crawler/src/server.py`; path kustom dipertahankan.
 */
export function normalizeCrawl4AiEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(trimmed);
    if (!parsed.pathname || parsed.pathname === "/") {
      return `${parsed.origin}/crawl`;
    }
    return trimmed;
  } catch {
    return trimmed.endsWith("/crawl") ? trimmed : `${trimmed}/crawl`;
  }
}

const cleanText = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

async function launchBrowser(): Promise<Browser> {
  const puppeteer = await import("puppeteer");
  return puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
  });
}

/**
 * Native Gemini Structured Article Extractor (Antigravity Native LLM Engine)
 * Membersihkan noise portal berita (iklan, disclaimer, navigasi) dan mengekstrak teks utama.
 */
async function extractWithGemini(rawText: string, fallbackTitle: string): Promise<{ title: string; content: string } | null> {
  if (!process.env.GEMINI_API_KEY || getAiCircuitBreakerReason()) return null;
  try {
    const prompt = `Kamu adalah parser artikel berita. Ekstrak judul dan teks artikel utama dari konten mentah berikut, buang iklan, menu navigasi, dan komentar.
Keluarkan HANYA JSON valid: {"title": "string", "content": "string"}.

<RAW_CONTENT>
${rawText.slice(0, 10_000)}
</RAW_CONTENT>`;

    const res = await generateWithRetry({
      contents: prompt,
    });

    const text = res.text?.trim() || "";
    const match = text.match(/\{[\s\S]*\}/);
    if (match) {
      const parsed = JSON.parse(match[0]) as { title?: unknown; content?: unknown };
      if (typeof parsed.content === "string" && parsed.content.length > 100) {
        return {
          title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : fallbackTitle,
          content: parsed.content.trim(),
        };
      }
    }
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    console.warn("[browser-fallback] extractWithGemini notice:", pesanGalatAi(error) ?? rawMsg);
  }
  return null;
}

const crawl4aiArticle = (payload: Crawl4AIResponse, url: string): ScrapedArticle | undefined => {
  const content = (payload.full_text || payload.fit_markdown || payload.markdown || "").trim();
  const title = (payload.title || payload.metadata?.title || content.match(/^#\s+(.+)$/m)?.[1] || "").trim();
  return title && content ? { title, canonicalUrl: payload.url || url, content } : undefined;
};

export function createCrawl4AIFallback({ endpoint = process.env.CRAWL4AI_URL, token = process.env.CRAWL4AI_API_TOKEN, fetcher = fetch }: { endpoint?: string; token?: string; fetcher?: Fetcher } = {}): BrowserFallback | undefined {
  if (!endpoint?.trim()) return undefined;
  const targetEndpoint = normalizeCrawl4AiEndpoint(endpoint);
  return async (url) => {
    try {
      const response = await fetcher(targetEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ url, bypass_cache: true }),
        signal: AbortSignal.timeout(CRAWL4AI_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Crawl4AI returned ${response.status}`);
      const payload = (await response.json()) as Crawl4AIResponse;
      if (payload.error) throw new Error(payload.error);
      const article = crawl4aiArticle(payload, url);
      if (!article) throw new Error("Crawl4AI tidak mengembalikan judul atau isi halaman.");
      return { article };
    } catch (error) {
      return { error: { stage: "extract", url, message: (error as Error).message } };
    }
  };
}

async function guardBrowserRequests(page: BrowserPage, isSafe: (url: string) => Promise<boolean>) {
  if (!page.setRequestInterception || !page.on) return;
  await page.setRequestInterception(true);
  page.on("request", async (request) => {
    try {
      await (await isSafe(request.url()) ? request.continue() : request.abort());
    } catch {
      await request.abort().catch(() => undefined);
    }
  });
}

export function createBrowserFallback({ launch = launchBrowser, isSafe = alamatAman }: { launch?: BrowserLauncher; isSafe?: (url: string) => Promise<boolean> } = {}): BrowserFallback {
  const crawl4ai = createCrawl4AIFallback();
  return async (url) => {
    if (crawl4ai && await isSafe(url)) {
      const result = await crawl4ai(url);
      if ("article" in result) return result;
    }
    let browser: Browser | undefined;
    let result: BrowserFallbackResult;
    try {
      if (!(await isSafe(url))) throw new Error("alamat tidak diizinkan");
      browser = await launch();
      const page = await browser.newPage();
      await guardBrowserRequests(page, isSafe);
      await page.goto(url, { waitUntil: "networkidle2", timeout: 15_000 });
      const html = await page.content();
      const extracted = await extractFromHtml(html, url);
      let content = extracted?.content ? cleanText(extracted.content) : cleanText(html);
      let title = extracted?.title ?? await page.title();

      if (content && content.length > 50) {
        const geminiCleaned = await extractWithGemini(content, title);
        if (geminiCleaned) {
          title = geminiCleaned.title;
          content = geminiCleaned.content;
        }
      }
      result = { article: { title, canonicalUrl: url, ...(content ? { content } : {}) } };
    } catch (error) {
      result = { error: { stage: "extract", url, message: (error as Error).message } };
    }
    try {
      await browser?.close();
    } catch (error) {
      result = { error: { stage: "extract", url, message: (error as Error).message } };
    }
    return result;
  };
}
