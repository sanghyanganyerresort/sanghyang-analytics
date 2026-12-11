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
const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const READ_ONLY_ROUTE_MUTATION_PATHS = new Set(["/marketing/laporan"]);

function matchesPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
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
    if (
      isReadOnlyUser(email) &&
      MUTATION_METHODS.has(request.method.toUpperCase()) &&
      ((isApiRoute && !(request.method.toUpperCase() === "POST" && isReadOnlyAllowedPostPath(pathname))) ||
        READ_ONLY_ROUTE_MUTATION_PATHS.has(pathname))
    ) {
      return NextResponse.json(
        { ok: false, error: "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan." },
        { status: 403 },
      );
    }
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
