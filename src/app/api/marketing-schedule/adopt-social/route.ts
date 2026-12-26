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
  adoptSocialScheduleItem,
} from "@/lib/marketing-schedule/repository";
import {
  adoptSocialParentSchema,
  type AdoptSocialParentInput,
  type MarketingScheduleItem,
} from "@/lib/marketing-schedule/types";

export const dynamic = "force-dynamic";

const NO_STORE_PRIVATE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
} as const;

type CurrentUserInfo = Awaited<ReturnType<typeof currentUser>>;

export interface MarketingScheduleAdoptRouteDeps {
  getUser?: () => Promise<CurrentUserInfo>;
  adoptItem?: (
    propertyId: string,
    input: AdoptSocialParentInput,
    actorUsername: string,
  ) => Promise<MarketingScheduleItem>;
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

export function createMarketingScheduleAdoptHandlers(deps: MarketingScheduleAdoptRouteDeps = {}) {
  const getUser = deps.getUser ?? currentUser;
  const adoptItem = deps.adoptItem ?? adoptSocialScheduleItem;
  const invalidate = deps.invalidate ?? defaultInvalidate;

  return {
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
        return jsonResponse({ ok: false, error: "Payload adopsi jadwal harus berupa objek JSON." }, 400);
      }

      const parsed = adoptSocialParentSchema.safeParse(rawBody);
      if (!parsed.success) {
        const firstMsg = parsed.error.issues[0]?.message ?? "Data adopsi promo media sosial tidak valid.";
        return jsonResponse({ ok: false, error: firstMsg }, 400);
      }

      try {
        const item = await adoptItem(me.propertyId, parsed.data, me.username);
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
          "[api/marketing-schedule/adopt-social] Gagal mengadopsi promo media sosial:",
          error instanceof Error ? error.message : String(error),
        );
        return jsonResponse({ ok: false, error: "Gagal mengadopsi promo media sosial ke Jadwal Marketing." }, 500);
      }
    },
  };
}

const handlers = createMarketingScheduleAdoptHandlers();
export const POST = handlers.POST;
