import { revalidatePath } from "next/cache";
import {
  MARKETING_SCHEDULE_PATH,
  canEditMarketingSchedule,
  canViewMarketingSchedule,
  isReadOnlyUser,
} from "@/lib/auth/capabilities";
import { READ_ONLY_FORBIDDEN_MESSAGE, RESTRICTED_FEATURE_FORBIDDEN_MESSAGE } from "@/lib/auth/rbac";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags, isOutsideNextCacheScopeError } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import {
  ScheduleConflictError,
  ScheduleNotFoundError,
  ScheduleValidationError,
  deleteScheduleItem,
  updateScheduleItem,
  type ScheduleItemPatchInput,
} from "@/lib/marketing-schedule/repository";
import { updateScheduleItemSchema, type MarketingScheduleItem } from "@/lib/marketing-schedule/types";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const NO_STORE_PRIVATE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
} as const;

type CurrentUserInfo = Awaited<ReturnType<typeof currentUser>>;

export interface MarketingScheduleItemRouteDeps {
  getUser?: () => Promise<CurrentUserInfo>;
  updateItem?: (
    propertyId: string,
    id: string,
    input: ScheduleItemPatchInput,
    actorUsername: string,
  ) => Promise<MarketingScheduleItem>;
  deleteItem?: (
    propertyId: string,
    id: string,
    version: number,
    actorUsername: string,
  ) => Promise<{ deletedId: string; archived: boolean }>;
  invalidate?: (propertyId: string) => void;
}

function defaultInvalidate(propertyId: string): void {
  invalidateTags(INVALIDATION_GROUPS.forMarketingScheduleMutation(propertyId));
  try {
    revalidatePath(MARKETING_SCHEDULE_PATH);
  } catch (error) {
    if (!isOutsideNextCacheScopeError(error)) throw error;
  }
}

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE_PRIVATE_HEADERS });
}

function parsePositiveIntVersion(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 1 ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!POSITIVE_INT_RE.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n >= 1 ? n : null;
  }
  return null;
}

async function resolveDeleteVersion(request: Request): Promise<{ ok: true; version: number } | { ok: false; error: string }> {
  const url = new URL(request.url);
  const queryVersion = url.searchParams.get("version");
  if (queryVersion !== null && queryVersion.trim().length > 0) {
    const parsed = parsePositiveIntVersion(queryVersion);
    if (parsed !== null) return { ok: true, version: parsed };
    return { ok: false, error: "Parameter version pada query harus berupa bilangan bulat >= 1." };
  }

  const rawText = await request.text().catch(() => "");
  if (!rawText.trim()) {
    return {
      ok: false,
      error: "Versi OCC wajib disertakan melalui query ?version=<n> atau body JSON { version } (>= 1).",
    };
  }

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "Format body JSON untuk penghapusan tidak valid." };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Body JSON penghapusan harus memuat bidang version (>= 1)." };
  }
  const parsed = parsePositiveIntVersion((body as { version?: unknown }).version);
  if (parsed === null) {
    return { ok: false, error: "Bidang version wajib berupa bilangan bulat >= 1." };
  }
  return { ok: true, version: parsed };
}

