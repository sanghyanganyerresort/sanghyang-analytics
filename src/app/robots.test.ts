import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import { metadata as rootMetadata } from "./layout";
import robots from "./robots";

describe("Proteksi Anti-Indexing & Header Keamanan (analytics.sanghyang.com)", () => {
  it("robots.ts memblokir seluruh rute untuk semua perayap tanpa sitemap", () => {
    const cfg = robots();
    const rules = Array.isArray(cfg.rules) ? cfg.rules : [cfg.rules];
    expect(rules.length).toBeGreaterThanOrEqual(1);
    const wildcard = rules.find((r) => r.userAgent === "*");
    expect(wildcard).toBeDefined();
    expect(wildcard?.disallow).toBe("/");
    expect(wildcard?.allow).toBeUndefined();
    expect(cfg.sitemap).toBeUndefined();
    for (const r of rules) {
      expect(r.disallow).toBe("/");
      expect(r.allow).toBeUndefined();
    }
  });

  it("next.config.ts mematikan X-Powered-By dan memasang X-Robots-Tag serta header keamanan penuh pada /:path*", async () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    expect(typeof nextConfig.headers).toBe("function");
    const headerRules = await nextConfig.headers!();
    const globalRule = headerRules.find((r) => r.source === "/:path*");
    expect(globalRule).toBeDefined();
    const byKey = new Map(globalRule!.headers.map((h) => [h.key.toLowerCase(), h.value]));
    expect(byKey.get("x-robots-tag")).toBe("noindex, nofollow, noarchive, nosnippet, noimageindex");
    expect(byKey.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(byKey.get("x-content-type-options")).toBe("nosniff");
    expect(byKey.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(byKey.get("strict-transport-security")).toContain("max-age=");
    expect(byKey.get("x-dns-prefetch-control")).toBe("off");
    expect(byKey.get("x-permitted-cross-domain-policies")).toBe("none");
  });

  it("metadata root dan /login keduanya menolak pengindeksan mesin pencari", () => {
    expect(typeof rootMetadata.robots).toBe("object");
    const r = rootMetadata.robots as Record<string, unknown>;
    expect(r.index).toBe(false);
    expect(r.follow).toBe(false);
    expect(r.noarchive).toBe(true);
    expect(r.nosnippet).toBe(true);
    expect(r.noimageindex).toBe(true);
    const gb = r.googleBot as Record<string, unknown>;
    expect(gb.index).toBe(false);
    expect(gb.follow).toBe(false);
    expect(gb.noarchive).toBe(true);
    expect(gb.nosnippet).toBe(true);
    expect(gb["max-snippet"]).toBe(0);
    expect(gb["max-video-preview"]).toBe(0);
    expect(gb["max-image-preview"]).toBe("none");

    // Halaman publik /login juga mendeklarasikan robots noindex/nofollow ketat tanpa -1 (unlimited).
    const loginSrc = readFileSync(join(process.cwd(), "src/app/login/page.tsx"), "utf8");
    expect(loginSrc).toMatch(/robots\s*:\s*\{[\s\S]*index\s*:\s*false[\s\S]*follow\s*:\s*false[\s\S]*googleBot\s*:\s*\{[\s\S]*index\s*:\s*false[\s\S]*"max-snippet"\s*:\s*0/);
    expect(loginSrc).not.toMatch(/"max-(?:snippet|video-preview)"\s*:\s*-1/);
  });
});
