import "server-only";

import { cache } from "react";
import type { PrismaClient } from "@prisma/client";
import { withCache } from "@/lib/cache/cached";
import { CACHE_TAGS, CACHE_TTL } from "@/lib/cache/tags";
import { db } from "@/lib/db";
import {
  VHP_DEMOGRAPHICS_KEY_PREFIX,
  VHP_DEMOGRAPHICS_KIND,
  VHP_DEMOGRAPHICS_SECTION,
  aggregateVhpResortDemographics,
  type VhpResortDemographicsMonthDoc,
  type VhpResortDemographicsSummary,
} from "./resort-demographics";

/** Memuat seluruh dokumen bulanan demografi tamu VHP dari `CompetitorFact` (`section='segmen'`, bebas PII & rupiah). */
async function readStoredDemographicsMonthDocs(client: PrismaClient = db): Promise<VhpResortDemographicsMonthDoc[]> {
  const rows = await client.competitorFact.findMany({
    where: {
      section: VHP_DEMOGRAPHICS_SECTION,
      key: { startsWith: VHP_DEMOGRAPHICS_KEY_PREFIX },
    },
    select: { value: true },
    orderBy: { key: "asc" },
  });

  const docs: VhpResortDemographicsMonthDoc[] = [];
  for (const row of rows) {
    const val = row.value as Partial<VhpResortDemographicsMonthDoc> | null;
    if (!val || val.kind !== VHP_DEMOGRAPHICS_KIND || !val.days || typeof val.days !== "object") continue;
    docs.push(val as VhpResortDemographicsMonthDoc);
  }
  return docs;
}

/**
 * Memuat ringkasan demografi tamu menginap Kamar & Resort (VHP baca-saja) untuk rentang tanggal custom `[startDate, endDate]`.
 * Di-cache di Next.js Data Cache pada tag `CACHE_TAGS.vhpResortDemographics` dan langsung dibersihkan saat ingest VHP baru.
 */
export const loadVhpResortDemographics = cache(
  async (
    startDate: string,
    endDate: string,
    client?: PrismaClient,
  ): Promise<VhpResortDemographicsSummary> => {
    if (client) {
      const docs = await readStoredDemographicsMonthDocs(client);
      return aggregateVhpResortDemographics(docs, startDate, endDate);
    }

    try {
      return await withCache(
        async () => {
          const docs = await readStoredDemographicsMonthDocs(db);
          return aggregateVhpResortDemographics(docs, startDate, endDate);
        },
        ["vhp-resort-demographics", startDate, endDate],
        {
          tags: [CACHE_TAGS.vhpResortDemographics, CACHE_TAGS.marketSummary],
          revalidate: CACHE_TTL.vhp,
        },
      );
    } catch (error) {
      // ZERO-FALLBACK: kegagalan membaca DB dilaporkan jujur di UI tanpa angka cadangan/fiktif.
      const detail = error instanceof Error ? error.message : String(error);
      console.error("[resort-demographics] Gagal memuat demografi tamu VHP:", detail);
      return aggregateVhpResortDemographics([], startDate, endDate, {
        problem: "Data demografi tamu VHP sementara tidak dapat dibaca dari basis data.",
      });
    }
  },
);
