import "server-only";
import { revalidatePath } from "next/cache";
import { clearKnowledgeGraphGroundingMemo } from "../knowledge-graph/ai-grounding";
import { clearOutletPromoMetaMemo } from "../marketing/outlet-promo-audit-data";
import { invalidateTags, isOutsideNextCacheScopeError } from "./cached";
import { INVALIDATION_GROUPS } from "./tags";

function runRevalidatePaths(): void {
  try {
    revalidatePath("/marketing");
    revalidatePath("/knowledge-graph");
  } catch (error) {
    if (isOutsideNextCacheScopeError(error)) {
      // ZERO-FALLBACK: pemanggilan dari CLI atau unit test di luar server Next.js tidak memiliki static generation store.
      return;
    }
    throw error;
  }
}

/**
 * Menginvalidasi seluruh tag cache dan rute Server Component yang dipengaruhi "Perbarui Semua Data":
 * Insight Pasar, Audit Promo Outlet (Meta IG & VHP), Media Sosial, Knowledge Graph, dan memo grounding AI.
 */
export function invalidateMarketRefreshCaches(propertyId?: string): void {
  invalidateTags(INVALIDATION_GROUPS.forMarketRefreshMutation(propertyId));
  runRevalidatePaths();
  clearKnowledgeGraphGroundingMemo();
  clearOutletPromoMetaMemo();
}

/**
 * Menginvalidasi tag cache dan rute Server Component setelah mutasi Media Sosial atau sinkronisasi Ekstensi Chrome.
 */
export function invalidateMarketingSosmedCaches(propertyId?: string): void {
  invalidateTags(INVALIDATION_GROUPS.forMarketingSosmedMutation(propertyId));
  runRevalidatePaths();
  clearKnowledgeGraphGroundingMemo();
  clearOutletPromoMetaMemo();
}

/**
 * Menginvalidasi seluruh tag cache dan rute Server Component setelah penarikan data terpadu
 * (VHP Cloud 12 stream, Google Sheet DML, Jadwal Marketing, Market Intelligence, & Knowledge Graph).
 */
export function invalidateUnifiedSyncCaches(propertyId?: string): void {
  invalidateTags(INVALIDATION_GROUPS.forUnifiedSyncMutation(propertyId));
  clearKnowledgeGraphGroundingMemo();
  clearOutletPromoMetaMemo();
  const paths = [
    "/",
    "/data-sheets",
    "/jadwal-marketing",
    "/marketing",
    "/knowledge-graph",
    "/laporan-resort",
    "/pantauan-harian",
    "/riwayat",
    "/pengaturan",
  ] as const;
  for (const p of paths) {
    try {
      revalidatePath(p);
    } catch (error) {
      if (isOutsideNextCacheScopeError(error)) {
        return;
      }
      throw error;
    }
  }
}

/**
 * Menginvalidasi tag cache prediksi revenue dan rute Dasbor `/` setelah pelatihan model baru selesai.
 */
export function invalidateForecastCaches(propertyId: string): void {
  invalidateTags(INVALIDATION_GROUPS.forForecastMutation(propertyId));
  clearKnowledgeGraphGroundingMemo();
  try {
    revalidatePath("/");
    revalidatePath("/knowledge-graph");
  } catch (error) {
    if (isOutsideNextCacheScopeError(error)) {
      // ZERO-FALLBACK: pemanggilan dari CLI atau unit test di luar server Next.js tidak memiliki static generation store.
      return;
    }
    throw error;
  }
}
