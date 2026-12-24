import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAman, ipTerlarang, urlAman } from "./urlaman";

describe("urlaman SSRF protection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("menolak IP privat, metadata cloud, IPv4-mapped, ULA, link-local, 6to4, Teredo, dokumentasi, dan zone ID", () => {
    const blocked = [
      "127.0.0.1",
      "10.0.0.1",
      "100.64.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.1",
      "224.0.0.1",
      "0.0.0.0",
      "0177.0.0.1",
      "265.1.1.1",
      "192.0.2.1",
      "192.88.99.1",
      "198.51.100.1",
      "203.0.113.1",
      "::1",
      "::",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fe80::1%eth0",
      "2606:4700::1%eth0",
      "64:ff9b::169.254.169.254",
      "2001:db8::1",
      "2001:0db8::1",
      "2001:2::1",
      "2001:10::1",
      "2001:20::1",
      "2002:7f00:1::",
      "2001:0:4136:e378::1",
      "2001::1",
      "ff02::1",
      "",
    ];
    for (const ip of blocked) {
      expect(ipTerlarang(ip), `harus ditolak: ${ip}`).toBe(true);
    }

    expect(ipTerlarang("93.184.216.34")).toBe(false);
    expect(ipTerlarang("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
    expect(ipTerlarang("2001:4860:4860::8888")).toBe(false);
  });

  it("urlAman hanya menerima http/https tanpa kredensial tertanam maupun zone ID", () => {
    expect(urlAman("https://sanghyang.com/offers")).toBe(true);
    expect(urlAman("http://example.com/news")).toBe(true);
    expect(urlAman("https://user:pass@sanghyang.com/offers")).toBe(false);
    expect(urlAman("https://user@sanghyang.com/offers")).toBe(false);
    expect(urlAman("http://[fe80::1%25eth0]/")).toBe(false);
    expect(urlAman("file:///etc/passwd")).toBe(false);
    expect(urlAman("ftp://example.com")).toBe(false);
    expect(urlAman(null)).toBe(false);
  });

  it("fetchAman menghapus header Authorization & Cookie saat redirect lintas origin dan membatalkan body redirect", async () => {
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const seenHeaders: Array<Headers> = [];
    const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seenHeaders.push(new Headers(init?.headers));
      if (url === "https://93.184.216.34/start") {
        const res = new Response("redirect", {
          status: 302,
          headers: { location: "https://1.1.1.1/final" },
        });
        Object.defineProperty(res, "body", { value: { cancel: cancelSpy } });
        return res;
      }
      return new Response("ok", { status: 200 });
    });
    vi.stubGlobal("fetch", fakeFetch);

    const res = await fetchAman("https://93.184.216.34/start", {
      headers: { Authorization: "Bearer rahasia", Cookie: "sid=123", "User-Agent": "Test/1.0" },
    });
    expect(res.status).toBe(200);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(seenHeaders).toHaveLength(2);
    expect(seenHeaders[0].get("authorization")).toBe("Bearer rahasia");
    expect(seenHeaders[1].get("authorization")).toBeNull();
    expect(seenHeaders[1].get("cookie")).toBeNull();
    expect(seenHeaders[1].get("user-agent")).toBe("Test/1.0");
  });

  it("fetchAman menurunkan POST->GET pada 302, menghapus Proxy-Authorization, dan tidak memasang ulang kredensial pada bounce A->B->A", async () => {
    const seenCalls: Array<{ url: string; method: string; body: unknown; headers: Headers }> = [];
    const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seenCalls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body,
        headers: new Headers(init?.headers),
      });
      if (url === "https://93.184.216.34/a") {
        return new Response("", { status: 302, headers: { location: "https://1.1.1.1/b" } });
      }
      if (url === "https://1.1.1.1/b") {
        return new Response("", { status: 302, headers: { location: "https://93.184.216.34/c" } });
      }
      return new Response("done", { status: 200 });
    });
    vi.stubGlobal("fetch", fakeFetch);

    const res = await fetchAman("https://93.184.216.34/a", {
      method: "POST",
      body: "rahasia-payload",
      headers: {
        Authorization: "Bearer rahasia",
        "Proxy-Authorization": "Basic abc",
        Cookie: "sid=999",
        "Content-Type": "text/plain",
      },
    });
    expect(res.status).toBe(200);
    expect(seenCalls).toHaveLength(3);
    expect(seenCalls[0].method).toBe("POST");
    expect(seenCalls[0].body).toBe("rahasia-payload");
    // Hop 1 (lintas origin): beralih ke GET tanpa body dan semua header kredensial & content-type hilang
    expect(seenCalls[1].method).toBe("GET");
    expect(seenCalls[1].body).toBeUndefined();
    expect(seenCalls[1].headers.get("authorization")).toBeNull();
    expect(seenCalls[1].headers.get("proxy-authorization")).toBeNull();
    expect(seenCalls[1].headers.get("cookie")).toBeNull();
    expect(seenCalls[1].headers.get("content-type")).toBeNull();
    // Hop 2 (bounce kembali ke origin awal): kredensial tetap terhapus
    expect(seenCalls[2].headers.get("authorization")).toBeNull();
    expect(seenCalls[2].headers.get("proxy-authorization")).toBeNull();
    expect(seenCalls[2].headers.get("cookie")).toBeNull();
  });
});
