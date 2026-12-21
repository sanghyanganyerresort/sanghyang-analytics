import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  defaultHomePathForUser,
  isPathAllowedForUser,
  isReadOnlyAllowedPostPath,
  isReadOnlyUser,
} from "@/lib/auth/capabilities";

// /api/cron dan /api/ingest/vhp-cloud memvalidasi Authorization: Bearer sendiri (timingSafeEqual); tanpa sesi browser.
const PUBLIC_PATHS = ["/login", "/api/health", "/api/cron", "/api/ingest/vhp-cloud"] as const;
// /robots.txt wajib terbaca perayap tanpa redirect login agar instruksi Disallow: / selalu dihormati.
const PUBLIC_EXACT_PATHS = new Set(["/robots.txt"]);
const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const READ_ONLY_ROUTE_MUTATION_PATHS = new Set(["/marketing/laporan"]);

function matchesPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT_PATHS.has(pathname)) return true;
  return PUBLIC_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * Verifikasi Same-Origin (anti-CSRF) untuk permintaan mutasi browser pada API/rute privat.
 * Menolak permintaan cross-site dari browser (`Sec-Fetch-Site` maupun `Origin` yang tidak cocok host server).
 */
function isSameOriginBrowserMutation(request: NextRequest): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }
  const originHeader = request.headers.get("origin")?.trim();
  if (!originHeader) return true;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
  const hostHeader = request.headers.get("host")?.split(",")[0]?.trim().toLowerCase();
  const expectedHost = forwardedHost || hostHeader || request.nextUrl.host.toLowerCase();
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const expectedProto = forwardedProto ? `${forwardedProto}:` : request.nextUrl.protocol.toLowerCase();
  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(`${expectedProto}//${expectedHost}`).origin.toLowerCase();
  } catch {
    return false;
  }
  return parsedOrigin.origin.toLowerCase() === expectedOrigin;
}

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const { pathname } = request.nextUrl;
  const isPublic = matchesPublicPath(pathname);
  const isApiRoute = pathname === "/api" || pathname.startsWith("/api/");

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabasePublishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  // Fail-closed untuk API (dan seluruh halaman di produksi) saat konfigurasi Supabase belum diisi.
  if (!supabaseUrl || !supabasePublishableKey) {
    if (isPublic) return response;
    if (isApiRoute) {
      return NextResponse.json(
        { ok: false, error: "Konfigurasi autentikasi belum lengkap." },
        { status: 503 },
      );
    }
    if (process.env.NODE_ENV === "production") {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      url.search = "";
      return NextResponse.redirect(url);
    }
    return response;
  }

  const supabase = createServerClient(supabaseUrl, supabasePublishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  // getClaims memverifikasi token ES256 di server ini dan hanya menghubungi Supabase saat token perlu disegarkan.
  const { data } = await supabase.auth.getClaims();
  const user = data?.claims?.sub ? data.claims : null;

  if (!user && !isPublic) {
    if (isApiRoute) {
      return NextResponse.json(
        { ok: false, error: "Sesi login telah berakhir. Silakan login ulang." },
        { status: 401 },
      );
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }

  if (user && !isPublic) {
    const email = typeof user.email === "string" ? user.email : "";
    if (!isPathAllowedForUser(email, pathname)) {
      if (isApiRoute) {
        return NextResponse.json(
          { ok: false, error: "Anda tidak memiliki izin untuk mengakses fitur ini." },
          { status: 403 },
        );
      }
      const url = request.nextUrl.clone();
      url.pathname = defaultHomePathForUser(email);
      url.search = "";
      return NextResponse.redirect(url);
    }

    // Sabuk pengaman lapisan edge untuk akun baca-saja (gm/owner/direksi): tolak semua HTTP mutasi ke /api/** dan
    // /marketing/laporan selain endpoint POST ekspor PDF baca-saja. Server Actions (Next-Action pada halaman)
    // dijaga eksplisit di tiap fungsi "use server" agar signOut dan changeOwnPassword tetap berfungsi.
    const methodUpper = request.method.toUpperCase();
    const isProtectedMutation =
      MUTATION_METHODS.has(methodUpper) && (isApiRoute || READ_ONLY_ROUTE_MUTATION_PATHS.has(pathname));

    if (
      isReadOnlyUser(email) &&
      isProtectedMutation &&
      !(isApiRoute && methodUpper === "POST" && isReadOnlyAllowedPostPath(pathname))
    ) {
      return NextResponse.json(
        { ok: false, error: "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan." },
        { status: 403 },
      );
    }

    // Proteksi CSRF Same-Origin menyeluruh di lapisan edge untuk seluruh mutasi browser ke /api/** & /marketing/laporan.
    if (isProtectedMutation && !isSameOriginBrowserMutation(request)) {
      return NextResponse.json(
        { ok: false, error: "Origin permintaan ditolak." },
        { status: 403 },
      );
    }
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
