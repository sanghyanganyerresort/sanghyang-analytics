import { NextRequest, NextResponse } from "next/server";
import { requireMarketingMutationApiAccess } from "@/lib/auth/rbac";
import { invalidateMarketingSosmedCaches } from "@/lib/cache/invalidation";
import { ProductionWriteBlockedError } from "@/lib/db";
import { requireMarketingApiAccess, type MarketingApiAccessGuard } from "@/lib/marketing/api-auth";
import {
  normalizeSocialHandleLower,
  parseTikTokStudioCsv,
  parseTikTokStudioSheets,
  type TikTokStudioExportData,
} from "@/lib/marketing/social-insights";
import {
  ALLOWED_TIKTOK_STUDIO_HANDLES,
  deleteTikTokStudioExport,
  saveTikTokStudioExport,
  TikTokStudioVersionConflictError,
} from "@/lib/marketing/social-insights-server";

export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function isSameOriginAllowed(request: NextRequest): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }
  const origin = request.headers.get("origin");
  if (origin) {
    return origin === request.nextUrl.origin;
  }
  return true;
}

export interface TikTokStudioHandlerDeps {
  checkMutationAccess?: MarketingApiAccessGuard;
  saveExport?: (data: TikTokStudioExportData) => Promise<TikTokStudioExportData | void>;
  deleteExport?: (handle: string) => Promise<number>;
  invalidateCaches?: () => void;
}

function unwrapTikTokExcelCell(v: unknown, numFmt?: string): unknown {
  if (v === null || v === undefined) return v;
  if (v instanceof Date) return v;
  if (typeof v === "object") {
    if ("result" in (v as object)) return unwrapTikTokExcelCell((v as { result: unknown }).result, numFmt);
    if ("richText" in (v as object) && Array.isArray((v as { richText: unknown }).richText)) {
      return ((v as { richText: Array<{ text?: string }> }).richText).map((part) => part.text ?? "").join("");
    }
    if ("text" in (v as object) && typeof (v as { text: unknown }).text === "string") {
      return (v as { text: string }).text;
    }
  }
  // Pertahankan format persentase Excel (mis. 0.008 dengan numFmt "0.0%" -> "0.8%", 1 dengan "0%" -> "100%")
  if (typeof v === "number" && Number.isFinite(v) && typeof numFmt === "string" && numFmt.includes("%")) {
    return `${Math.round(v * 10000) / 100}%`;
  }
  return v;
}

