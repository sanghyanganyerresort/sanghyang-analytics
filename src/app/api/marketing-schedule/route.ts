import { revalidatePath } from "next/cache";
import {
  MARKETING_SCHEDULE_PATH,
  canEditMarketingSchedule,
  canViewMarketingSchedule,
  formatDisplayUsername,
  getUserCapabilities,
  isReadOnlyUser,
} from "@/lib/auth/capabilities";
import { READ_ONLY_FORBIDDEN_MESSAGE, RESTRICTED_FEATURE_FORBIDDEN_MESSAGE } from "@/lib/auth/rbac";
import { currentUser } from "@/lib/auth/role";
import { invalidateTags, isOutsideNextCacheScopeError } from "@/lib/cache/cached";
import { INVALIDATION_GROUPS } from "@/lib/cache/tags";
import { loadMarketingSchedulePayload } from "@/lib/marketing-schedule/loader";
import {
  ScheduleConflictError,
  ScheduleNotFoundError,
  ScheduleValidationError,
  createScheduleItem,
} from "@/lib/marketing-schedule/repository";
import {
  createScheduleItemSchema,
  defaultOutletForUserStores,
  type CreateScheduleItemInput,
  type MarketingScheduleItem,
  type MarketingSchedulePayload,
} from "@/lib/marketing-schedule/types";

export const dynamic = "force-dynamic";

const NO_STORE_PRIVATE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
} as const;

type CurrentUserInfo = Awaited<ReturnType<typeof currentUser>>;

export interface MarketingScheduleRouteDeps {
  getUser?: () => Promise<CurrentUserInfo>;
  loadPayload?: (params: Parameters<typeof loadMarketingSchedulePayload>[0]) => Promise<MarketingSchedulePayload>;
  createItem?: (
    propertyId: string,
    input: CreateScheduleItemInput,
    actorUsername: string,
  ) => Promise<{
    item: MarketingScheduleItem;
    adoptedParent?: MarketingScheduleItem;
    adoptedDependsOn?: MarketingScheduleItem;
  }>;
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

export function createMarketingScheduleHandlers(deps: MarketingScheduleRouteDeps = {}) {
  const getUser = deps.getUser ?? currentUser;
  const loadPayload = deps.loadPayload ?? loadMarketingSchedulePayload;
  const createItem = deps.createItem ?? createScheduleItem;
  const invalidate = deps.invalidate ?? defaultInvalidate;

  return {
    async GET(request: Request): Promise<Response> {
      const me = await getUser();
      if (!me?.propertyId) {
        return jsonResponse({ ok: false, error: "Sesi login telah berakhir. Silakan login ulang." }, 401);
      }
      if (!canViewMarketingSchedule(me.username)) {
        return jsonResponse({ ok: false, error: RESTRICTED_FEATURE_FORBIDDEN_MESSAGE }, 403);
      }

      const url = new URL(request.url);
      const liveMetaParam = (url.searchParams.get("liveMeta") ?? "").trim().toLowerCase();
      const includeLiveMeta = liveMetaParam !== "0" && liveMetaParam !== "false";

      const caps = getUserCapabilities(me.username);
      const displayName = formatDisplayUsername(me.username);
      const defaultOutletKey = defaultOutletForUserStores(caps.allowedDataSheetTabs, me.username);

      try {
        const data = await loadPayload({
          propertyId: me.propertyId,
          username: me.username,
          displayName,
          canEdit: caps.canEditMarketingSchedule,
          defaultOutletKey,
          includeLiveMeta,
        });
        return jsonResponse({ ok: true, data }, 200);
      } catch (error) {
        console.error(
          "[api/marketing-schedule] Gagal memuat jadwal marketing:",
          error instanceof Error ? error.message : String(error),
        );
        return jsonResponse({ ok: false, error: "Gagal memuat data Jadwal Marketing." }, 500);
      }
    },

    async POST(request: Request): Promise<Response> {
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

      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: "Format payload JSON tidak valid." }, 400);
      }
      if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
        return jsonResponse({ ok: false, error: "Payload jadwal harus berupa objek JSON." }, 400);
      }

      const parsed = createScheduleItemSchema.safeParse(rawBody);
      if (!parsed.success) {
        const firstMsg = parsed.error.issues[0]?.message ?? "Data jadwal marketing tidak valid.";
        return jsonResponse({ ok: false, error: firstMsg }, 400);
      }

      try {
        const result = await createItem(me.propertyId, parsed.data, me.username);
        invalidate(me.propertyId);
        const body: {
          ok: true;
          item: MarketingScheduleItem;
          adoptedParent?: MarketingScheduleItem;
          adoptedDependsOn?: MarketingScheduleItem;
        } = { ok: true, item: result.item };
        if (result.adoptedParent) body.adoptedParent = result.adoptedParent;
        if (result.adoptedDependsOn) body.adoptedDependsOn = result.adoptedDependsOn;
        return jsonResponse(body, 201);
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
          "[api/marketing-schedule] Gagal menambah jadwal marketing:",
          error instanceof Error ? error.message : String(error),
        );
        return jsonResponse({ ok: false, error: "Gagal menyimpan jadwal marketing baru." }, 500);
      }
    },
  };
}

const handlers = createMarketingScheduleHandlers();
export const GET = handlers.GET;
export const POST = handlers.POST;
