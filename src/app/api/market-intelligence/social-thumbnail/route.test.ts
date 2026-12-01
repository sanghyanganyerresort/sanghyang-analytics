import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  clearSocialThumbnailCache,
  detectImageMimeFromBytes,
  extractInstagramShortcode,
  isAllowedSocialImageHost,
  isSignedSocialCdnUrlExpired,
  normalizeTikTokPostUrl,
  validateSocialImageUrl,
} from "@/lib/market/social-thumbnail";
import { createSocialThumbnailGet, type SocialThumbnailPostRecord } from "./route";

const VALID_UUID = "11111111-2222-4333-8444-555555555555";
const VALID_UUID_2 = "22222222-3333-4444-8555-666666666666";
const VALID_UUID_3 = "33333333-4444-4555-8666-777777777777";
const VALID_UUID_4 = "44444444-5555-4666-8777-888888888888";
const VALID_UUID_5 = "55555555-6666-4777-8888-999999999999";

// Magic bytes sah minimal untuk JPEG & WebP (bukan teks/HTML/SVG)
const SAMPLE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const SAMPLE_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const SAMPLE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

const ALLOW_AUTH = async () => null;
const DENY_401 = async () => new Response("Silakan login.", { status: 401 });

describe("Keamanan & helper social-thumbnail (anti-SSRF, kadaluarsa, magic bytes)", () => {
  it("hanya mengizinkan host CDN Instagram/Facebook/TikTok resmi dan menolak SSRF", () => {
    expect(isAllowedSocialImageHost("instagram.fcgk6-2.fna.fbcdn.net")).toBe(true);
    expect(isAllowedSocialImageHost("scontent.cdninstagram.com")).toBe(true);
    expect(isAllowedSocialImageHost("p16-common-sign.tiktokcdn.com")).toBe(true);
    expect(isAllowedSocialImageHost("p19-common-sign.tiktokcdn-us.com")).toBe(true);

    // Tolak host tidak sah, suffix palsu, loopback, dan metadata cloud
    expect(isAllowedSocialImageHost("127.0.0.1")).toBe(false);
    expect(isAllowedSocialImageHost("169.254.169.254")).toBe(false);
    expect(isAllowedSocialImageHost("10.0.0.5")).toBe(false);
    expect(isAllowedSocialImageHost("::1")).toBe(false);
    expect(isAllowedSocialImageHost("localhost")).toBe(false);
    expect(isAllowedSocialImageHost("fbcdn.net.evil.example")).toBe(false);
    expect(isAllowedSocialImageHost("evilcdninstagram.com")).toBe(false);

    expect(validateSocialImageUrl("http://scontent.cdninstagram.com/a.jpg")).toBeNull();
    expect(validateSocialImageUrl("https://user:pass@scontent.cdninstagram.com/a.jpg")).toBeNull();
    expect(validateSocialImageUrl("https://scontent.cdninstagram.com:8443/a.jpg")).toBeNull();
    expect(validateSocialImageUrl("https://169.254.169.254/latest/meta-data/")).toBeNull();
    expect(validateSocialImageUrl("https://instagram.fcgk6-2.fna.fbcdn.net/v/pic.jpg")?.hostname).toBe(
      "instagram.fcgk6-2.fna.fbcdn.net",
    );
  });

  it("mendeteksi URL CDN bertanda tangan oe (hex IG) dan x-expires (TikTok) yang kadaluarsa", () => {
    const nowMs = Date.parse("2026-12-01T12:00:00Z");
    // 0x6B0C161D = 2026-11-29T12:10:05Z (kadaluarsa)
    expect(
      isSignedSocialCdnUrlExpired(
        "https://instagram.fcgk6-2.fna.fbcdn.net/v/a.jpg?oh=abc&oe=6B0C161D",
        nowMs,
      ),
    ).toBe(true);
    // 0x6B14A7DD = 2026-12-06T00:00:29Z (masih valid)
    expect(
      isSignedSocialCdnUrlExpired(
        "https://instagram.fcgk6-2.fna.fbcdn.net/v/a.jpg?oh=abc&oe=6B14A7DD",
        nowMs,
      ),
    ).toBe(false);
    // TikTok x-expires=1795741200 (2026-11-27) kadaluarsa vs 1796500000 valid
    expect(
      isSignedSocialCdnUrlExpired(
        "https://p16-common-sign.tiktokcdn.com/a.image?x-expires=1795741200",
        nowMs,
      ),
    ).toBe(true);
    expect(
      isSignedSocialCdnUrlExpired(
        "https://p16-common-sign.tiktokcdn.com/a.image?x-expires=1796500000",
        nowMs,
      ),
    ).toBe(false);
  });

  it("mengekstrak shortcode Instagram & menormalisasi URL TikTok secara aman", () => {
    expect(extractInstagramShortcode("https://www.instagram.com/andalanbeach/reel/DgHyREyS50Z/")).toBe("DgHyREyS50Z");
    expect(extractInstagramShortcode("https://www.instagram.com/p/DgHr9w2zp1U/?igsh=abc")).toBe("DgHr9w2zp1U");
    expect(extractInstagramShortcode("https://evil.example/p/DgHr9w2zp1U/")).toBeNull();
    expect(extractInstagramShortcode("https://www.instagram.com/p/short/")).toBeNull();

    expect(normalizeTikTokPostUrl("https://www.tiktok.com/@sanghyangsparesort/video/7710861350716607752?is_from_webapp=1")).toBe(
      "https://www.tiktok.com/@sanghyangsparesort/video/7710861350716607752",
    );
    expect(normalizeTikTokPostUrl("https://evil.example/@u/video/123456789")).toBeNull();
  });

  it("memverifikasi magic bytes gambar dan menolak HTML atau SVG", () => {
    expect(detectImageMimeFromBytes(SAMPLE_JPEG)).toBe("image/jpeg");
    expect(detectImageMimeFromBytes(SAMPLE_PNG)).toBe("image/png");
    expect(detectImageMimeFromBytes(SAMPLE_WEBP)).toBe("image/webp");
    expect(detectImageMimeFromBytes(new TextEncoder().encode("<html><body>login</body></html>"))).toBeNull();
    expect(detectImageMimeFromBytes(new TextEncoder().encode("<svg onload=alert(1)></svg>"))).toBeNull();
  });
});

