import type { MetadataRoute } from "next";

/**
 * Sanghyang Analytics adalah ruang kerja internal hotel (analytics.sanghyang.com).
 * Seluruh mesin pencari dan perayap AI dilarang merayapi maupun mengindeks rute mana pun.
 * Diperkuat bersama header HTTP `X-Robots-Tag` di `next.config.ts` dan meta `robots` di `layout.tsx`.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        disallow: "/",
      },
      {
        userAgent: [
          "Googlebot",
          "Googlebot-Image",
          "Bingbot",
          "GPTBot",
          "OAI-SearchBot",
          "ChatGPT-User",
          "ClaudeBot",
          "anthropic-ai",
          "CCBot",
          "PerplexityBot",
          "Bytespider",
          "Meta-ExternalAgent",
          "Applebot-Extended",
        ],
        disallow: "/",
      },
    ],
  };
}
