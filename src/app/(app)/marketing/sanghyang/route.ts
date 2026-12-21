import { fullMarketingAccess } from "@/lib/auth/rbac";
import { HTML_HEADERS, sanghyangPage } from "@/lib/marketing/web";

export const dynamic = "force-dynamic";

/** Google Ads + GA4 page (old /sanghyang) for logged-in users with full Marketing access. */
export async function GET(request: Request) {
  const refused = await fullMarketingAccess();
  if (refused) return refused;
  const refresh = new URL(request.url).searchParams.get("refresh") === "1";
  try {
    return new Response(await sanghyangPage(refresh), { headers: HTML_HEADERS });
  } catch (error) {
    console.error("[marketing/sanghyang] Galat memuat halaman Google Ads:", error);
    return new Response("Halaman Google Ads gagal dimuat.", {
      status: 500,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
      },
    });
  }
}