export function createTikTokStudioHandlers(deps: TikTokStudioHandlerDeps = {}) {
  const guardMutation = () =>
    deps.checkMutationAccess
      ? requireMarketingApiAccess(deps.checkMutationAccess)
      : requireMarketingMutationApiAccess();

  return {
    async POST(request: NextRequest) {
      const refused = await guardMutation();
      if (refused) return refused;

      if (!isSameOriginAllowed(request)) {
        return NextResponse.json({ success: false, error: "Origin permintaan ditolak." }, { status: 403 });
      }

      let formData: FormData;
      try {
        formData = await request.formData();
      } catch {
        return NextResponse.json({ success: false, error: "Format unggahan tidak valid." }, { status: 400 });
      }

      const rawHandle = String(formData.get("handle") ?? "");
      const handle = normalizeSocialHandleLower(rawHandle);
      const outletKey = handle ? ALLOWED_TIKTOK_STUDIO_HANDLES.get(handle) : undefined;
      if (!handle || !outletKey) {
        return NextResponse.json(
          { success: false, error: "Pilih akun TikTok resmi Sanghyang yang sah sebelum mengunggah." },
          { status: 422 },
        );
      }

      const file = formData.get("file");
      if (!(file instanceof File) || file.size === 0) {
        return NextResponse.json(
          { success: false, error: "Pilih file ekspor TikTok Studio (.csv atau .xlsx) terlebih dahulu." },
          { status: 422 },
        );
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        return NextResponse.json(
          { success: false, error: "Ukuran file terlalu besar (maksimal 5 MB)." },
          { status: 422 },
        );
      }

      const lower = file.name.toLowerCase();
      if (!lower.endsWith(".csv") && !lower.endsWith(".xlsx")) {
        return NextResponse.json(
          { success: false, error: "Format file harus CSV (.csv) atau Excel (.xlsx) dari TikTok Studio." },
          { status: 422 },
        );
      }

      let parsed;
      if (lower.endsWith(".csv")) {
        parsed = parseTikTokStudioCsv(await file.text());
      } else {
        const ExcelJS = (await import("exceljs")).default;
        const book = new ExcelJS.Workbook();
        try {
          await book.xlsx.load(await file.arrayBuffer());
        } catch {
          return NextResponse.json(
            { success: false, error: "File Excel (.xlsx) tidak bisa dibaca." },
            { status: 422 },
          );
        }
        const sheets: Array<{ name: string; rows: unknown[][] }> = [];
        for (const sheet of book.worksheets) {
          const rows: unknown[][] = [];
          sheet.eachRow({ includeEmpty: true }, (row) => {
            const values: unknown[] = [];
            row.eachCell({ includeEmpty: true }, (cell, col) => {
              values[col - 1] = unwrapTikTokExcelCell(cell.value as unknown, cell.numFmt);
            });
            rows.push(values);
          });
          sheets.push({ name: sheet.name, rows });
        }
        parsed = parseTikTokStudioSheets(sheets);
      }

      if (parsed.problems.length > 0) {
        return NextResponse.json({ success: false, error: parsed.problems[0] }, { status: 422 });
      }

      const payload: TikTokStudioExportData = {
        kind: "tiktok_studio_export",
        version: 1,
        handle,
        outletKey,
        uploadedAt: new Date().toISOString(),
        fileName: file.name.slice(0, 120),
        periodLabel: parsed.periodLabel,
        overview: parsed.overview,
        demographics: parsed.demographics,
      };

      try {
        const saved = (await (deps.saveExport ?? saveTikTokStudioExport)(payload)) ?? payload;
        if (deps.invalidateCaches) {
          deps.invalidateCaches();
        } else {
          invalidateMarketingSosmedCaches();
        }
        return NextResponse.json({
          success: true,
          message: `Data TikTok Studio @${handle} tersimpan (${parsed.rowsRead} baris terbaca).`,
          data: saved,
        });
      } catch (err) {
        if (err instanceof ProductionWriteBlockedError) {
          return NextResponse.json({ success: false, error: err.message }, { status: 403 });
        }
        if (err instanceof TikTokStudioVersionConflictError) {
          return NextResponse.json({ success: false, error: err.message }, { status: 409 });
        }
        console.error("[api/marketing-sosmed/tiktok-studio] Galat POST:", err);
        return NextResponse.json(
          { success: false, error: err instanceof Error ? err.message : "Gagal menyimpan data TikTok Studio." },
          { status: 500 },
        );
      }
    },

    async DELETE(request: NextRequest) {
      const refused = await guardMutation();
      if (refused) return refused;

      if (!isSameOriginAllowed(request)) {
        return NextResponse.json({ success: false, error: "Origin permintaan ditolak." }, { status: 403 });
      }

      const handle = normalizeSocialHandleLower(request.nextUrl.searchParams.get("handle"));
      if (!handle || !ALLOWED_TIKTOK_STUDIO_HANDLES.has(handle)) {
        return NextResponse.json({ success: false, error: "Akun TikTok tidak valid." }, { status: 400 });
      }

      try {
        await (deps.deleteExport ?? deleteTikTokStudioExport)(handle);
        if (deps.invalidateCaches) {
          deps.invalidateCaches();
        } else {
          invalidateMarketingSosmedCaches();
        }
        return NextResponse.json({ success: true, message: `Data TikTok Studio @${handle} dihapus.` });
      } catch (err) {
        if (err instanceof ProductionWriteBlockedError) {
          return NextResponse.json({ success: false, error: err.message }, { status: 403 });
        }
        console.error("[api/marketing-sosmed/tiktok-studio] Galat DELETE:", err);
        return NextResponse.json({ success: false, error: "Gagal menghapus data TikTok Studio." }, { status: 500 });
      }
    },
  };
}

const handlers = createTikTokStudioHandlers();
export const POST = handlers.POST;
export const DELETE = handlers.DELETE;