export function createMarketingScheduleItemHandlers(deps: MarketingScheduleItemRouteDeps = {}) {
  const getUser = deps.getUser ?? currentUser;
  const updateItem = deps.updateItem ?? updateScheduleItem;
  const deleteItem = deps.deleteItem ?? deleteScheduleItem;
  const invalidate = deps.invalidate ?? defaultInvalidate;

  return {
    async PATCH(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
      const me = await getUser();
      if (!me?.propertyId) {
        return jsonResponse({ ok: false, error: "Sesi login telah berakhir. Silakan login ulang." }, 401);
      }
      if (!canViewMarketingSchedule(me.username)) {
        return jsonResponse({ ok: false, error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE }, 403);
      }
      if (!canEditMarketingSchedule(me.username)) {
        return jsonResponse(
          {
            ok: false,
            error: isReadOnlyUser(me.username) ? READ_ONLY_FORBIDDEN_MESSAGE : RESTRICTED_FEATURE_FORBIDDEN_MESSAGE,
          },
          403,
        );
      }

      const { id } = await context.params;
      if (!UUID_RE.test(id)) {
        return jsonResponse({ ok: false, error: "ID jadwal harus berupa UUID yang valid." }, 400);
      }

      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: "Format payload JSON tidak valid." }, 400);
      }
      if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
        return jsonResponse({ ok: false, error: "Payload pembaruan jadwal harus berupa objek JSON." }, 400);
      }

      const rawRecord = rawBody as Record<string, unknown>;
      const parsed = updateScheduleItemSchema.safeParse(rawRecord);
      if (!parsed.success) {
        const firstMsg = parsed.error.issues[0]?.message ?? "Data pembaruan jadwal marketing tidak valid.";
        return jsonResponse({ ok: false, error: firstMsg }, 400);
      }

      // Jaga bidang opsional/nullable yang tidak dikirim klien tetap `undefined` agar PATCH parsial tidak menghapus
      // parentId, dependsOnId, sourceUrl, campaignCategory, atau vhpTargets yang sudah tersimpan di DB.
      const patchInput: ScheduleItemPatchInput = {
        ...parsed.data,
        parentId:
          Object.prototype.hasOwnProperty.call(rawRecord, "parentId") && rawRecord.parentId !== undefined
            ? parsed.data.parentId
            : undefined,
        dependsOnId:
          Object.prototype.hasOwnProperty.call(rawRecord, "dependsOnId") && rawRecord.dependsOnId !== undefined
            ? parsed.data.dependsOnId
            : undefined,
        sourceUrl:
          Object.prototype.hasOwnProperty.call(rawRecord, "sourceUrl") && rawRecord.sourceUrl !== undefined
            ? parsed.data.sourceUrl
            : undefined,
        campaignCategory:
          Object.prototype.hasOwnProperty.call(rawRecord, "campaignCategory") && rawRecord.campaignCategory !== undefined
            ? parsed.data.campaignCategory
            : undefined,
        vhpTargets:
          Object.prototype.hasOwnProperty.call(rawRecord, "vhpTargets") && rawRecord.vhpTargets !== undefined
            ? parsed.data.vhpTargets
            : undefined,
        adoptParent:
          Object.prototype.hasOwnProperty.call(rawRecord, "adoptParent") && rawRecord.adoptParent !== undefined
            ? parsed.data.adoptParent
            : undefined,
        adoptDependsOn:
          Object.prototype.hasOwnProperty.call(rawRecord, "adoptDependsOn") && rawRecord.adoptDependsOn !== undefined
            ? parsed.data.adoptDependsOn
            : undefined,
      };

      try {
        const item = await updateItem(me.propertyId, id, patchInput, me.username);
        invalidate(me.propertyId);
        return jsonResponse({ ok: true, item }, 200);
      } catch (error) {
        if (error instanceof ScheduleValidationError) {
          return jsonResponse({ ok: false, error: error.message }, 400);
        }
        if (error instanceof ScheduleNotFoundError) {
          return jsonResponse({ ok: false, error: error.message }, 404);
        }
        if (error instanceof ScheduleConflictError) {
          return jsonResponse({ ok: false, error: error.message }, 409);
        }
        console.error(
          "[api/marketing-schedule/[id]] Gagal memperbarui jadwal marketing:",
          error instanceof Error ? error.message : String(error),
        );
        return jsonResponse({ ok: false, error: "Gagal memperbarui item jadwal marketing." }, 500);
      }
    },

    async DELETE(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
      const me = await getUser();
      if (!me?.propertyId) {
        return jsonResponse({ ok: false, error: "Sesi login telah berakhir. Silakan login ulang." }, 401);
      }
      if (!canViewMarketingSchedule(me.username)) {
        return jsonResponse({ ok: false, error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE }, 403);
      }
      if (!canEditMarketingSchedule(me.username)) {
        return jsonResponse(
          {
            ok: false,
            error: isReadOnlyUser(me.username) ? READ_ONLY_FORBIDDEN_MESSAGE : RESTRICTED_FEATURE_FORBIDDEN_MESSAGE,
          },
          403,
        );
      }

      const { id } = await context.params;
      if (!UUID_RE.test(id)) {
        return jsonResponse({ ok: false, error: "ID jadwal harus berupa UUID yang valid." }, 400);
      }

      const versionResult = await resolveDeleteVersion(request);
      if (!versionResult.ok) {
        return jsonResponse({ ok: false, error: versionResult.error }, 400);
      }

      try {
        const result = await deleteItem(me.propertyId, id, versionResult.version, me.username);
        invalidate(me.propertyId);
        return jsonResponse({ ok: true, deletedId: result.deletedId, archived: result.archived }, 200);
      } catch (error) {
        if (error instanceof ScheduleValidationError) {
          return jsonResponse({ ok: false, error: error.message }, 400);
        }
        if (error instanceof ScheduleNotFoundError) {
          return jsonResponse({ ok: false, error: error.message }, 404);
        }
        if (error instanceof ScheduleConflictError) {
          return jsonResponse({ ok: false, error: error.message }, 409);
        }
        console.error(
          "[api/marketing-schedule/[id]] Gagal menghapus jadwal marketing:",
          error instanceof Error ? error.message : String(error),
        );
        return jsonResponse({ ok: false, error: "Gagal menghapus item jadwal marketing." }, 500);
      }
    },
  };
}

const handlers = createMarketingScheduleItemHandlers();
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