describe("GET /api/market-intelligence/social-thumbnail", () => {
  beforeEach(() => {
    clearSocialThumbnailCache();
  });

  it("menolak 401 saat belum login dan 400 saat id bukan UUID sah", async () => {
    const getUnauth = createSocialThumbnailGet(DENY_401, {
      findPost: async () => null,
    });
    const res401 = await getUnauth(new Request(`http://localhost:3001/api/market-intelligence/social-thumbnail?id=${VALID_UUID}`));
    expect(res401.status).toBe(401);

    const getAuth = createSocialThumbnailGet(ALLOW_AUTH, {
      findPost: async () => null,
    });
    const res400 = await getAuth(
      new Request("http://localhost:3001/api/market-intelligence/social-thumbnail?url=http://169.254.169.254/latest/meta-data"),
    );
    expect(res400.status).toBe(400);

    const res404 = await getAuth(
      new Request(`http://localhost:3001/api/market-intelligence/social-thumbnail?id=${VALID_UUID}`),
    );
    expect(res404.status).toBe(404);
  });

  it("menyajikan gambar langsung dari URL DB saat tanda tangan belum kadaluarsa dan men-cache respons", async () => {
    const record: SocialThumbnailPostRecord = {
      id: VALID_UUID,
      platform: "instagram",
      postUrl: "https://www.instagram.com/hawaiiresortanyer/reel/Df1GL9VMoYX/",
      imageUrl: "https://instagram.fcgk6-2.fna.fbcdn.net/v/valid.jpg?oe=6B14A7DD",
    };
    const fetchMock = vi.fn(async () =>
      new Response(SAMPLE_JPEG, {
        status: 200,
        headers: {
          "content-type": "image/jpeg",
          "cross-origin-resource-policy": "same-origin",
        },
      }),
    );

    const GET = createSocialThumbnailGet(ALLOW_AUTH, {
      findPost: async () => record,
      fetchImpl: fetchMock as unknown as typeof fetch,
      nowMs: () => Date.parse("2026-12-01T12:00:00Z"),
    });

    const res1 = await GET(new Request(`http://localhost:3001/api/market-intelligence/social-thumbnail?id=${VALID_UUID}`));
    expect(res1.status).toBe(200);
    expect(res1.headers.get("content-type")).toBe("image/jpeg");
    expect(res1.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res1.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res1.headers.get("x-thumbnail-source")).toBe("stored");
    expect(new Uint8Array(await res1.arrayBuffer())).toEqual(SAMPLE_JPEG);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Permintaan kedua dilayani dari cache tanpa memanggil jaringan lagi
    const res2 = await GET(new Request(`http://localhost:3001/api/market-intelligence/social-thumbnail?id=${VALID_UUID}`));
    expect(res2.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("menyegarkan thumbnail Instagram kadaluarsa (oe expired) lewat /p/<shortcode>/media/?size=m secara aman", async () => {
    const record: SocialThumbnailPostRecord = {
      id: VALID_UUID_2,
      platform: "instagram",
      postUrl: "https://www.instagram.com/andalanbeach/reel/DgHyREyS50Z/",
      imageUrl: "https://instagram.fcgk6-2.fna.fbcdn.net/v/expired.jpg?oe=6B0C161D",
    };
    const freshCdnUrl = "https://instagram.fcgk6-2.fna.fbcdn.net/v/fresh.jpg?oe=6B14A7DD";
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url === "https://www.instagram.com/p/DgHyREyS50Z/media/?size=m") {
        return new Response(null, {
          status: 302,
          headers: { location: freshCdnUrl },
        });
      }
      if (url === freshCdnUrl) {
        return new Response(SAMPLE_JPEG, {
          status: 200,
          headers: {
            "content-type": "image/jpeg",
            "cross-origin-resource-policy": "same-origin",
          },
        });
      }
      return new Response("unexpected", { status: 500 });
    });

    const GET = createSocialThumbnailGet(ALLOW_AUTH, {
      findPost: async () => record,
      fetchImpl: fetchMock as unknown as typeof fetch,
      nowMs: () => Date.parse("2026-12-01T12:00:00Z"),
    });

    const res = await GET(new Request(`http://localhost:3001/api/market-intelligence/social-thumbnail?id=${VALID_UUID_2}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("x-thumbnail-source")).toBe("instagram_public_media");
    // URL DB yang sudah kadaluarsa dilewati langsung (tidak membuang request 403 ke CDN lama)
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://www.instagram.com/p/DgHyREyS50Z/media/?size=m");
  });

  it("menolak redirect ke halaman login Instagram atau host non-allowlist tanpa menembus autentikasi", async () => {
    const record: SocialThumbnailPostRecord = {
      id: VALID_UUID_3,
      platform: "instagram",
      postUrl: "https://www.instagram.com/privateacct/p/AbCdEfGh123/",
      imageUrl: "https://instagram.fcgk6-2.fna.fbcdn.net/v/expired.jpg?oe=6B0C161D",
    };
    const fetchMock = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://www.instagram.com/accounts/login/?next=/p/AbCdEfGh123/" },
      }),
    );

    const GET = createSocialThumbnailGet(ALLOW_AUTH, {
      findPost: async () => record,
      fetchImpl: fetchMock as unknown as typeof fetch,
      nowMs: () => Date.parse("2026-12-01T12:00:00Z"),
    });

    const res = await GET(new Request(`http://localhost:3001/api/market-intelligence/social-thumbnail?id=${VALID_UUID_3}`));
    expect(res.status).toBe(404);
    expect(res.headers.get("x-thumbnail-reason")).toBe("login_required");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("mengembalikan 404 jujur saat postingan publik tidak menyediakan media di Instagram", async () => {
    const record: SocialThumbnailPostRecord = {
      id: VALID_UUID_4,
      platform: "instagram",
      postUrl: "https://www.instagram.com/beachpoint.anyer/reel/Df4NaDsPFgf/",
      imageUrl: "https://instagram.fcgk6-2.fna.fbcdn.net/v/expired.jpg?oe=6B0B415C",
    };
    const fetchMock = vi.fn(async () => new Response("not found", { status: 404 }));

    const GET = createSocialThumbnailGet(ALLOW_AUTH, {
      findPost: async () => record,
      fetchImpl: fetchMock as unknown as typeof fetch,
      nowMs: () => Date.parse("2026-12-01T12:00:00Z"),
    });

    const res = await GET(new Request(`http://localhost:3001/api/market-intelligence/social-thumbnail?id=${VALID_UUID_4}`));
    expect(res.status).toBe(404);
    expect(res.headers.get("x-thumbnail-reason")).toBe("unavailable");
  });

  it("menyegarkan thumbnail TikTok kadaluarsa lewat oEmbed atau metadata cover halaman publik", async () => {
    const record: SocialThumbnailPostRecord = {
      id: VALID_UUID_5,
      platform: "tiktok",
      postUrl: "https://www.tiktok.com/@sanghyangsparesort/video/7710861350716607752",
      imageUrl: "https://p19-common-sign.tiktokcdn.com/old.image?x-expires=1795741200",
    };
    const freshCover = "https://p16-common-sign.tiktokcdn.com/tos-alisg-p-0037/fresh-cover.webp?x-expires=1796500000";
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith("https://www.tiktok.com/oembed?")) {
        return new Response(JSON.stringify({ version: "1.0", type: "video" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === record.postUrl) {
        return new Response(
          `<html><script>{"video":{"cover":"${freshCover.replace(/\//g, "\\u002F").replace(/&/g, "\\u0026")}"}}</script></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url === freshCover) {
        return new Response(SAMPLE_WEBP, {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      }
      return new Response("unexpected", { status: 500 });
    });

    const GET = createSocialThumbnailGet(ALLOW_AUTH, {
      findPost: async () => record,
      fetchImpl: fetchMock as unknown as typeof fetch,
      nowMs: () => Date.parse("2026-12-01T12:00:00Z"),
    });

    const res = await GET(new Request(`http://localhost:3001/api/market-intelligence/social-thumbnail?id=${VALID_UUID_5}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("x-thumbnail-source")).toBe("tiktok_public_meta");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(SAMPLE_WEBP);
  });

  it("menolak redirect CDN ke IP privat atau respons HTML/SVG palsu berkedok gambar", async () => {
    const idRedirect = "66666666-7777-4888-8999-000000000001";
    const idHtml = "66666666-7777-4888-8999-000000000002";

    const fetchRedirectEvil = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      }),
    );
    const getRedirect = createSocialThumbnailGet(ALLOW_AUTH, {
      findPost: async () => ({
        id: idRedirect,
        platform: "instagram",
        postUrl: "https://www.instagram.com/andalanbeach/reel/DgHyREyS50Z/",
        imageUrl: "https://instagram.fcgk6-2.fna.fbcdn.net/v/valid.jpg?oe=6B14A7DD",
      }),
      fetchImpl: fetchRedirectEvil as unknown as typeof fetch,
      nowMs: () => Date.parse("2026-12-01T12:00:00Z"),
    });
    const resRedirect = await getRedirect(
      new Request(`http://localhost:3001/api/market-intelligence/social-thumbnail?id=${idRedirect}`),
    );
    expect(resRedirect.status).toBe(404);
    expect(resRedirect.headers.get("x-thumbnail-reason")).toBe("unavailable");

    const fetchFakeHtml = vi.fn(async () =>
      new Response("<html><body><svg onload=alert(1)></svg></body></html>", {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      }),
    );
    const getFakeHtml = createSocialThumbnailGet(ALLOW_AUTH, {
      findPost: async () => ({
        id: idHtml,
        platform: "instagram",
        postUrl: "https://www.instagram.com/andalanbeach/reel/DgHyREyS50Z/",
        imageUrl: "https://instagram.fcgk6-2.fna.fbcdn.net/v/valid.jpg?oe=6B14A7DD",
      }),
      fetchImpl: fetchFakeHtml as unknown as typeof fetch,
      nowMs: () => Date.parse("2026-12-01T12:00:00Z"),
    });
    const resHtml = await getFakeHtml(
      new Request(`http://localhost:3001/api/market-intelligence/social-thumbnail?id=${idHtml}`),
    );
    expect(resHtml.status).toBe(404);
    expect(resHtml.headers.get("x-thumbnail-reason")).toBe("unavailable");

    const idTikTokWaf = "66666666-7777-4888-8999-000000000003";
    const fetchTikTokWaf = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith("https://www.tiktok.com/oembed?")) {
        return new Response(JSON.stringify({ version: "1.0", type: "video" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response('<html><script id="slardar-config">{"slardarClient":"SlardarWAF"}</script></html>', {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });
    const getTikTokWaf = createSocialThumbnailGet(ALLOW_AUTH, {
      findPost: async () => ({
        id: idTikTokWaf,
        platform: "tiktok",
        postUrl: "https://www.tiktok.com/@sanghyangsparesort/video/7710861350716607752",
        imageUrl: "https://p19-common-sign.tiktokcdn.com/old.image?x-expires=1795741200",
      }),
      fetchImpl: fetchTikTokWaf as unknown as typeof fetch,
      nowMs: () => Date.parse("2026-12-01T12:00:00Z"),
    });
    const resWaf = await getTikTokWaf(
      new Request(`http://localhost:3001/api/market-intelligence/social-thumbnail?id=${idTikTokWaf}`),
    );
    expect(resWaf.status).toBe(404);
    expect(resWaf.headers.get("x-thumbnail-reason")).toBe("login_required");
  });
});
