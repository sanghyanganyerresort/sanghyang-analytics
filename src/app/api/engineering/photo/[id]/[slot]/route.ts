import { NextResponse } from "next/server";
import { isDashboardOnlyUser, isStrictDataSheetsOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { downloadBappPhotoFromGoogleDrive, parseGdrivePhotoPath } from "@/lib/engineering/gdrive";
import { getEngAccess } from "@/lib/engineering/queries";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/**
 * Mengalirkan foto BAPP privat yang tersimpan di Google Drive hanya untuk akun yang berhak melihat pekerjaan Engineering
 * (`access.canView` + RLS `eng_bapp` milik properti yang sama + verifikasi `appProperties` Drive).
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; slot: string }> },
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ ok: false, error: "Konfigurasi autentikasi belum lengkap." }, { status: 503 });
  }
  const me = await currentUser();
  if (!me?.propertyId) {
    return NextResponse.json({ ok: false, error: "Sesi login telah berakhir. Silakan login ulang." }, { status: 401 });
  }
  if (isDashboardOnlyUser(me.username) || isStrictDataSheetsOnlyUser(me.username)) {
    return NextResponse.json({ ok: false, error: "Anda tidak memiliki izin untuk mengakses foto ini." }, { status: 403 });
  }
  const access = await getEngAccess(me);
  if (!access.schemaReady || !access.canView) {
    return NextResponse.json({ ok: false, error: "Anda tidak memiliki izin untuk mengakses foto ini." }, { status: 403 });
  }

  const { id, slot } = await context.params;
  if (!UUID_RE.test(id) || (slot !== "before" && slot !== "after")) {
    return NextResponse.json({ ok: false, error: "Foto tidak ditemukan." }, { status: 404 });
  }

  const supabase = await createClient();
  const { data: bapp, error } = await supabase
    .from("eng_bapp")
    .select("photo_before_path, photo_after_path")
    .eq("property_id", me.propertyId)
    .eq("job_id", id)
    .maybeSingle();
  if (error) {
    return NextResponse.json({ ok: false, error: "Foto BAPP gagal diperiksa." }, { status: 500 });
  }
  const rawPath =
    slot === "before"
      ? (bapp as { photo_before_path?: string | null } | null)?.photo_before_path
      : (bapp as { photo_after_path?: string | null } | null)?.photo_after_path;
  const fileId = parseGdrivePhotoPath(rawPath, me.propertyId, id);
  if (!fileId) {
    return NextResponse.json({ ok: false, error: "Foto tidak ditemukan." }, { status: 404 });
  }

  try {
    const photo = await downloadBappPhotoFromGoogleDrive(fileId, me.propertyId, id);
    if (!photo) {
      return NextResponse.json({ ok: false, error: "Foto tidak ditemukan." }, { status: 404 });
    }
    const ext = EXT_BY_MIME[photo.contentType] ?? "jpg";
    return new NextResponse(photo.bytes, {
      status: 200,
      headers: {
        "Content-Type": photo.contentType,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition": `inline; filename="bapp-${slot}.${ext}"`,
      },
    });
  } catch (err) {
    console.error("[api/engineering/photo] Gagal memuat foto BAPP dari Google Drive:", err);
    return NextResponse.json(
      { ok: false, error: "Foto Google Drive gagal dimuat." },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
