/**
 * Uji integrasi PostgreSQL lokal (127.0.0.1:55432) untuk alur penuh:
 * VHP Cloud occupancy.guest_demographics -> ingestVhpCloudPayload (OCC + CompetitorFact range merge)
 * -> loadVhpResortDemographics (filter tanggal custom) -> idempoten (0 mutasi pada kirim ulang identik).
 *
 * Seluruh data uji memakai bulan jauh di masa depan (2099-11 & 2099-12) dan dibersihkan di blok finally.
 */
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { db } from "@/lib/db";
import { ingestVhpCloudPayload } from "@/lib/vhp-cloud/ingest";
import { vhpCloudIngestPayloadSchema } from "@/lib/vhp-cloud/schema";
import {
  VHP_DEMOGRAPHICS_KEY_PREFIX,
  VHP_DEMOGRAPHICS_SECTION,
} from "@/lib/marketing/resort-demographics";
import { loadVhpResortDemographics } from "@/lib/marketing/resort-demographics-server";

const TEST_KEYS = [
  `${VHP_DEMOGRAPHICS_KEY_PREFIX}2099-11`,
  `${VHP_DEMOGRAPHICS_KEY_PREFIX}2099-12`,
];

async function resolveLocalPropertyId(): Promise<string> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM public.properties ORDER BY created_at ASC LIMIT 1
  `;
  assert.ok(rows[0]?.id, "Basis data lokal wajib memiliki minimal 1 baris public.properties.");
  return rows[0].id;
}

describe("Integrasi DB lokal: ingest & baca demografi tamu VHP (Kamar & Resort)", () => {
  after(async () => {
    await db.competitorFact.deleteMany({
      where: {
        section: VHP_DEMOGRAPHICS_SECTION,
        key: { in: TEST_KEYS },
      },
    });
    await db.$disconnect();
  });

  it("menyimpan agregat harian per bulan dengan range-merge, dibaca akurat sesuai filter custom, dan idempoten", async () => {
    const propertyId = await resolveLocalPropertyId();
    // Simpan snapshot baris occupancy sync state agar dapat dipulihkan persis setelah uji
    const prevSyncRows = await db.$queryRaw<
      {
        stream: string;
        status: string;
        business_date: string | null;
        period_start: string | null;
        period_end: string | null;
        content_hash: string | null;
        summary: unknown;
        version: number;
      }[]
    >`
      SELECT stream, status, business_date::text, period_start::text, period_end::text, content_hash, summary, version::int AS version
      FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid AND stream IN ('all', 'occupancy')
    `;

    try {
      await db.competitorFact.deleteMany({
        where: { section: VHP_DEMOGRAPHICS_SECTION, key: { in: TEST_KEYS } },
      });

      const payload1 = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2099-11-01",
        period_end: "2099-12-20",
        business_date: "2099-12-21",
        streams: {
          occupancy: {
            pii_masked: true,
            business_date: "2099-12-21",
            summary: {
              total_rooms_registered: 80,
              sleeping_rooms: 61,
              room_categories: 8,
              active_reservations: 20,
              in_house: 8,
              reserved_future: 12,
            },
            guest_demographics: {
              pii_masked: true,
              business_date: "2099-12-21",
              date_from: "2099-11-28",
              date_to: "2099-12-15",
              daily: [
                {
                  date: "2099-11-29",
                  guests: 4,
                  room_stays: 5,
                  gender: { female: 2, male: 2, unknown: 0, corrected_from_title: 1 },
                  ages: { "13-17": 0, "18-24": 1, "25-34": 2, "35-44": 1, "45-54": 0, "55-64": 0, "65+": 0 },
                  age_known: 4,
                  age_unknown: 0,
                  cities: { Serang: 2, Jakarta: 2 },
                  city_known: 4,
                  city_unknown: 0,
                  provinces: { Banten: 2, "DKI Jakarta": 2 },
                  province_known: 4,
                  province_unknown: 0,
                  nationalities: { Indonesia: 4 },
                  nationality_known: 4,
                  nationality_unknown: 0,
                },
                {
                  date: "2099-12-10",
                  guests: 6,
                  room_stays: 7,
                  gender: { female: 3, male: 3, unknown: 0, corrected_from_title: 0 },
                  ages: { "13-17": 0, "18-24": 0, "25-34": 3, "35-44": 2, "45-54": 1, "55-64": 0, "65+": 0 },
                  age_known: 6,
                  age_unknown: 0,
                  cities: { Tangerang: 4, Cilegon: 2 },
                  city_known: 6,
                  city_unknown: 0,
                  provinces: { Banten: 6 },
                  province_known: 6,
                  province_unknown: 0,
                  nationalities: { Indonesia: 5, China: 1 },
                  nationality_known: 6,
                  nationality_unknown: 0,
                },
              ],
            },
          },
        },
      });

      const res1 = await ingestVhpCloudPayload(payload1, propertyId, db);
      assert.equal(res1.ok, true);
      if (res1.ok) {
        assert.equal(res1.demographicsChanged, true);
        assert.equal(res1.counts.demographicsDays, 2);
        assert.equal(res1.counts.demographicsGuests, 10);
      }

      // Kirim ulang identik -> demographicsChanged harus false (idempoten, tidak menaikkan version CompetitorFact)
      const beforeFacts = await db.competitorFact.findMany({
        where: { section: VHP_DEMOGRAPHICS_SECTION, key: { in: TEST_KEYS } },
        select: { key: true, version: true },
        orderBy: { key: "asc" },
      });
      assert.equal(beforeFacts.length, 2);
      assert.deepEqual(
        beforeFacts.map((f) => f.version),
        [1, 1],
      );

      const res2 = await ingestVhpCloudPayload(payload1, propertyId, db);
      assert.equal(res2.ok, true);
      if (res2.ok) {
        assert.equal(res2.demographicsChanged, false);
      }
      const afterFacts = await db.competitorFact.findMany({
        where: { section: VHP_DEMOGRAPHICS_SECTION, key: { in: TEST_KEYS } },
        select: { key: true, version: true },
        orderBy: { key: "asc" },
      });
      assert.deepEqual(afterFacts, beforeFacts);

      // Baca lintas bulan dan baca khusus Desember 2099
      const crossMonth = await loadVhpResortDemographics("2099-11-01", "2099-12-31", db);
      assert.equal(crossMonth.hasData, true);
      assert.equal(crossMonth.totalGuests, 10);
      assert.equal(crossMonth.totalRoomStays, 12);

      const decOnly = await loadVhpResortDemographics("2099-12-01", "2099-12-31", db);
      assert.equal(decOnly.totalGuests, 6);
      assert.equal(decOnly.cities[0]?.label, "Tangerang");
      assert.equal(decOnly.nationalities.find((n) => n.label === "China")?.count, 1);

      // Kirim update parsial hanya untuk 2099-12-12..2099-12-15 -> 2099-12-10 harus TETAP terjaga!
      const payload3 = vhpCloudIngestPayloadSchema.parse({
        ...payload1,
        streams: {
          occupancy: {
            ...payload1.streams.occupancy,
            guest_demographics: {
              pii_masked: true,
              business_date: "2099-12-21",
              date_from: "2099-12-12",
              date_to: "2099-12-15",
              daily: [
                {
                  date: "2099-12-14",
                  guests: 2,
                  room_stays: 2,
                  gender: { female: 1, male: 1, unknown: 0, corrected_from_title: 0 },
                  ages: { "13-17": 0, "18-24": 0, "25-34": 1, "35-44": 1, "45-54": 0, "55-64": 0, "65+": 0 },
                  age_known: 2,
                  age_unknown: 0,
                  cities: { Bandung: 2 },
                  city_known: 2,
                  city_unknown: 0,
                  provinces: { "Jawa Barat": 2 },
                  province_known: 2,
                  province_unknown: 0,
                  nationalities: { Indonesia: 2 },
                  nationality_known: 2,
                  nationality_unknown: 0,
                },
              ],
            },
          },
        },
      });

      const res3 = await ingestVhpCloudPayload(payload3, propertyId, db);
      assert.equal(res3.ok, true);
      if (res3.ok) {
        assert.equal(res3.demographicsChanged, true);
      }

      const decMerged = await loadVhpResortDemographics("2099-12-01", "2099-12-31", db);
      assert.equal(decMerged.totalGuests, 8);
      assert.equal(decMerged.daysWithData, 2);
      assert.ok(decMerged.cities.some((c) => c.label === "Tangerang" && c.count === 4));
      assert.ok(decMerged.cities.some((c) => c.label === "Bandung" && c.count === 2));

      // Kirim occupancy tanpa guest_demographics -> metadata demographics_* di sync_state tetap terpelihara
      const occOnlyPayload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        period_start: "2099-12-01",
        period_end: "2099-12-20",
        business_date: "2099-12-21",
        streams: {
          occupancy: {
            pii_masked: true,
            business_date: "2099-12-21",
            summary: {
              total_rooms_registered: 80,
              sleeping_rooms: 61,
              room_categories: 8,
              active_reservations: 21,
              in_house: 9,
              reserved_future: 12,
            },
          },
        },
      });
      const resOccOnly = await ingestVhpCloudPayload(occOnlyPayload, propertyId, db);
      assert.equal(resOccOnly.ok, true);
      const occStateAfter = await db.$queryRaw<{ summary: Record<string, unknown> }[]>`
        SELECT summary FROM public.vhp_cloud_sync_state
        WHERE property_id = ${propertyId}::uuid AND stream = 'occupancy'
      `;
      assert.equal(occStateAfter[0]?.summary?.demographics_date_from, "2099-11-28");
      assert.equal(occStateAfter[0]?.summary?.demographics_date_to, "2099-12-15");
      assert.equal(occStateAfter[0]?.summary?.demographics_days, 1);
      assert.equal(occStateAfter[0]?.summary?.demographics_guests, 2);

      // Dry-run harus tetap melaporkan counts.demographicsDays & demographicsGuests tanpa menulis ke DB
      const dryPayload = vhpCloudIngestPayloadSchema.parse({
        ...payload1,
        dry_run: true,
      });
      const resDry = await ingestVhpCloudPayload(dryPayload, propertyId, db);
      assert.equal(resDry.ok, true);
      if (resDry.ok) {
        assert.equal(resDry.dryRun, true);
        assert.equal(resDry.counts.demographicsDays, 2);
        assert.equal(resDry.counts.demographicsGuests, 10);
      }

      // Simulasikan balapan P2002 saat dua worker membuat bulan baru secara bersamaan -> wajib HTTP 409 OCC, bukan 500
      const baseOcc = payload1.streams.occupancy;
      assert.ok(baseOcc?.guest_demographics?.daily[0]);
      const racePayload = vhpCloudIngestPayloadSchema.parse({
        ...payload1,
        streams: {
          occupancy: {
            ...baseOcc,
            guest_demographics: {
              ...baseOcc.guest_demographics,
              date_from: "2099-10-01",
              date_to: "2099-10-10",
              daily: [
                {
                  ...baseOcc.guest_demographics.daily[0],
                  date: "2099-10-05",
                },
              ],
            },
          },
        },
      });
      const fakeP2002Client = new Proxy(db, {
        get(target, prop, receiver) {
          if (prop === "$transaction") {
            return async <T>(fn: (tx: unknown) => Promise<T>, opts?: unknown): Promise<T> =>
              target.$transaction(async (realTx) => {
                const wrappedTx = new Proxy(realTx, {
                  get(txTarget, txProp, txReceiver) {
                    if (txProp === "competitorFact") {
                      return {
                        ...txTarget.competitorFact,
                        findUnique: async () => null,
                        create: async () => {
                          throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
                        },
                      };
                    }
                    return Reflect.get(txTarget, txProp, txReceiver);
                  },
                });
                return fn(wrappedTx);
              }, opts as Parameters<typeof target.$transaction>[1]);
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const resRace = await ingestVhpCloudPayload(racePayload, propertyId, fakeP2002Client);
      assert.equal(resRace.ok, false);
      if (!resRace.ok) {
        assert.equal(resRace.status, 409);
        assert.match(resRace.error, /OCC Conflict/i);
      }
    } finally {
      // Pulihkan vhp_cloud_sync_state agar tidak meninggalkan tanggal 2099 di DB lokal
      await db.$executeRaw`
        DELETE FROM public.vhp_cloud_sync_state
        WHERE property_id = ${propertyId}::uuid AND stream IN ('all', 'occupancy')
      `;
      for (const r of prevSyncRows) {
        await db.$executeRaw`
          INSERT INTO public.vhp_cloud_sync_state (
            property_id, stream, source, status, business_date, period_start, period_end,
            content_hash, summary, version
          )
          VALUES (
            ${propertyId}::uuid,
            ${r.stream},
            'vhp_cloud_readonly',
            ${r.status},
            ${r.business_date}::date,
            ${r.period_start}::date,
            ${r.period_end}::date,
            ${r.content_hash},
            ${JSON.stringify(r.summary ?? {})}::jsonb,
            ${r.version}
          )
        `;
      }
      await db.competitorFact.deleteMany({
        where: { section: VHP_DEMOGRAPHICS_SECTION, key: { in: TEST_KEYS } },
      });
    }
  });
});
