import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db } from "../../src/lib/db";
import { getVhpCloudSyncOverview, ingestVhpCloudPayload } from "../../src/lib/vhp-cloud/ingest";
import { vhpCloudIngestPayloadSchema, type VhpCloudIngestPayloadInput } from "../../src/lib/vhp-cloud/schema";

after(() => db.$disconnect());

async function hasVhpOperationalTables(): Promise<boolean> {
  const rows = await db.$queryRaw<{ sync_tbl: string | null; prop_tbl: string | null }[]>`
    SELECT to_regclass('public.vhp_cloud_sync_state')::text AS sync_tbl,
           to_regclass('public.properties')::text AS prop_tbl
  `;
  return Boolean(rows[0]?.sync_tbl && rows[0]?.prop_tbl);
}

test("ingestVhpCloudPayload: idempoten, OCC 409, preservasi riwayat bulan lalu & pembelian Des saat receiving kosong", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP (supabase/migrations) tidak terpasang di DB uji Prisma-only.");
    return;
  }

  const code = `TEST-VHP-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code)
    VALUES ('__test_vhp_cloud_ingest__', ${code})
    RETURNING id::text AS id
  `;
  const propertyId = created[0].id;

  try {
    // 1. Seed simulasi data historis Oktober + pembelian manual 1-2 Des + meeting manual dengan inventory
    const octMeeting = await db.$queryRaw<{ id: string }[]>`
      INSERT INTO public.weekly_meetings (
        property_id, meeting_date, period_start, period_end, title,
        revenue_filename, purchase_filename, inventory_filename, revenue_source,
        total_revenue, total_purchase, total_inventory, purchase_to_revenue_pct, inventory_to_revenue_ratio
      )
      VALUES (
        ${propertyId}::uuid, '2026-10-31'::date, '2026-10-01'::date, '2026-10-31'::date, 'Manual Oktober',
        'fo_okt.txt', 'pur_okt.txt', '(Belum diunggah)', 'fo',
        861200000, 321700000, 0, 37.35, 0
      )
      RETURNING id::text AS id
    `;
    await db.$executeRaw`
      INSERT INTO public.weekly_sales_lines (property_id, meeting_id, sale_date, outlet_name, art_no, description, qty, sales_amount, coupon_amount, source)
      VALUES (${propertyId}::uuid, ${octMeeting[0].id}::uuid, '2026-10-15'::date, 'Front Office', '100', 'Lodging', 1, 5000000, 0, 'fo')
    `;

    const decManual = await db.$queryRaw<{ id: string }[]>`
      INSERT INTO public.weekly_meetings (
        property_id, meeting_date, period_start, period_end, title,
        revenue_filename, purchase_filename, inventory_filename, revenue_source,
        total_revenue, total_purchase, total_inventory, purchase_to_revenue_pct, inventory_to_revenue_ratio
      )
      VALUES (
        ${propertyId}::uuid, '2026-12-02'::date, '2026-12-01'::date, '2026-12-02'::date, 'Manual Des 1-2',
        'fo_des2.txt', 'pur_des2.txt', '(Belum diunggah)', 'fo',
        58423987, 29141414, 0, 49.88, 0
      )
      RETURNING id::text AS id
    `;
    await db.$executeRaw`
      INSERT INTO public.weekly_purchase_lines (property_id, meeting_id, receive_date, supplier_name, art_no, description, unit, qty, amount)
      VALUES (${propertyId}::uuid, ${decManual[0].id}::uuid, '2026-12-02'::date, 'CASH ANYER', '001100005', 'Ayam Fillet', 'Kg', 10, 29141414)
    `;

    // 2. Ingest pertama periode Nov 1-30
    const novPayload: VhpCloudIngestPayloadInput = {
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T02:00:00Z",
      streams: {
        fo_turnover: {
          report_date: "2026-11-30",
          grand_total_turnover: { day_net: 7_682_101, day_gross: 9_295_343, mtd_net: 835_418_895, mtd_gross: 1_010_856_863 },
          departments_turnover: [
            {
              dept_no: 0,
              name: "Front Office",
              day_net: 4_000_000,
              day_gross: 4_840_000,
              mtd_net: 274_356_200,
              mtd_gross: 331_971_003,
              articles: [{ art_no: 100, description: "Lodging", day_net: 4_000_000, day_gross: 4_840_000, mtd_net: 274_356_200, mtd_gross: 331_971_003 }],
            },
            {
              dept_no: 3,
              name: "d'Bar Karaoke & DBC",
              day_net: 3_682_101,
              day_gross: 4_455_343,
              mtd_net: 561_062_695,
              mtd_gross: 678_885_860,
              articles: [{ art_no: 11, description: "Beverage", day_net: 3_682_101, day_gross: 4_455_343, mtd_net: 561_062_695, mtd_gross: 678_885_860 }],
            },
          ],
        },
        pos_journal: {
          date_from: "2026-11-01",
          date_to: "2026-11-30",
          items: [
            { tx_date: "2026-11-14", dept_no: 3, department: "d'Bar Karaoke & DBC", bill_no: "66101", art_no: "6805", qty: 2, description: "CR 12 PACKAGE", amount: 8_784_000, category: "Beverage" },
            { tx_date: "2026-11-14", dept_no: 3, department: "d'Bar Karaoke & DBC", bill_no: "66101", art_no: "0", qty: 1, description: "To Table 2", amount: -1_000_000 },
          ],
          cancellations: [],
        },
        fo_journal: {
          date_from: "2026-11-01",
          date_to: "2026-11-30",
          items: [
            { tx_date: "2026-11-14", dept_no: 0, department: "Front Office", room_no: "101", bill_no: "79172", art_no: "100", qty: 1, description: "Lodging (Room Revenue)", amount: 1_500_000, segment: "FIT-TA" },
          ],
          cancellations: [],
        },
        receiving: {
          date_from: "2026-11-01",
          date_to: "2026-11-30",
          summary: { reconciled: true, total_debit: 327_206_182, total_credit: 327_206_182, line_count: 1, journal_count: 1 },
          items: [
            { receive_date: "2026-11-10", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", qty: 100, value: 327_206_182, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
            { receive_date: "2026-11-10", art_no: "FA-152", description: "Asset AC", unit: "UNIT", qty: 1, value: 5_000_000, supplier_name: "CASH ANYER", rcv_kind: "FIXED_ASSET" },
          ],
        },
        occupancy: {
          pii_masked: true,
          business_date: "2026-12-06",
          summary: {
            total_rooms_registered: 80,
            sleeping_rooms: 69,
            room_categories: 11,
            active_reservations: 77,
            in_house: 34,
            reserved_future: 43,
          },
        },
      },
    };
    const parsedNov = vhpCloudIngestPayloadSchema.parse(novPayload);

    const first = await ingestVhpCloudPayload(parsedNov, propertyId, db);
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.version, 1);
    assert.equal(first.idempotentHit, false);
    assert.equal(first.counts.excludedFixedAssets, 1);

    // 3. Ingest ulang payload identik -> idempoten (0 duplikasi baris, versi naik ke 2)
    const second = await ingestVhpCloudPayload(parsedNov, propertyId, db);
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.idempotentHit, true);
    assert.equal(second.version, 2);

    const salesCount = await db.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.weekly_sales_lines
      WHERE property_id = ${propertyId}::uuid AND sale_date >= '2026-11-01'::date
    `;
    assert.equal(salesCount[0].c, 2, "idempotent resync tidak boleh menggandakan baris penjualan");

    // 4. Uji smart-pulse (occupancy berubah + receiving sama) -> tidak membuat meeting baru & tidak menduplikasi baris pembelian
    const pulsePayload: VhpCloudIngestPayloadInput = {
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T02:05:00Z",
      streams: {
        receiving: novPayload.streams.receiving,
        occupancy: {
          pii_masked: true,
          business_date: "2026-12-06",
          summary: {
            total_rooms_registered: 80,
            sleeping_rooms: 69,
            room_categories: 11,
            active_reservations: 79,
            in_house: 36,
            reserved_future: 43,
          },
        },
      },
    };
    const pulseRes = await ingestVhpCloudPayload(vhpCloudIngestPayloadSchema.parse(pulsePayload), propertyId, db);
    assert.equal(pulseRes.ok, true);
    if (!pulseRes.ok) return;
    assert.equal(pulseRes.meetingId, null, "smart-pulse dengan receiving identik tidak boleh membuat meeting duplikat");
    assert.equal(pulseRes.version, 3);

    // 5. Uji OCC Conflict (409) saat expected_version basi
    const stale = await ingestVhpCloudPayload({ ...parsedNov, expected_version: 1 }, propertyId, db);
    assert.equal(stale.ok, false);
    if (!stale.ok) {
      assert.equal(stale.status, 409);
      assert.equal(stale.currentVersion, 3);
    }

    // 6. Ingest Des 1-4 dengan receiving kosong (belum RCV To GL) -> pembelian manual 1-2 Des Rp 29.141.414 WAJIB UTUH!
    const decPayload: VhpCloudIngestPayloadInput = {
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-12-01",
      period_end: "2026-12-04",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T02:10:00Z",
      expected_version: 3,
      streams: {
        fo_turnover: {
          report_date: "2026-12-04",
          grand_total_turnover: { day_net: 15_000_000, day_gross: 18_150_000, mtd_net: 86_172_199, mtd_gross: 104_268_361 },
          departments_turnover: [
            { dept_no: 0, name: "Front Office", day_net: 15_000_000, day_gross: 18_150_000, mtd_net: 86_172_199, mtd_gross: 104_268_361 },
          ],
        },
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-04",
          items: [],
        },
      },
    };
    const decRes = await ingestVhpCloudPayload(vhpCloudIngestPayloadSchema.parse(decPayload), propertyId, db);
    assert.equal(decRes.ok, true);
    if (!decRes.ok) return;
    assert.equal(decRes.version, 4);

    // Pastikan data Oktober & pembelian manual 1-2 Des tetap utuh 100%
    const octLines = await db.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.weekly_sales_lines
      WHERE property_id = ${propertyId}::uuid AND sale_date < '2026-11-01'::date
    `;
    assert.equal(octLines[0].c, 1, "riwayat manual Oktober wajib utuh");

    const decPurchases = await db.$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(amount), 0)::text AS total FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid AND receive_date >= '2026-12-01'::date
    `;
    assert.equal(Number(decPurchases[0].total), 29_141_414, "pembelian 1-2 Des wajib tidak terhapus saat RCV To GL Des masih 0 baris");

    // 7. Cek status overview (GET)
    const overview = await getVhpCloudSyncOverview(propertyId, db);
    assert.equal(overview.status, "ok");
    assert.equal(overview.version, 4);
    assert.equal(overview.businessDate, "2026-12-06");
    assert.ok(overview.streams["occupancy"], "stream occupancy tersimpan di status overview");
  } finally {
    await db.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
  }
});
