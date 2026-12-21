/**
 * Verifikasi Same-Origin (anti-CSRF) bersama untuk lapisan edge (`src/proxy.ts`) dan route mutasi API.
 *
 * - Menolak permintaan browser lintas-situs (`Sec-Fetch-Site` selain `same-origin`, termasuk `same-site`/`cross-site`,
 *   serta `Sec-Fetch-Site: none` tanpa `Origin`/`Referer` sah).
 * - Membandingkan `Origin` (atau `Referer` saat `Origin` tidak dikirim) terhadap origin server kanonis dari
 *   `X-Forwarded-Proto`/`X-Forwarded-Host`, `Host`, atau `request.url` dengan normalisasi port bawaan (`:443`/`:80`).
 */
export function resolveExpectedOrigin(request: Request): string | null {
  let reqUrl: URL;
  try {
    reqUrl = new URL(request.url);
  } catch {
    return null;
  }

  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
  const hostHeader = request.headers.get("host")?.split(",")[0]?.trim().toLowerCase();
  const expectedHost = forwardedHost || hostHeader || reqUrl.host.toLowerCase();
  if (!expectedHost) return null;

  const rawForwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const expectedProto = rawForwardedProto
    ? rawForwardedProto.endsWith(":")
      ? rawForwardedProto
      : `${rawForwardedProto}:`
    : reqUrl.protocol.toLowerCase();

  if (expectedProto !== "http:" && expectedProto !== "https:") return null;

  try {
    return new URL(`${expectedProto}//${expectedHost}`).origin.toLowerCase();
  } catch {
    return null;
  }
}

export function isSameOriginBrowserMutation(request: Request): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }

  const originHeader = request.headers.get("origin")?.trim();
  const refererHeader = request.headers.get("referer")?.trim();

  if (secFetchSite === "none" && !originHeader && !refererHeader) {
    return false;
  }

  if (!originHeader && !refererHeader) {
    return true;
  }

  const expectedOrigin = resolveExpectedOrigin(request);
  if (!expectedOrigin) return false;

  if (originHeader) {
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(originHeader);
    } catch {
      return false;
    }
    if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") return false;
    return parsedOrigin.origin.toLowerCase() === expectedOrigin;
  }

  if (refererHeader) {
    let parsedReferer: URL;
    try {
      parsedReferer = new URL(refererHeader);
    } catch {
      return false;
    }
    if (parsedReferer.protocol !== "http:" && parsedReferer.protocol !== "https:") return false;
    return parsedReferer.origin.toLowerCase() === expectedOrigin;
  }

  return true;
}
