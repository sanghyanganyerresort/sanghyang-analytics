import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db } from "../../src/lib/db";
import { buildHkVhpRoomDayFromLiveOccupancy } from "../../src/lib/sheets/hk-room-setup-compare";
import { getVhpCloudSyncOverview, ingestVhpCloudPayload, toIsoTimestamp } from "../../src/lib/vhp-cloud/ingest";
import { loadVhpDeepSummaryForGraph } from "../../src/lib/knowledge-graph/vhp-deep-loader";
import { assembleGraph, type GraphInput } from "../../src/lib/knowledge-graph/assemble";
import { liveRoomDaySchema, vhpCloudIngestPayloadSchema, type VhpCloudIngestPayloadInput } from "../../src/lib/vhp-cloud/schema";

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

    // 3b. Regresi: smart-pulse bulan berjalan tepat setelah full sync dengan receiving & occupancy IDENTIK
    //     wajib mengembalikan idempotentHit=true & tidak memajukan last_changed_at meski subset stream berbeda (2 vs 5).
    const changedBeforeUnchangedPulse = (
      await db.$queryRaw<{ last_changed_at: Date | null }[]>`
        SELECT last_changed_at FROM public.vhp_cloud_sync_state WHERE property_id = ${propertyId}::uuid AND stream = 'all'
      `
    )[0]?.last_changed_at?.toISOString();
    const unchangedPulsePayload: VhpCloudIngestPayloadInput = {
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T02:02:00Z",
      streams: {
        receiving: novPayload.streams.receiving,
        occupancy: novPayload.streams.occupancy,
      },
    };
    const unchangedPulseRes = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse(unchangedPulsePayload),
      propertyId,
      db,
    );
    assert.equal(unchangedPulseRes.ok, true);
    if (!unchangedPulseRes.ok) return;
    assert.equal(unchangedPulseRes.meetingId, null, "smart-pulse identik pasca full sync wajib 0 mutasi meeting");
    assert.equal(
      unchangedPulseRes.idempotentHit,
      true,
      "smart-pulse dengan receiving & occupancy identik pasca full sync wajib idempotentHit=true (0 invalidasi cache)",
    );
    const changedAfterUnchangedPulse = (
      await db.$queryRaw<{ last_changed_at: Date | null }[]>`
        SELECT last_changed_at FROM public.vhp_cloud_sync_state WHERE property_id = ${propertyId}::uuid AND stream = 'all'
      `
    )[0]?.last_changed_at?.toISOString();
    assert.equal(
      changedAfterUnchangedPulse,
      changedBeforeUnchangedPulse,
      "smart-pulse identik tidak boleh memajukan last_changed_at",
    );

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
    assert.equal(pulseRes.idempotentHit, false, "smart-pulse saat occupancy berubah wajib idempotentHit=false");
    assert.equal(pulseRes.version, 4);

    // 5. Uji OCC Conflict (409) saat expected_version basi
    const stale = await ingestVhpCloudPayload({ ...parsedNov, expected_version: 1 }, propertyId, db);
    assert.equal(stale.ok, false);
    if (!stale.ok) {
      assert.equal(stale.status, 409);
      assert.equal(stale.currentVersion, 4);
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
      expected_version: 4,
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
    assert.equal(decRes.version, 5);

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

    // 7. Cek status overview (GET) + verifikasi format timestamp ketat ISO-8601 (aman di Safari/WebKit)
    const overview = await getVhpCloudSyncOverview(propertyId, db);
    assert.equal(overview.status, "ok");
    assert.equal(overview.version, 5);
    assert.equal(overview.businessDate, "2026-12-06");
    assert.ok(overview.streams["occupancy"], "stream occupancy tersimpan di status overview");
    assert.match(overview.lastSyncedAt ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    // 8. Regresi Bug 2 (CASCADE protection): receiving parsial (hanya 4 Des) saat ada manual provisional 1-2 Des
    //    tidak boleh menghapus weekly_purchase_lines 2 Des (Rp 29.141.414) lewat ON DELETE CASCADE.
    await db.$executeRaw`
      UPDATE public.weekly_meetings
      SET revenue_exported_at = '2026-12-02T10:00:00+07:00'::timestamptz,
          purchase_exported_at = '2026-12-02T10:00:00+07:00'::timestamptz,
          revenue_open_day = true
      WHERE id = ${decManual[0].id}::uuid
    `;
    const decPartialRcv = vhpCloudIngestPayloadSchema.parse({
      ...decPayload,
      expected_version: decRes.version,
      fetched_at: "2026-12-06T02:20:00Z",
      streams: {
        fo_turnover: decPayload.streams.fo_turnover,
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-04",
          items: [
            { receive_date: "2026-12-04", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", qty: 1, value: 5_000_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
          ],
        },
      },
    });
    const partialRes = await ingestVhpCloudPayload(decPartialRcv, propertyId, db);
    assert.equal(partialRes.ok, true);
    if (!partialRes.ok) return;
    assert.equal(partialRes.version, decRes.version + 1);

    const dec2Surviving = await db.$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(amount), 0)::text AS total FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid AND receive_date = '2026-12-02'::date
    `;
    assert.equal(Number(dec2Surviving[0].total), 29_141_414, "pembelian 2 Des wajib bertahan dari ON DELETE CASCADE");

    const decAllPurchases = await db.$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(amount), 0)::text AS total FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid AND receive_date >= '2026-12-01'::date
    `;
    assert.equal(Number(decAllPurchases[0].total), 34_141_414, "total pembelian Des = manual 2 Des + GL 4 Des");

    // 9. Regresi Bug 3 (Monotonic sync state): backfill historis Nov sesudah Des tidak memundurkan periodEnd
    const novBackfill = vhpCloudIngestPayloadSchema.parse({
      ...novPayload,
      expected_version: partialRes.version,
      fetched_at: "2026-12-06T02:30:00Z",
    });
    const backfillRes = await ingestVhpCloudPayload(novBackfill, propertyId, db);
    assert.equal(backfillRes.ok, true);
    const ovAfterBackfill = await getVhpCloudSyncOverview(propertyId, db);
    assert.equal(ovAfterBackfill.periodEnd, "2026-12-04", "backfill Nov tidak boleh memundurkan overview periodEnd");
    assert.equal(ovAfterBackfill.streams["fo-turnover"]?.periodEnd, "2026-12-04", "backfill Nov tidak boleh memundurkan fo-turnover periodEnd");

    // 10. Regresi Bug 4 (smart_pulse in-place update): pembaruan receiving via smart-pulse tidak melahirkan meeting 0-revenue
    const decPulseRcv = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: ovAfterBackfill.version,
      period_start: "2026-12-01",
      period_end: "2026-12-04",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T02:45:00Z",
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-04",
          items: [
            { receive_date: "2026-12-04", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", qty: 1, value: 7_500_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
          ],
        },
        occupancy: {
          pii_masked: true,
          business_date: "2026-12-06",
          summary: { total_rooms_registered: 80, sleeping_rooms: 61, room_categories: 8, active_reservations: 103, in_house: 52, reserved_future: 51 },
        },
      },
    });
    const pulseRcvRes = await ingestVhpCloudPayload(decPulseRcv, propertyId, db);
    assert.equal(pulseRcvRes.ok, true);
    const decVhpMeetings = await db.$queryRaw<{ total_revenue: string; total_purchase: string }[]>`
      SELECT total_revenue::text, total_purchase::text
      FROM public.weekly_meetings
      WHERE property_id = ${propertyId}::uuid
        AND period_start = '2026-12-01'::date
        AND period_end = '2026-12-04'::date
    `;
    assert.equal(decVhpMeetings.length, 1, "smart-pulse receiving wajib memperbarui meeting in-place tanpa baris duplikat");
    assert.equal(Number(decVhpMeetings[0].total_revenue), 104_268_361, "total_revenue tidak boleh tertimpa menjadi 0");
    assert.equal(Number(decVhpMeetings[0].total_purchase), 7_500_000, "total_purchase wajib diperbarui");

    // 11. Regresi: smart-pulse in-place receiving wajib menghapus baris lama milik meeting VHP yang tanggalnya dibatalkan di GL,
    //     sambil tetap melindungi baris manual (2 Des = Rp 29.141.414) milik meeting lain.
    const decTwoDaysRcv = vhpCloudIngestPayloadSchema.parse({
      ...decPulseRcv,
      expected_version: pulseRcvRes.ok ? pulseRcvRes.version : undefined,
      fetched_at: "2026-12-06T02:50:00Z",
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-04",
          items: [
            { receive_date: "2026-12-03", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", qty: 1, value: 3_000_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
            { receive_date: "2026-12-04", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", qty: 1, value: 7_500_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
          ],
        },
        occupancy: decPulseRcv.streams.occupancy,
      },
    });
    const twoDaysRes = await ingestVhpCloudPayload(decTwoDaysRcv, propertyId, db);
    assert.equal(twoDaysRes.ok, true);
    if (!twoDaysRes.ok) return;

    const decVoidedDay3Rcv = vhpCloudIngestPayloadSchema.parse({
      ...decPulseRcv,
      expected_version: twoDaysRes.version,
      fetched_at: "2026-12-06T02:55:00Z",
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-04",
          items: [
            { receive_date: "2026-12-04", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", qty: 1, value: 7_500_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
          ],
        },
        occupancy: decPulseRcv.streams.occupancy,
      },
    });
    const voidedRes = await ingestVhpCloudPayload(decVoidedDay3Rcv, propertyId, db);
    assert.equal(voidedRes.ok, true);
    if (!voidedRes.ok) return;
    const dec3Orphan = await db.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid AND receive_date = '2026-12-03'::date
    `;
    assert.equal(dec3Orphan[0].c, 0, "baris 3 Des milik meeting VHP yang dibatalkan di GL tidak boleh tertinggal sebagai yatim");
    const dec2StillSafe = await db.$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(amount), 0)::text AS total FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid AND receive_date = '2026-12-02'::date
    `;
    assert.equal(Number(dec2StillSafe[0].total), 29_141_414, "pembelian manual 2 Des milik meeting manual tetap utuh");

    // 12. Regresi: peringatan pada stream receiving (reconciled=false) tidak boleh meracuni status fo-turnover/occupancy menjadi partial,
    //     dan pulse occupancy-only dengan period_end lebih maju tidak boleh memalsukan latest_audit_date.
    const mixedWarnPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: voidedRes.version,
      period_start: "2026-12-01",
      period_end: "2026-12-04",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T03:00:00Z",
      streams: {
        fo_turnover: decPayload.streams.fo_turnover,
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-04",
          summary: { reconciled: false, total_debit: 100, total_credit: 90 },
          items: [],
        },
        occupancy: decPulseRcv.streams.occupancy,
      },
    });
    const mixedWarnRes = await ingestVhpCloudPayload(mixedWarnPayload, propertyId, db);
    assert.equal(mixedWarnRes.ok, true);
    if (!mixedWarnRes.ok) return;
    const ovWarn = await getVhpCloudSyncOverview(propertyId, db);
    assert.equal(ovWarn.status, "partial", "status agregat 'all' wajib partial saat receiving belum seimbang");
    assert.equal(ovWarn.streams["receiving"]?.status, "partial", "stream receiving wajib partial");
    assert.equal(ovWarn.streams["fo-turnover"]?.status, "ok", "stream fo-turnover yang bersih tidak boleh diracuni jadi partial");
    assert.equal(ovWarn.streams["occupancy"]?.status, "ok", "stream occupancy yang bersih tidak boleh diracuni jadi partial");

    const allRowAfterEmptyRcv = await db.$queryRaw<{ summary: Record<string, unknown> }[]>`
      SELECT summary FROM public.vhp_cloud_sync_state WHERE property_id = ${propertyId}::uuid AND stream = 'all'
    `;
    assert.equal(
      allRowAfterEmptyRcv[0].summary.receiving_hash,
      null,
      "receiving_hash wajib null saat stream receiving dikirim kosong pada periode aktif (tidak mewarisi hash lama)",
    );

    const occOnlyFutureEnd = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: mixedWarnRes.version,
      period_start: "2026-12-01",
      period_end: "2026-12-05",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T03:05:00Z",
      streams: {
        occupancy: decPulseRcv.streams.occupancy,
      },
    });
    const occOnlyRes = await ingestVhpCloudPayload(occOnlyFutureEnd, propertyId, db);
    assert.equal(occOnlyRes.ok, true);
    const allRowAfterOcc = await db.$queryRaw<{ summary: Record<string, unknown> }[]>`
      SELECT summary FROM public.vhp_cloud_sync_state WHERE property_id = ${propertyId}::uuid AND stream = 'all'
    `;
    assert.equal(
      allRowAfterOcc[0].summary.latest_audit_date,
      "2026-12-04",
      "pulse occupancy-only tanpa fo_turnover tidak boleh memajukan latest_audit_date ke 2026-12-05",
    );

    // 13. Regresi Bug 3a (daily weekly_meetings bloat): saat Night Audit maju ke hari berikutnya (Des 1-4 -> Des 1-5)
    //     dengan kedua sesi tutup hari (printed > period_end, revenue_open_day = false), sesi VHP Cloud lebih pendek
    //     wajib digantikan bersih agar tidak menumpuk 30 baris/bulan, sementara unggahan manual 1-2 Des tetap utuh.
    const decDay5Payload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: occOnlyRes.ok ? occOnlyRes.version : undefined,
      period_start: "2026-12-01",
      period_end: "2026-12-05",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T03:10:00Z",
      streams: {
        fo_turnover: {
          report_date: "2026-12-05",
          grand_total_turnover: { day_net: 20_000_000, day_gross: 24_200_000, mtd_net: 106_172_199, mtd_gross: 128_468_361 },
          departments_turnover: [
            { dept_no: 0, name: "Front Office", day_net: 20_000_000, day_gross: 24_200_000, mtd_net: 106_172_199, mtd_gross: 128_468_361 },
          ],
        },
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-05",
          items: [
            { receive_date: "2026-12-05", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", qty: 1, value: 9_000_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
          ],
        },
      },
    });
    const decDay5Res = await ingestVhpCloudPayload(decDay5Payload, propertyId, db);
    assert.equal(decDay5Res.ok, true);
    if (!decDay5Res.ok) return;

    const decVhpRowsAfterDay5 = await db.$queryRaw<{ period_end: string }[]>`
      SELECT period_end::text
      FROM public.weekly_meetings
      WHERE property_id = ${propertyId}::uuid
        AND period_start = '2026-12-01'::date
        AND revenue_filename LIKE 'vhp_cloud_readonly:%'
    `;
    assert.equal(
      decVhpRowsAfterDay5.length,
      1,
      "hanya boleh ada 1 baris weekly_meetings VHP Cloud aktif per bulan (sesi Des 1-4 wajib terbersihkan)",
    );
    assert.equal(decVhpRowsAfterDay5[0].period_end.slice(0, 10), "2026-12-05");

    // Regresi Bug 3b (ghost voided purchase date pada full chunk): saat Des 1-5 menggantikan Des 1-4 dan
    // tanggal 4 Des sebelumnya sudah dibatalkan di GL (hanya 5 Des tersisa), baris 4 Des milik sesi VHP lama
    // wajib terhapus bersih, sementara baris manual 2 Des (Rp 29.141.414) wajib tetap terlindungi.
    const dec4Ghost = await db.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid AND receive_date = '2026-12-04'::date
    `;
    assert.equal(dec4Ghost[0].c, 0, "baris 4 Des yang hilang di full chunk receiving baru tidak boleh tertinggal sebagai data hantu");

    const dec2Protected = await db.$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(amount), 0)::text AS total FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid AND receive_date = '2026-12-02'::date
    `;
    assert.equal(Number(dec2Protected[0].total), 29_141_414, "baris pembelian manual 2 Des wajib tetap utuh");

    // 14. Regresi Bug 4 (receiving-only backfill bulan lalu pada masa tenggang awal bulan):
    //     harus memperbarui meeting Nov 1-30 in-place tanpa memundurkan periodEnd Des 1-5.
    const novGraceRcv = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: decDay5Res.version,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T03:15:00Z",
      streams: {
        receiving: {
          date_from: "2026-11-01",
          date_to: "2026-11-30",
          summary: { reconciled: true, total_debit: 330_000_000, total_credit: 330_000_000, line_count: 1, journal_count: 1 },
          items: [
            { receive_date: "2026-11-12", art_no: "1100005", description: "Ayam Fillet Koreksi", unit: "Kg", qty: 100, value: 330_000_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
          ],
        },
      },
    });
    const novGraceRes = await ingestVhpCloudPayload(novGraceRcv, propertyId, db);
    assert.equal(novGraceRes.ok, true);
    if (!novGraceRes.ok) return;
    const novPurSum = await db.$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(amount), 0)::text AS total FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid AND receive_date BETWEEN '2026-11-01'::date AND '2026-11-30'::date
    `;
    assert.equal(Number(novPurSum[0].total), 330_000_000, "backfill receiving bulan lalu wajib memperbarui Nov in-place (termasuk menghapus tanggal 10 Nov yang hilang)");
    const ovAfterNovGrace = await getVhpCloudSyncOverview(propertyId, db);
    assert.equal(ovAfterNovGrace.periodEnd, "2026-12-05", "backfill receiving Nov tidak boleh memundurkan periodEnd Des");

    // 15. Regresi: smart-pulse bulan berjalan (Des) berikutnya TIDAK boleh menghapus metadata `last_backfill`
    //     pada stream `receiving` maupun `all` agar throttle 6 jam dan idempotensi hash backfill bulan lalu tetap bekerja.
    const decPulseAfterNovGrace = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: novGraceRes.version,
      period_start: "2026-12-01",
      period_end: "2026-12-05",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T03:30:00Z",
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-05",
          items: [
            { receive_date: "2026-12-05", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", qty: 1, value: 9_000_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
          ],
        },
        occupancy: decPulseRcv.streams.occupancy,
      },
    });
    const decPulseAfterRes = await ingestVhpCloudPayload(decPulseAfterNovGrace, propertyId, db);
    assert.equal(decPulseAfterRes.ok, true);
    if (!decPulseAfterRes.ok) return;

    const ovAfterDecPulse = await getVhpCloudSyncOverview(propertyId, db);
    const rcvSummaryAfterPulse = ovAfterDecPulse.streams["receiving"]?.summary as Record<string, unknown> | undefined;
    const preservedRcvBf = rcvSummaryAfterPulse?.last_backfill as Record<string, unknown> | undefined;
    assert.equal(preservedRcvBf?.period_start, "2026-11-01", "smart-pulse Des wajib melestarikan last_backfill.period_start pada stream receiving");
    assert.equal(preservedRcvBf?.period_end, "2026-11-30", "smart-pulse Des wajib melestarikan last_backfill.period_end pada stream receiving");

    const novGraceRepeatRes = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({
        ...novGraceRcv,
        expected_version: decPulseAfterRes.version,
        fetched_at: "2026-12-06T09:30:00Z",
      }),
      propertyId,
      db,
    );
    assert.equal(novGraceRepeatRes.ok, true);
    if (!novGraceRepeatRes.ok) return;
    assert.equal(
      novGraceRepeatRes.meetingId,
      null,
      "backfill receiving Nov identik pasca pulse Des wajib mengenai idempotensi hash (meetingId=null, 0 tulis ulang)",
    );
    assert.equal(
      novGraceRepeatRes.idempotentHit,
      true,
      "backfill receiving bulan lalu yang tidak berubah wajib menandai idempotentHit=true agar cache tidak diinvalidasi sia-sia",
    );

    // 16. Regresi: saat receiving parsial (hanya sampai 3 Des dalam rentang 1..5 Des), summary stream receiving wajib
    //     mencatat max_receive_date = '2026-12-03' dan purchase_filename meeting wajib berakhir di _2026-12-03 (bukan _2026-12-05).
    const decPartialTailPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: novGraceRepeatRes.version,
      period_start: "2026-12-01",
      period_end: "2026-12-05",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T10:00:00Z",
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-05",
          items: [
            { receive_date: "2026-12-03", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", qty: 1, value: 4_000_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
          ],
        },
      },
    });
    const decPartialTailRes = await ingestVhpCloudPayload(decPartialTailPayload, propertyId, db);
    assert.equal(decPartialTailRes.ok, true);
    if (!decPartialTailRes.ok) return;
    const ovPartialTail = await getVhpCloudSyncOverview(propertyId, db);
    const rcvPartialSummary = ovPartialTail.streams["receiving"]?.summary as Record<string, unknown> | undefined;
    assert.equal(rcvPartialSummary?.max_receive_date, "2026-12-03", "summary receiving wajib mencatat max_receive_date aktual (2026-12-03)");
    const decMeetingRow = await db.$queryRaw<{ purchase_filename: string }[]>`
      SELECT purchase_filename FROM public.weekly_meetings
      WHERE property_id = ${propertyId}::uuid
        AND period_start = '2026-12-01'::date
        AND period_end = '2026-12-05'::date
      LIMIT 1
    `;
    assert.equal(
      decMeetingRow[0]?.purchase_filename,
      "vhp_cloud_readonly:receiving:2026-12-01_2026-12-03",
      "purchase_filename wajib merekam tanggal akhir RCV To GL aktual agar celah 4-5 Des tidak tersembunyi",
    );

    // 17. Regresi (tanpa kunci tutup buku di aplikasi): revisi historis fo-turnover + receiving bulan lalu (Nov)
    //     setelah head sudah di bulan baru (Des) wajib memperbarui angka Nov tanpa duplikat, menyimpan fo_fingerprint
    //     + receiving_hash di last_backfill, menjaga periodEnd tetap di Des, serta melestarikan fo_fingerprint saat
    //     receiving-only check bulan lalu berjalan sesudahnya.
    const novPostCloseAdjustment = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: decPartialTailRes.version,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      business_date: "2026-12-15",
      fetched_at: "2026-12-15T08:00:00Z",
      streams: {
        fo_turnover: {
          report_date: "2026-11-30",
          grand_total_turnover: { day_net: 7_682_102, day_gross: 9_295_343, mtd_net: 840_000_000, mtd_gross: 1_016_400_000 },
          departments_turnover: [
            { dept_no: 0, name: "Front Office", day_net: 2_828_961, day_gross: 3_423_043, mtd_net: 278_937_309, mtd_gross: 337_514_140 },
            { dept_no: 3, name: "d'Bar Karaoke & DBC", day_net: 1_462_810, day_gross: 1_770_000, mtd_net: 288_766_109, mtd_gross: 349_407_000 },
            { dept_no: 1, name: "d'Bistro", day_net: 3_390_331, day_gross: 4_102_300, mtd_net: 272_296_582, mtd_gross: 329_478_860 },
          ],
        },
        pos_journal: {
          date_from: "2026-11-01",
          date_to: "2026-11-30",
          items: [
            { tx_date: "2026-11-10", dept_no: 3, department: "d'Bar Karaoke & DBC", bill_no: "66001", art_no: "6805", qty: 1, description: "CR 12 PACKAGE", amount: 4_392_000, category: "Beverage" },
          ],
          cancellations: [],
        },
        fo_journal: {
          date_from: "2026-11-01",
          date_to: "2026-11-30",
          items: [
            { tx_date: "2026-11-10", dept_no: 0, department: "Front Office", room_no: "101", bill_no: "79001", art_no: "100", qty: 1, description: "Lodging (Room Revenue) Penyesuaian", amount: 6_543_137, segment: "FIT-TA" },
          ],
          cancellations: [],
        },
        receiving: {
          date_from: "2026-11-01",
          date_to: "2026-11-30",
          summary: { reconciled: true, total_debit: 335_000_000, total_credit: 335_000_000, line_count: 1, journal_count: 1 },
          items: [
            { receive_date: "2026-11-12", art_no: "1100005", description: "Ayam Fillet Penyesuaian", unit: "Kg", qty: 100, value: 335_000_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY" },
          ],
        },
      },
    });
    const novAdjRes = await ingestVhpCloudPayload(novPostCloseAdjustment, propertyId, db);
    assert.equal(novAdjRes.ok, true);
    if (!novAdjRes.ok) return;
    assert.equal(novAdjRes.idempotentHit, false, "revisi aktual bulan lalu wajib menandai idempotentHit=false");
    assert.ok(novAdjRes.meetingId, "revisi aktual bulan lalu wajib mengembalikan meetingId non-null");

    const novMeetingsAfterAdj = await db.$queryRaw<{ total_revenue: string; total_purchase: string }[]>`
      SELECT total_revenue::text, total_purchase::text
      FROM public.weekly_meetings
      WHERE property_id = ${propertyId}::uuid
        AND period_start = '2026-11-01'::date
        AND period_end = '2026-11-30'::date
    `;
    assert.equal(novMeetingsAfterAdj.length, 1, "revisi bulan lalu tidak boleh menggandakan baris weekly_meetings");
    assert.equal(Number(novMeetingsAfterAdj[0].total_revenue), 1_016_400_000, "revenue bulan lalu wajib mengikuti penyesuaian VHP");
    assert.equal(Number(novMeetingsAfterAdj[0].total_purchase), 335_000_000, "purchase bulan lalu wajib mengikuti penyesuaian VHP");

    const ovAfterAdj = await getVhpCloudSyncOverview(propertyId, db);
    assert.equal(ovAfterAdj.periodEnd, "2026-12-05", "revisi bulan lalu tetap menjaga periodEnd bulan aktif monotonik");
    const foBf = (ovAfterAdj.streams["fo-turnover"]?.summary as Record<string, unknown> | undefined)?.last_backfill as
      | Record<string, unknown>
      | undefined;
    assert.equal(typeof foBf?.fo_fingerprint, "string", "last_backfill fo-turnover wajib menyimpan fo_fingerprint");
    assert.equal((foBf?.fo_fingerprint as string).length, 64);

    // Pemeriksaan receiving-only bulan lalu sesudahnya tidak boleh menghapus fo_fingerprint di last_backfill milik 'all'.
    const novRcvOnlyCheck = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: novAdjRes.version,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      business_date: "2026-12-15",
      fetched_at: "2026-12-15T14:00:00Z",
      streams: {
        receiving: novPostCloseAdjustment.streams.receiving,
      },
    });
    const novRcvCheckRes = await ingestVhpCloudPayload(novRcvOnlyCheck, propertyId, db);
    assert.equal(novRcvCheckRes.ok, true);
    if (!novRcvCheckRes.ok) return;
    assert.equal(novRcvCheckRes.meetingId, null, "receiving identik tetap idempoten (0 tulis operasional)");
    assert.equal(novRcvCheckRes.idempotentHit, true, "receiving identik bulan lalu wajib idempotentHit=true");
    const allRowAfterAdjCheck = await db.$queryRaw<{ summary: Record<string, unknown> }[]>`
      SELECT summary FROM public.vhp_cloud_sync_state WHERE property_id = ${propertyId}::uuid AND stream = 'all'
    `;
    const allBf = allRowAfterAdjCheck[0].summary.last_backfill as Record<string, unknown> | undefined;
    assert.equal(
      allBf?.fo_fingerprint,
      foBf?.fo_fingerprint,
      "receiving-only backfill pada periode sama wajib melestarikan fo_fingerprint di last_backfill",
    );

    // 18. Regresi: backfill historis (Nov) dengan receiving identik + occupancy saat occupancy sudah berada di head Des
    //     tidak mengubah ringkasan aktif occupancy -> wajib idempotentHit=true & tidak menimpa occupancy aktif.
    const occBeforeHist = (await getVhpCloudSyncOverview(propertyId, db)).streams["occupancy"]?.summary;
    const novHistWithOcc = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: novRcvCheckRes.version,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      business_date: "2026-12-15",
      fetched_at: "2026-12-15T14:15:00Z",
      streams: {
        receiving: novPostCloseAdjustment.streams.receiving,
        occupancy: {
          pii_masked: true,
          business_date: "2026-12-15",
          summary: {
            total_rooms_registered: 80,
            sleeping_rooms: 69,
            room_categories: 11,
            active_reservations: 12,
            in_house: 5,
            reserved_future: 7,
          },
        },
      },
    });
    const novHistWithOccRes = await ingestVhpCloudPayload(novHistWithOcc, propertyId, db);
    assert.equal(novHistWithOccRes.ok, true);
    if (!novHistWithOccRes.ok) return;
    assert.equal(novHistWithOccRes.meetingId, null);
    assert.equal(
      novHistWithOccRes.idempotentHit,
      true,
      "backfill historis yang hanya memperbarui last_backfill (tanpa menimpa occupancy aktif) wajib idempotentHit=true",
    );
    const occAfterHist = (await getVhpCloudSyncOverview(propertyId, db)).streams["occupancy"]?.summary;
    assert.equal(
      occAfterHist?.in_house,
      occBeforeHist?.in_house,
      "backfill historis tidak boleh menimpa angka occupancy aktif bulan berjalan",
    );
  } finally {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.allow_sheet_audit_log_admin_delete', 'I_UNDERSTAND_DIRECT_SQL_ONLY', true)",
      );
      await tx.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
    });
  }
});

test("ingestVhpCloudPayload: OCC 409 pada properti baru (expected_version != 1) wajib ROLLBACK 100% tanpa commit parsial", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP (supabase/migrations) tidak terpasang di DB uji Prisma-only.");
    return;
  }

  const code = `TEST-VHP-OCC-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code)
    VALUES ('__test_vhp_occ_rollback__', ${code})
    RETURNING id::text AS id
  `;
  const propertyId = created[0].id;
  try {
    const badVersionPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: 5,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      business_date: "2026-12-06",
      fetched_at: "2026-12-06T02:00:00Z",
      streams: {
        fo_turnover: {
          report_date: "2026-11-30",
          grand_total_turnover: { day_net: 100, day_gross: 121, mtd_net: 1000, mtd_gross: 1210 },
          departments_turnover: [{ dept_no: 0, name: "Front Office", day_net: 100, day_gross: 121, mtd_net: 1000, mtd_gross: 1210 }],
        },
      },
    });
    const res = await ingestVhpCloudPayload(badVersionPayload, propertyId, db);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 409);
      assert.equal(res.currentVersion, 0);
    }

    const [{ c: meetingCount }] = await db.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.weekly_meetings WHERE property_id = ${propertyId}::uuid
    `;
    const [{ c: syncCount }] = await db.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.vhp_cloud_sync_state WHERE property_id = ${propertyId}::uuid
    `;
    assert.equal(meetingCount, 0, "OCC 409 tidak boleh menyisakan baris weekly_meetings");
    assert.equal(syncCount, 0, "OCC 409 tidak boleh menyisakan baris vhp_cloud_sync_state");
  } finally {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.allow_sheet_audit_log_admin_delete', 'I_UNDERSTAND_DIRECT_SQL_ONLY', true)",
      );
      await tx.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
    });
  }
});

test("RLS public.vhp_cloud_sync_state: akun terbatas Data Sheets (devita) melihat 0 baris, akun operasional melihat baris properti, anon ditolak", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP (supabase/migrations) tidak terpasang di DB uji Prisma-only.");
    return;
  }

  const users = await db.$queryRaw<{ id: string; email: string; property_id: string | null }[]>`
    SELECT p.id::text AS id, lower(u.email) AS email, p.property_id::text AS property_id
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE lower(u.email) IN ('devita@sanghyang-analytics.local', 'farras@sanghyang-analytics.local', 'awi@sanghyang-analytics.local')
  `;
  const devita = users.find((u) => u.email === "devita@sanghyang-analytics.local");
  const farras = users.find((u) => u.email === "farras@sanghyang-analytics.local");
  const awi = users.find((u) => u.email === "awi@sanghyang-analytics.local");
  if (!devita?.property_id || !farras?.property_id) {
    t.skip("Akun profil lokal devita/farras belum tersedia di auth.users.");
    return;
  }

  const totalRows = await db.$queryRaw<{ c: number }[]>`
    SELECT count(*)::int AS c FROM public.vhp_cloud_sync_state WHERE property_id = ${farras.property_id}::uuid
  `;
  assert.ok(totalRows[0].c > 0, "DB lokal wajib memiliki minimal 1 baris vhp_cloud_sync_state untuk uji RLS");

  const countAsAuthenticated = async (uid: string): Promise<number> =>
    db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE authenticated`;
      await tx.$executeRaw`SELECT set_config('request.jwt.claim.sub', ${uid}, true)`;
      const rows = await tx.$queryRaw<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.vhp_cloud_sync_state
      `;
      return rows[0].c;
    });

  const devitaVisible = await countAsAuthenticated(devita.id);
  assert.equal(devitaVisible, 0, "devita (DataSheetsOnly) wajib melihat 0 baris vhp_cloud_sync_state melalui RLS");

  const farrasVisible = await countAsAuthenticated(farras.id);
  assert.equal(farrasVisible, totalRows[0].c, "farras (akun operasional) wajib melihat seluruh baris vhp_cloud_sync_state propertinya");

  if (awi?.property_id === farras.property_id) {
    const awiVisible = await countAsAuthenticated(awi.id);
    assert.equal(awiVisible, totalRows[0].c, "awi (akun operasional non-admin) wajib melihat baris vhp_cloud_sync_state propertinya");
  }

  await assert.rejects(
    async () =>
      db.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE anon`;
        await tx.$queryRaw`SELECT count(*)::int AS c FROM public.vhp_cloud_sync_state`;
      }),
    /permission denied|42501/i,
    "peran anon wajib ditolak membaca public.vhp_cloud_sync_state",
  );

  // Sesi authenticated tanpa klaim sub (fail-closed) wajib melihat 0 baris.
  const emptySubVisible = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL ROLE authenticated`;
    await tx.$executeRaw`SELECT set_config('request.jwt.claim.sub', '', true)`;
    const rows = await tx.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.vhp_cloud_sync_state
    `;
    return rows[0].c;
  });
  assert.equal(emptySubVisible, 0, "authenticated tanpa sub wajib melihat 0 baris (fail-closed)");

  // Peran authenticated (termasuk admin operasional farras) wajib ditolak melakukan INSERT/UPDATE/DELETE langsung.
  await assert.rejects(
    async () =>
      db.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE authenticated`;
        await tx.$executeRaw`SELECT set_config('request.jwt.claim.sub', ${farras.id}, true)`;
        await tx.$executeRaw`
          UPDATE public.vhp_cloud_sync_state
          SET status = 'error'
          WHERE property_id = ${farras.property_id}::uuid
        `;
      }),
    /permission denied|42501/i,
    "authenticated (termasuk admin) wajib ditolak mengubah public.vhp_cloud_sync_state langsung",
  );

  // Isolasi lintas-properti: baris milik properti lain (B) wajib tidak terlihat oleh farras (properti A).
  const otherCode = `TEST-VHP-RLS-${Date.now()}`;
  const otherProp = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code)
    VALUES ('__test_vhp_rls_other_tenant__', ${otherCode})
    RETURNING id::text AS id
  `;
  const otherPropertyId = otherProp[0].id;
  try {
    await db.$executeRaw`
      INSERT INTO public.vhp_cloud_sync_state (
        property_id, stream, source, status, business_date, period_start, period_end,
        content_hash, summary, version
      )
      VALUES (
        ${otherPropertyId}::uuid, 'all', 'vhp_cloud_readonly', 'ok',
        '2026-12-06'::date, '2026-12-01'::date, '2026-12-04'::date,
        'other-tenant-hash', '{}'::jsonb, 1
      )
    `;

    const crossTenantVisible = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE authenticated`;
      await tx.$executeRaw`SELECT set_config('request.jwt.claim.sub', ${farras.id}, true)`;
      const rows = await tx.$queryRaw<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.vhp_cloud_sync_state
        WHERE property_id = ${otherPropertyId}::uuid
      `;
      return rows[0].c;
    });
    assert.equal(crossTenantVisible, 0, "farras (properti A) wajib melihat 0 baris milik properti B (isolasi lintas-penyewa)");
  } finally {
    await db.$executeRaw`DELETE FROM public.properties WHERE id = ${otherPropertyId}::uuid`;
  }
});

test("siklus penuh live stock-in -> deteksi RCV To GL otomatis: mengganti unggahan manual Des 1-2, menampilkan Des live penuh, lalu memperbarui in-place ke angka resmi RCV To GL tanpa menyentuh Okt", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP (supabase/migrations) tidak terpasang di DB uji Prisma-only.");
    return;
  }

  const code = `TEST-VHP-LIVE-GL-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code)
    VALUES ('__test_vhp_live_to_gl__', ${code})
    RETURNING id::text AS id
  `;
  const propertyId = created[0].id;

  try {
    // 1. Seed riwayat manual Okt 15 (wajib abadi) dan unggahan manual lama Des 1-2 (29.141.414)
    const octMeeting = await db.$queryRaw<{ id: string }[]>`
      INSERT INTO public.weekly_meetings (
        property_id, meeting_date, period_start, period_end, title,
        revenue_filename, purchase_filename, inventory_filename, total_revenue, total_purchase
      ) VALUES (
        ${propertyId}::uuid, '2026-10-31'::date, '2026-10-01'::date, '2026-10-31'::date, 'Arsip Manual Okt 2026',
        'Turnover_Okt.txt', 'Receiving_Okt.txt', '(Belum diunggah)', 900000000, 1500000
      ) RETURNING id::text AS id
    `;
    await db.$executeRaw`
      INSERT INTO public.weekly_purchase_lines (
        property_id, meeting_id, receive_date, supplier_name, art_no, description, unit, qty, amount
      ) VALUES (
        ${propertyId}::uuid, ${octMeeting[0].id}::uuid, '2026-10-15'::date, 'CV ARSIP OKT', '001100005', 'Ayam Okt', 'Kg', 30, 1500000
      )
    `;

    const manualDec = await db.$queryRaw<{ id: string }[]>`
      INSERT INTO public.weekly_meetings (
        property_id, meeting_date, period_start, period_end, title,
        revenue_filename, purchase_filename, inventory_filename, total_revenue, total_purchase
      ) VALUES (
        ${propertyId}::uuid, '2026-12-02'::date, '2026-12-01'::date, '2026-12-02'::date, 'Unggahan Manual Des 1-2',
        '(Belum diunggah)', 'Receiving_Des_1_2.txt', '(Belum diunggah)', 0, 29141414
      ) RETURNING id::text AS id
    `;
    await db.$executeRaw`
      INSERT INTO public.weekly_purchase_lines (
        property_id, meeting_id, receive_date, supplier_name, art_no, description, unit, qty, amount
      ) VALUES (
        ${propertyId}::uuid, ${manualDec[0].id}::uuid, '2026-12-02'::date, 'SUPPLIER MANUAL LAMA', '001100005', 'Stok Lama Des 2', 'Kg', 10, 29141414
      )
    `;

    // 2. Sinkronisasi VHP Cloud Des 1-7 dengan receiving live (stock-inlistbl.p, full_period_covered=true, gl_posted=false)
    const liveDec7Payload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-12-01",
      period_end: "2026-12-07",
      business_date: "2026-12-08",
      fetched_at: "2026-12-08T01:00:00Z",
      streams: {
        fo_turnover: {
          report_date: "2026-12-07",
          grand_total_turnover: { day_net: 25_000_000, day_gross: 30_250_000, mtd_net: 180_000_000, mtd_gross: 217_800_000 },
          departments_turnover: [
            { dept_no: 0, name: "Front Office", day_net: 25_000_000, day_gross: 30_250_000, mtd_net: 180_000_000, mtd_gross: 217_800_000 },
          ],
        },
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-07",
          summary: {
            journal_count: 0,
            line_count: 2,
            matched_inventory: 2,
            reconciled: true,
            receiving_source: "live_stock_in",
            gl_posted: false,
            gl_inventory_rows: 0,
            live_inventory_rows: 2,
            gl_max_date: null,
            full_period_covered: true,
            qty_is_physical: true,
          },
          items: [
            { receive_date: "2026-12-02", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", unit_price: 50_000, qty: 12.5, value: 29_221_222, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY", qty_is_physical: true },
            { receive_date: "2026-12-07", art_no: "4453001", description: "Lampu LED", unit: "Pcs", unit_price: 50_000, qty: 6, value: 31_998_382, supplier_name: "KENARI MAKMUR", rcv_kind: "INVENTORY", qty_is_physical: true },
          ],
        },
      },
    });
    const resLive7 = await ingestVhpCloudPayload(liveDec7Payload, propertyId, db);
    assert.equal(resLive7.ok, true);
    if (!resLive7.ok) return;
    assert.ok(resLive7.meetingId);

    // Pastikan Des 1-2 manual tergantikan penuh (tidak ada duplikasi dengan 29.141.414) dan Okt 15 tetap utuh.
    const decTotalsAfterLive7 = await db.$queryRaw<{ cnt: number; total: string }[]>`
      SELECT count(*)::int AS cnt, COALESCE(sum(amount), 0)::text AS total
      FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid
        AND receive_date >= '2026-12-01'::date AND receive_date <= '2026-12-31'::date
    `;
    assert.equal(decTotalsAfterLive7[0].cnt, 2);
    assert.equal(Number(decTotalsAfterLive7[0].total), 61_219_604);

    const octStillIntact = await db.$queryRaw<{ cnt: number; total: string }[]>`
      SELECT count(*)::int AS cnt, COALESCE(sum(amount), 0)::text AS total
      FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid
        AND receive_date = '2026-10-15'::date
    `;
    assert.equal(octStillIntact[0].cnt, 1);
    assert.equal(Number(octStillIntact[0].total), 1_500_000);

    const decMeetingRow = await db.$queryRaw<{ purchase_filename: string; total_purchase: string }[]>`
      SELECT purchase_filename, total_purchase::text AS total_purchase
      FROM public.weekly_meetings WHERE id = ${resLive7.meetingId}::uuid
    `;
    assert.equal(decMeetingRow[0].purchase_filename, "vhp_cloud_readonly:receiving-live:2026-12-01_2026-12-07");
    assert.equal(Number(decMeetingRow[0].total_purchase), 61_219_604);

    // 3. Akhir bulan Des 1-31 tersinkron live, lalu head pindah ke Jan 2027 (2027-01-01..2027-01-02)
    const liveDec31Payload = vhpCloudIngestPayloadSchema.parse({
      ...liveDec7Payload,
      period_end: "2026-12-31",
      business_date: "2027-01-01",
      fetched_at: "2027-01-01T01:00:00Z",
      expected_version: resLive7.version,
      streams: {
        fo_turnover: {
          report_date: "2026-12-31",
          grand_total_turnover: { day_net: 40_000_000, day_gross: 48_400_000, mtd_net: 900_000_000, mtd_gross: 1_089_000_000 },
          departments_turnover: [
            { dept_no: 0, name: "Front Office", day_net: 40_000_000, day_gross: 48_400_000, mtd_net: 900_000_000, mtd_gross: 1_089_000_000 },
          ],
        },
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-31",
          summary: {
            journal_count: 0,
            line_count: 2,
            matched_inventory: 2,
            reconciled: true,
            receiving_source: "live_stock_in",
            gl_posted: false,
            gl_inventory_rows: 0,
            live_inventory_rows: 2,
            gl_max_date: null,
            full_period_covered: true,
            qty_is_physical: true,
          },
          items: [
            { receive_date: "2026-12-02", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", unit_price: 50_000, qty: 12.5, value: 29_221_222, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY", qty_is_physical: true },
            { receive_date: "2026-12-31", art_no: "4453001", description: "Lampu LED", unit: "Pcs", unit_price: 50_000, qty: 10, value: 300_000_000, supplier_name: "KENARI MAKMUR", rcv_kind: "INVENTORY", qty_is_physical: true },
          ],
        },
      },
    });
    const resLive31 = await ingestVhpCloudPayload(liveDec31Payload, propertyId, db);
    assert.equal(resLive31.ok, true);
    if (!resLive31.ok) return;
    const dec31MeetingId = resLive31.meetingId;
    assert.ok(dec31MeetingId);

    const janHeadPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2027-01-01",
      period_end: "2027-01-02",
      business_date: "2027-01-03",
      fetched_at: "2027-01-03T01:00:00Z",
      expected_version: resLive31.version,
      streams: {
        fo_turnover: {
          report_date: "2027-01-02",
          grand_total_turnover: { day_net: 30_000_000, day_gross: 36_300_000, mtd_net: 60_000_000, mtd_gross: 72_600_000 },
          departments_turnover: [
            { dept_no: 0, name: "Front Office", day_net: 30_000_000, day_gross: 36_300_000, mtd_net: 60_000_000, mtd_gross: 72_600_000 },
          ],
        },
      },
    });
    const resJan = await ingestVhpCloudPayload(janHeadPayload, propertyId, db);
    assert.equal(resJan.ok, true);
    if (!resJan.ok) return;

    // 4. Rekonsiliasi malam bulan lalu (Des masih live_stock_in): mencatat last_backfill.gl_posted=false; pengulangan kedua idempoten.
    const prevLiveCheck = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-12-01",
      period_end: "2026-12-31",
      business_date: "2027-01-03",
      fetched_at: "2027-01-03T02:00:00Z",
      expected_version: resJan.version,
      streams: { receiving: liveDec31Payload.streams.receiving },
    });
    const resPrevLive1 = await ingestVhpCloudPayload(prevLiveCheck, propertyId, db);
    assert.equal(resPrevLive1.ok, true);
    if (!resPrevLive1.ok) return;

    const overviewBeforeGl = await getVhpCloudSyncOverview(propertyId, db);
    const bfBefore = (overviewBeforeGl.streams.receiving?.summary?.last_backfill ?? null) as Record<string, unknown> | null;
    assert.equal(bfBefore?.gl_posted, false);
    assert.equal(bfBefore?.receiving_source, "live_stock_in");

    const resPrevLive2 = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({ ...prevLiveCheck, expected_version: resPrevLive1.version }),
      propertyId,
      db,
    );
    assert.equal(resPrevLive2.ok, true);
    if (!resPrevLive2.ok) return;
    assert.equal(resPrevLive2.idempotentHit, true);
    assert.equal(resPrevLive2.meetingId, null);

    // 5. Accounting menjalankan RCV To GL untuk Des 1-31 (dengan koreksi akhir Rp 329.500.000):
    // sinkronisasi malam otomatis mendeteksi rcv_to_gl, memperbarui meeting Des 1-31 IN-PLACE, dan mengubah last_backfill.gl_posted=true.
    const prevGlDetected = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-12-01",
      period_end: "2026-12-31",
      business_date: "2027-01-04",
      fetched_at: "2027-01-04T02:00:00Z",
      expected_version: resPrevLive2.version,
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-31",
          summary: {
            journal_count: 31,
            line_count: 2,
            matched_inventory: 2,
            reconciled: true,
            receiving_source: "rcv_to_gl",
            gl_posted: true,
            gl_inventory_rows: 2,
            live_inventory_rows: 0,
            gl_max_date: "2026-12-31",
            full_period_covered: true,
            qty_is_physical: true,
          },
          items: [
            { receive_date: "2026-12-02", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", unit_price: 50_000, qty: 12.5, value: 29_500_000, supplier_name: "CASH ANYER", doc_no: "I261202001", gl_jnr: 7001, rcv_kind: "INVENTORY", qty_is_physical: true },
            { receive_date: "2026-12-31", art_no: "4453001", description: "Lampu LED", unit: "Pcs", unit_price: 50_000, qty: 10, value: 300_000_000, supplier_name: "KENARI MAKMUR", doc_no: "I261231001", gl_jnr: 7031, rcv_kind: "INVENTORY", qty_is_physical: true },
          ],
        },
      },
    });
    const resGlUpdate = await ingestVhpCloudPayload(prevGlDetected, propertyId, db);
    assert.equal(resGlUpdate.ok, true);
    if (!resGlUpdate.ok) return;
    assert.equal(resGlUpdate.idempotentHit, false);
    assert.equal(resGlUpdate.meetingId, dec31MeetingId, "Wajib memperbarui baris weekly_meetings Des 1-31 secara in-place tanpa duplikasi");

    const updatedDecRow = await db.$queryRaw<{ purchase_filename: string; total_purchase: string; total_revenue: string }[]>`
      SELECT purchase_filename, total_purchase::text AS total_purchase, total_revenue::text AS total_revenue
      FROM public.weekly_meetings WHERE id = ${dec31MeetingId}::uuid
    `;
    assert.equal(updatedDecRow[0].purchase_filename, "vhp_cloud_readonly:receiving-gl-qty:2026-12-01_2026-12-31");
    assert.equal(Number(updatedDecRow[0].total_purchase), 329_500_000);
    assert.equal(Number(updatedDecRow[0].total_revenue), 1_089_000_000, "Total revenue Des 1-31 wajib tetap utuh saat update in-place");

    const decLinesAfterGl = await db.$queryRaw<{ cnt: number; total: string }[]>`
      SELECT count(*)::int AS cnt, COALESCE(sum(amount), 0)::text AS total
      FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid
        AND receive_date >= '2026-12-01'::date AND receive_date <= '2026-12-31'::date
    `;
    assert.equal(decLinesAfterGl[0].cnt, 2);
    assert.equal(Number(decLinesAfterGl[0].total), 329_500_000);

    const overviewAfterGl = await getVhpCloudSyncOverview(propertyId, db);
    const bfAfter = (overviewAfterGl.streams.receiving?.summary?.last_backfill ?? null) as Record<string, unknown> | null;
    assert.equal(bfAfter?.gl_posted, true);
    assert.equal(bfAfter?.receiving_source, "rcv_to_gl");

    // 6. Pengulangan setelah RCV To GL terposting wajib idempotentHit=true
    const resGlRepeat = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({ ...prevGlDetected, expected_version: resGlUpdate.version }),
      propertyId,
      db,
    );
    assert.equal(resGlRepeat.ok, true);
    if (!resGlRepeat.ok) return;
    assert.equal(resGlRepeat.idempotentHit, true);
    assert.equal(resGlRepeat.meetingId, null);
  } finally {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.allow_sheet_audit_log_admin_delete', 'I_UNDERSTAND_DIRECT_SQL_ONLY', true)",
      );
      await tx.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
    });
  }
});

test("produksi first-run smart_pulse: saat manual Des 1-2 dan VHP Des 1-7 tanpa receiving sudah ada, smart_pulse receiving live mengganti manual Des 1-2 in-place lalu transisi ke RCV To GL in-place", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP (supabase/migrations) tidak terpasang di DB uji Prisma-only.");
    return;
  }

  const code = `TEST-VHP-PROD-PULSE-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code)
    VALUES ('__test_vhp_prod_smart_pulse__', ${code})
    RETURNING id::text AS id
  `;
  const propertyId = created[0].id;

  try {
    // 1. Seed kondisi persis produksi sebelum deploy: manual Des 1-2 (Rp 29.141.414) + VHP Des 1-7 (receiving kosong, receiving_hash=null)
    const manualDec = await db.$queryRaw<{ id: string }[]>`
      INSERT INTO public.weekly_meetings (
        property_id, meeting_date, period_start, period_end, title,
        revenue_filename, purchase_filename, inventory_filename, total_revenue, total_purchase,
        purchase_exported_at
      ) VALUES (
        ${propertyId}::uuid, '2026-12-02'::date, '2026-12-01'::date, '2026-12-02'::date, 'Manual Des 1-2',
        '(Belum diunggah)', '4 pembelian 01-02 Des.txt', '(Belum diunggah)', 0, 29141414,
        '2026-12-03T09:38:46Z'::timestamptz
      ) RETURNING id::text AS id
    `;
    await db.$executeRaw`
      INSERT INTO public.weekly_purchase_lines (
        property_id, meeting_id, receive_date, supplier_name, art_no, description, unit, qty, amount
      ) VALUES (
        ${propertyId}::uuid, ${manualDec[0].id}::uuid, '2026-12-02'::date, 'SUPPLIER MANUAL', '001100005', 'Ayam Manual', 'Kg', 10, 29141414
      )
    `;

    // VHP Des 1-7 lama (receiving items=[], tanpa full_period_covered)
    const oldVhpDec7 = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-12-01",
      period_end: "2026-12-07",
      business_date: "2026-12-08",
      fetched_at: "2026-12-08T00:00:00Z",
      streams: {
        fo_turnover: {
          report_date: "2026-12-07",
          grand_total_turnover: { day_net: 25_000_000, day_gross: 30_250_000, mtd_net: 180_000_000, mtd_gross: 217_800_000 },
          departments_turnover: [
            { dept_no: 0, name: "Front Office", day_net: 25_000_000, day_gross: 30_250_000, mtd_net: 180_000_000, mtd_gross: 217_800_000 },
          ],
        },
        receiving: { date_from: "2026-12-01", date_to: "2026-12-07", items: [] },
      },
    });
    const resOld = await ingestVhpCloudPayload(oldVhpDec7, propertyId, db);
    assert.equal(resOld.ok, true);
    if (!resOld.ok) return;
    const vhpDec7Id = resOld.meetingId;
    assert.ok(vhpDec7Id);

    // 2. Run pertama pasca-deploy lewat cron --smart-incremental (HANYA receiving live + occupancy, tanpa fo_turnover)
    const firstSmartPulse = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      expected_version: resOld.version,
      period_start: "2026-12-01",
      period_end: "2026-12-07",
      business_date: "2026-12-08",
      fetched_at: "2026-12-08T02:17:00Z",
      streams: {
        receiving: {
          date_from: "2026-12-01",
          date_to: "2026-12-07",
          summary: {
            journal_count: 0,
            line_count: 2,
            matched_inventory: 2,
            reconciled: true,
            receiving_source: "live_stock_in",
            gl_posted: false,
            gl_inventory_rows: 0,
            live_inventory_rows: 2,
            gl_max_date: null,
            full_period_covered: true,
            qty_is_physical: true,
          },
          items: [
            { receive_date: "2026-12-02", art_no: "1100005", description: "Ayam Fillet", unit: "Kg", unit_price: 50_000, qty: 12.5, value: 29_221_222, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY", qty_is_physical: true },
            { receive_date: "2026-12-07", art_no: "4453001", description: "Lampu LED", unit: "Pcs", unit_price: 50_000, qty: 6, value: 31_998_382, supplier_name: "KENARI MAKMUR", rcv_kind: "INVENTORY", qty_is_physical: true },
          ],
        },
        occupancy: {
          pii_masked: true,
          business_date: "2026-12-08",
          summary: { total_rooms_registered: 80, sleeping_rooms: 61, room_categories: 8, active_reservations: 90, in_house: 40, reserved_future: 50 },
        },
      },
    });
    const resPulse = await ingestVhpCloudPayload(firstSmartPulse, propertyId, db);
    assert.equal(resPulse.ok, true);
    if (!resPulse.ok) return;
    assert.equal(resPulse.idempotentHit, false);
    assert.equal(resPulse.meetingId, vhpDec7Id, "smart_pulse wajib memperbarui VHP Des 1-7 in-place");

    const linesAfterPulse = await db.$queryRaw<{ cnt: number; total: string }[]>`
      SELECT count(*)::int AS cnt, COALESCE(sum(amount), 0)::text AS total
      FROM public.weekly_purchase_lines
      WHERE property_id = ${propertyId}::uuid AND receive_date >= '2026-12-01'::date
    `;
    assert.equal(linesAfterPulse[0].cnt, 2, "baris manual lama Des 1-2 wajib tergantikan penuh");
    assert.equal(Number(linesAfterPulse[0].total), 61_219_604);

    const vhpRow = await db.$queryRaw<{ purchase_filename: string; total_revenue: string; total_purchase: string }[]>`
      SELECT purchase_filename, total_revenue::text, total_purchase::text
      FROM public.weekly_meetings WHERE id = ${vhpDec7Id}::uuid
    `;
    assert.equal(vhpRow[0].purchase_filename, "vhp_cloud_readonly:receiving-live:2026-12-01_2026-12-07");
    assert.equal(Number(vhpRow[0].total_revenue), 217_800_000, "revenue VHP Des 1-7 wajib tetap utuh");
    assert.equal(Number(vhpRow[0].total_purchase), 61_219_604);
  } finally {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.allow_sheet_audit_log_admin_delete', 'I_UNDERSTAND_DIRECT_SQL_ONLY', true)",
      );
      await tx.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
    });
  }
});

test("ingestVhpCloudPayload stream pnl: tetap memperbarui content_hash dan idempoten saat period_end lebih lama dari head aktif (tanpa memundurkan period_end)", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP belum terpasang di DB uji Prisma-only.");
    return;
  }
  const hasPnl = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT (to_regclass('public.vhp_pnl_entries') IS NOT NULL AND to_regclass('public.vhp_pnl_month_status') IS NOT NULL) AS ok
  `;
  if (!hasPnl[0]?.ok) {
    t.skip("Tabel vhp_pnl_entries (migrasi 0108) belum terpasang.");
    return;
  }

  const code = `TEST-PNL-HASH-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code)
    VALUES ('__test_vhp_pnl_hash__', ${code})
    RETURNING id::text AS id
  `;
  const propertyId = created[0].id;

  try {
    // 1. Sinkronisasi awal P&L dengan period_end = 2026-12-07
    const initialPnl = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-12-01",
      period_end: "2026-12-07",
      business_date: "2026-12-08",
      fetched_at: "2026-12-08T10:00:00Z",
      streams: {
        pnl: {
          pii_masked: true,
          business_date: "2026-12-08",
          month_statuses: [
            { period_month: "2026-11", status: "live_provisional", has_close_month: false, has_out_to_gl: false, has_jv_inv: false, has_rcv_to_gl: true, has_payroll: true, accounting_close_date: "2026-10-31", inventory_gl_date: "2026-10-31", rcv_gl_date: "2026-11-30", data_through: "2026-11-30" },
          ],
          entries: [
            { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FRONT OFFICE", fs_type: 7, fibukonto: "40011001", account_name: "Room Revenue", outlet_hint: null, amount: 270_653_720 },
          ],
        },
      },
    });
    const r1 = await ingestVhpCloudPayload(initialPnl, propertyId, db);
    assert.equal(r1.ok, true);
    if (!r1.ok) return;
    assert.equal(r1.pnlChanged, true);

    // 2. Sinkronisasi ulang P&L yang membawa period_end lebih lama (2026-11-30 < 2026-12-07) dengan data baru (status gl_with_inv)
    const updatedNovPnl = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      business_date: "2026-12-08",
      fetched_at: "2026-12-08T16:00:00Z",
      streams: {
        pnl: {
          pii_masked: true,
          business_date: "2026-12-08",
          month_statuses: [
            { period_month: "2026-11", status: "gl_with_inv", has_close_month: false, has_out_to_gl: true, has_jv_inv: true, has_rcv_to_gl: true, has_payroll: true, accounting_close_date: "2026-10-31", inventory_gl_date: "2026-11-30", rcv_gl_date: "2026-11-30", data_through: "2026-11-30" },
          ],
          entries: [
            { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FRONT OFFICE", fs_type: 7, fibukonto: "40011001", account_name: "Room Revenue", outlet_hint: null, amount: 270_653_720 },
            { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 0, dept_no: 23, dept_name: "D'BAR & LOUNGE", fs_type: 8, fibukonto: "53023002", account_name: "BAR Bev COGS", outlet_hint: null, amount: 181_247_966.07 },
          ],
        },
      },
    });
    const r2 = await ingestVhpCloudPayload(updatedNovPnl, propertyId, db);
    assert.equal(r2.ok, true);
    if (!r2.ok) return;
    assert.equal(r2.pnlChanged, true);

    // period_end head aktif tidak boleh mundur ke 2026-11-30
    const pnlState = await db.$queryRaw<{ period_end: string; content_hash: string }[]>`
      SELECT period_end::text AS period_end, content_hash
      FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid AND stream = 'pnl'
    `;
    assert.equal(pnlState[0].period_end.slice(0, 10), "2026-12-07");

    // 3. Pengulangan payload identik WAJIB idempoten (pnlChanged === false) karena content_hash sudah tersimpan!
    const r3 = await ingestVhpCloudPayload(updatedNovPnl, propertyId, db);
    assert.equal(r3.ok, true);
    if (!r3.ok) return;
    assert.equal(r3.pnlChanged, false, "pengulangan payload P&L identik wajib idempoten meski period_end < head aktif");
  } finally {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.allow_sheet_audit_log_admin_delete', 'I_UNDERSTAND_DIRECT_SQL_ONLY', true)",
      );
      await tx.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
    });
  }
});

test("Stream report-archive: persistensi idempoten ke 5 tabel privat vhp_report_* + summary sync_state bebas PII", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("DB lokal tidak tersedia.");
    return;
  }
  const hasRaTables = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT (
      to_regclass('public.vhp_report_daily_archive') IS NOT NULL
      AND to_regclass('public.vhp_report_gl_bs_accounts') IS NOT NULL
      AND to_regclass('public.vhp_report_gl_bs_movements') IS NOT NULL
      AND to_regclass('public.vhp_report_gl_vouchers') IS NOT NULL
      AND to_regclass('public.vhp_report_master_snapshot') IS NOT NULL
    ) AS ok
  `;
  if (!hasRaTables[0]?.ok) {
    t.skip("Migrasi 0116 belum diterapkan di DB uji.");
    return;
  }

  const code = `TEST-RA-${Date.now()}`;
  const propRows = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code) VALUES ('Uji Report Archive VHP', ${code}) RETURNING id::text AS id
  `;
  const propertyId = propRows[0].id;

  try {
    const raPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-11-01",
      period_end: "2026-11-02",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T04:00:00Z",
      streams: {
        report_archive: {
          private_archive_only: true,
          business_date: "2026-12-09",
          accounting_close_date: "2026-10-31",
          fiscal_year: 2026,
          date_from: "2026-11-01",
          date_to: "2026-11-02",
          daily_archives: [
            {
              report_date: "2026-11-01",
              nitehist_reports: { "25": ["101 RAHMAT HIDAYAT 1,500,000"] },
              out_of_order: [{ zinr: "508", gespgrund: "RENOV" }],
              resplan_rows: [{ zikatnr: 1, datum: "2026-11-01", anzzim: [0, 4] }],
            },
            {
              report_date: "2026-11-02",
              nitehist_reports: { "25": ["102 SITI AMINAH 2,000,000"] },
              out_of_order: [],
              resplan_rows: [],
            },
          ],
          gl_bs_accounts: [
            {
              fiscal_year: 2026,
              fibukonto: "11001001",
              account_name: "Cash on Hand",
              fs_type: 1,
              dept_no: 0,
              dept_name: "GENERAL",
              actual_months: [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 5000000, 0, 0],
            },
          ],
          gl_bs_movements: [
            { period_month: "2026-11", entry_date: "2026-11-01", jtype: 1, fibukonto: "11001001", debit: 1500000, credit: 0 },
          ],
          gl_vouchers: [
            { jnr: 777, entry_date: "2026-11-01", jtype: 5, refno: "GC-777", description: "Setoran Kas", debit: 1500000, credit: 1500000 },
          ],
          master_snapshot: {
            business_date: "2026-12-09",
            accounting_close_date: "2026-10-31",
            hotel_info: { "htl-name": "SANGHYANG INDAH SPA RESORT" },
            htparams: { "597": { fdate: "2026-10-31" } },
            gl_departments: [{ nr: 11, bezeich: "FRONT OFFICE" }],
            gl_fstypes: [{ nr: 1, bezeich: "CURRENT ASSETS" }],
            stores: [{ "lager-nr": 1, bezeich: "GENERAL STORE" }],
            suppliers: [{ "lief-nr": 6, firma: "PT PERDANA" }],
            fixed_assets: [],
            open_bills: [],
            resplan_12m: [],
            h_rezept_count: 15,
            inventory_articles_count: 500,
          },
        },
      },
    });

    const r1 = await ingestVhpCloudPayload(raPayload, propertyId, db);
    assert.equal(r1.ok, true);
    if (!r1.ok) return;
    assert.equal(r1.reportArchiveChanged, true);
    assert.equal(r1.idempotentHit, false);
    assert.equal(r1.counts.reportArchiveDays, 2);

    const [dailyCnt, coaCnt, movCnt, vchCnt, mSnap] = await Promise.all([
      db.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.vhp_report_daily_archive WHERE property_id = ${propertyId}::uuid`,
      db.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.vhp_report_gl_bs_accounts WHERE property_id = ${propertyId}::uuid`,
      db.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.vhp_report_gl_bs_movements WHERE property_id = ${propertyId}::uuid`,
      db.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.vhp_report_gl_vouchers WHERE property_id = ${propertyId}::uuid`,
      db.$queryRaw<{ version: number; h_rezept_count: number }[]>`SELECT version::int AS version, h_rezept_count::int AS h_rezept_count FROM public.vhp_report_master_snapshot WHERE property_id = ${propertyId}::uuid`,
    ]);
    assert.equal(dailyCnt[0].c, 2);
    assert.equal(coaCnt[0].c, 1);
    assert.equal(movCnt[0].c, 1);
    assert.equal(vchCnt[0].c, 1);
    assert.equal(mSnap[0].version, 1);
    assert.equal(mSnap[0].h_rezept_count, 15);

    // Pastikan summary vhp_cloud_sync_state TIDAK mengandung nama tamu (PII)
    const overview = await getVhpCloudSyncOverview(propertyId, db);
    const overviewStr = JSON.stringify(overview);
    assert.equal(overviewStr.includes("RAHMAT HIDAYAT"), false, "nama tamu dilarang bocor ke vhp_cloud_sync_state");
    assert.equal(overviewStr.includes("SITI AMINAH"), false, "nama tamu dilarang bocor ke vhp_cloud_sync_state");
    assert.equal(overview.streams["report-archive"]?.summary?.daily_days, 2);

    // Pengulangan payload identik WAJIB idempoten penuh (idempotentHit=true, reportArchiveChanged=false)
    const r2 = await ingestVhpCloudPayload(raPayload, propertyId, db);
    assert.equal(r2.ok, true);
    if (!r2.ok) return;
    assert.equal(r2.reportArchiveChanged, false);
    assert.equal(r2.idempotentHit, true);

    // Uji split POST (rolling daily lalu gl_master terpisah) tidak memicu ping-pong period_start pada stream 'all'
    // dan pengulangan keduanya tetap 100% idempoten.
    const rollingDaily = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-11-02",
      period_end: "2026-11-02",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T04:10:00Z",
      streams: {
        report_archive: {
          private_archive_only: true,
          business_date: "2026-12-09",
          accounting_close_date: "2026-10-31",
          date_from: "2026-11-02",
          date_to: "2026-11-02",
          daily_archives: [
            { report_date: "2026-11-02", nitehist_reports: { "25": ["102 SITI AMINAH 2,000,000"] }, out_of_order: [], resplan_rows: [] },
          ],
          gl_bs_accounts: [],
          gl_bs_movements: [],
          gl_vouchers: [],
          master_snapshot: null,
        },
      },
    });
    const glMasterOnly = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-11-02",
      period_end: "2026-11-02",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T04:11:00Z",
      streams: {
        report_archive: {
          private_archive_only: true,
          business_date: "2026-12-09",
          accounting_close_date: "2026-10-31",
          fiscal_year: 2026,
          date_from: "2026-11-02",
          date_to: "2026-11-02",
          daily_archives: [],
          gl_bs_accounts: [
            {
              fiscal_year: 2026,
              fibukonto: "11001001",
              account_name: "Cash on Hand",
              fs_type: 1,
              dept_no: 0,
              dept_name: "GENERAL",
              opening_balance: 4500000,
              actual_months: [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 5000000, 0, 0],
            },
          ],
          gl_bs_movements: [],
          covered_movement_months: ["2026-11"],
          gl_vouchers: [],
          master_snapshot: null,
        },
      },
    });
    const rd1 = await ingestVhpCloudPayload(rollingDaily, propertyId, db);
    const gm1 = await ingestVhpCloudPayload(glMasterOnly, propertyId, db);
    assert.equal(rd1.ok && gm1.ok, true);
    const ovAfterSplit = await getVhpCloudSyncOverview(propertyId, db);
    assert.equal(ovAfterSplit.periodStart, "2026-11-01", "POST rolling report-archive tidak boleh menggeser all.period_start");
    // covered_movement_months=['2026-11'] dengan gl_bs_movements=[] wajib membersihkan baris hantu
    const movCleared = await db.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM public.vhp_report_gl_bs_movements WHERE property_id = ${propertyId}::uuid AND period_month = '2026-11'`;
    assert.equal(movCleared[0].c, 0);
    // Pengulangan kedua POST split WAJIB 100% idempoten
    const rd2 = await ingestVhpCloudPayload(rollingDaily, propertyId, db);
    const gm2 = await ingestVhpCloudPayload(glMasterOnly, propertyId, db);
    assert.equal(rd2.ok && !rd2.reportArchiveChanged && rd2.idempotentHit, true);
    assert.equal(gm2.ok && !gm2.reportArchiveChanged && gm2.idempotentHit, true);
  } finally {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.allow_sheet_audit_log_admin_delete', 'I_UNDERSTAND_DIRECT_SQL_ONLY', true)",
      );
      await tx.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
    });
  }
});

test("Stream bantu mandiri (pnl saja) tidak boleh menimpa all.summary.counts operasional menjadi 0 maupun memajukan all.period_end", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("DB lokal tidak tersedia.");
    return;
  }
  const hasPnl = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT (to_regclass('public.vhp_pnl_entries') IS NOT NULL AND to_regclass('public.vhp_pnl_month_status') IS NOT NULL) AS ok
  `;
  if (!hasPnl[0]?.ok) {
    t.skip("Tabel vhp_pnl_entries belum terpasang.");
    return;
  }

  const code = `TEST-AUX-PRESERVE-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code) VALUES ('Uji Auxiliary Preserve', ${code}) RETURNING id::text AS id
  `;
  const propertyId = created[0].id;

  try {
    // 1. Seed operasional penuh untuk 2026-12-01..2026-12-07
    const opPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-12-01",
      period_end: "2026-12-07",
      business_date: "2026-12-08",
      fetched_at: "2026-12-08T04:00:00Z",
      streams: {
        fo_turnover: {
          report_date: "2026-12-07",
          grand_total_turnover: { day_net: 8_264_463, day_gross: 10_000_000, mtd_net: 82_644_628, mtd_gross: 100_000_000 },
          departments_turnover: [
            { dept_no: 0, name: "Front Office", day_net: 8_264_463, day_gross: 10_000_000, mtd_net: 82_644_628, mtd_gross: 100_000_000 },
          ],
        },
        pos_journal: {
          date_from: "2026-12-01",
          date_to: "2026-12-07",
          items: [
            { tx_date: "2026-12-05", dept_no: 1, department: "d'Bistro", bill_no: "1001", art_no: "10", qty: 2, description: "Nasi Goreng", amount: 150_000, category: "Food" },
          ],
          cancellations: [],
        },
      },
    });
    const rOp = await ingestVhpCloudPayload(opPayload, propertyId, db);
    assert.equal(rOp.ok, true);

    // 2. Kirim stream pnl mandiri dengan period_end = 2026-12-08
    const pnlOnly = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-12-01",
      period_end: "2026-12-08",
      business_date: "2026-12-09",
      fetched_at: "2026-12-09T04:00:00Z",
      streams: {
        pnl: {
          pii_masked: true,
          business_date: "2026-12-09",
          month_statuses: [
            { period_month: "2026-12", status: "live_provisional", has_close_month: false, has_out_to_gl: false, has_jv_inv: false, has_rcv_to_gl: false, has_payroll: false, accounting_close_date: "2026-10-31", inventory_gl_date: "2026-11-30", rcv_gl_date: "2026-11-30", data_through: "2026-12-08" },
          ],
          entries: [
            { period_month: "2026-12", entry_date: "2026-12-08", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 120_000_000 },
          ],
        },
      },
    });
    const rPnl = await ingestVhpCloudPayload(pnlOnly, propertyId, db);
    assert.equal(rPnl.ok, true);

    const allRow = await db.$queryRaw<{ period_end: string; counts: Record<string, number> }[]>`
      SELECT period_end::text AS period_end, summary->'counts' AS counts
      FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid AND stream = 'all'
    `;
    assert.equal(allRow[0].period_end.slice(0, 10), "2026-12-07", "POST pnl mandiri tidak boleh memajukan all.period_end melebihi operasional");
    assert.equal(Number(allRow[0].counts.outlets), 1, "POST pnl mandiri tidak boleh menimpa counts.outlets menjadi 0");
    assert.equal(Number(allRow[0].counts.posSalesLines), 1, "POST pnl mandiri tidak boleh menimpa counts.posSalesLines menjadi 0");
    assert.equal(Number(allRow[0].counts.pnlEntries), 1, "POST pnl mandiri wajib memperbarui counts.pnlEntries");
  } finally {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.allow_sheet_audit_log_admin_delete', 'I_UNDERSTAND_DIRECT_SQL_ONLY', true)",
      );
      await tx.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
    });
  }
});

test("inventory-audit DB: tarik barang VHP belum di aplikasi & selaraskan stok awal VHP, pertahankan *W-*, kecualikan gudang 02, dan selaraskan out_vhp pasca penyesuaian", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("DB lokal tidak tersedia.");
    return;
  }
  const hasAudit = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT (
      to_regclass('public.vhp_inventory_audit_alerts') IS NOT NULL
      AND to_regclass('public.sheet_hk_items') IS NOT NULL
      AND to_regclass('public.vhp_master_items') IS NOT NULL
    ) AS ok
  `;
  if (!hasAudit[0]?.ok) {
    t.skip("Tabel audit inventaris belum terpasang.");
    return;
  }

  const todayWib = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  const periodMonth = `${todayWib.slice(0, 7)}-01`;
  const code = `TEST-INV-AUDIT-SYNC-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code) VALUES ('Uji Tarik Barang Baru VHP', ${code}) RETURNING id::text AS id
  `;
  const propertyId = created[0].id;

  try {
    for (const store of ["main", "hk", "sg_food"] as const) {
      await db.$executeRaw`
        INSERT INTO public.sheet_hk_months (
          property_id, store, period_month, sheet_name, content_hash, item_count, total_value, input_mode
        )
        VALUES (
          ${propertyId}::uuid, ${store}, ${periodMonth}::date, ${store}, ${`web:${periodMonth}:1`}, 0, 0, 'web'
        )
        ON CONFLICT (property_id, store, period_month) DO NOTHING
      `;
    }

    await db.$executeRaw`
      INSERT INTO public.vhp_master_items (
        property_id, item_code, item_name, main_group_no, subgroup_no, unit, content, vk_preis, ek_aktuell, ek_letzter, is_active
      )
      VALUES
        (${propertyId}::uuid, '1100001', 'Ayam Broiler', 1, 1, 'Kg', 1, 38000, 39000, 37000, true),
        (${propertyId}::uuid, '1100099', 'Daging Sapi Sirloin', 1, 1, 'Kg', 1, 145000, 150000, 140000, true),
        (${propertyId}::uuid, '3302172', 'Kunci Pintu Digital', 3, 1, 'Pcs', 1, 250000, 260000, 245000, true),
        (${propertyId}::uuid, '1100088', 'Item Jakarta', 1, 1, 'Kg', 1, 50000, 50000, 50000, true)
    `;

    // Seed barang lama (terkunci & tidak terkunci) + item manual *W-* + pemakaian kasir out_vhp tanpa penyesuaian palsu
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_items (
        property_id, store, period_month, row_no, item_code, item_name, unit, content,
        stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
        average_price, last_price, stock_value, version, opening_locked, price_locked, metadata_locked
      )
      VALUES
        (${propertyId}::uuid, 'main', ${periodMonth}::date, 1, '1100001', 'Ayam Broiler', 'Kg', 1, 10, 0, 0, 0, 0, 10, 38000, 39000, 380000, 1, true, true, true),
        (${propertyId}::uuid, 'hk', ${periodMonth}::date, 1, 'HKW-MANUAL-01', 'Sapu Manual', 'Pcs', 1, 5, 0, 0, 0, 0, 5, null, null, null, 1, true, false, false),
        (${propertyId}::uuid, 'sg_food', ${periodMonth}::date, 1, '3302172', 'Kunci Pintu Digital', 'Pcs', 1, 2, 0, 0, 4, 0, -2, 250000, 260000, null, 1, false, false, false)
    `;

    const adjDay = Number(todayWib.slice(8, 10));
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_movements (
        property_id, store, period_month, movement_date, item_code, day, qty_in, qty_out, location, note, movement_kind, vhp_source_hash, created_at
      )
      VALUES
        (${propertyId}::uuid, 'sg_food', ${periodMonth}::date, ${todayWib}::date, '3302172', ${adjDay}::smallint, null, 4, 'Otomatis Kasir', 'POS lama', 'out_vhp', 'pos:old:3302172', now() - interval '2 minutes')
    `;
    await db.$executeRaw`SELECT public.recalc_web_stock_month(${propertyId}::uuid, 'sg_food', ${periodMonth}::date)`;

    const auditPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: periodMonth,
      period_end: todayWib,
      business_date: todayWib,
      fetched_at: new Date().toISOString(),
      streams: {
        inventory_audit: {
          business_date: todayWib,
          period_month: periodMonth,
          full_vhp_snapshot: true,
          balances: [
            // Existing locked item: VHP opening=20, sheet=10 -> inventory-audit penuh otomatis menyelaraskan Stok Awal ke VHP (20)!
            { store_no: "01", item_code: "1100001", opening_qty: 20, in_qty: 0, out_qty: 10, actual_qty: 10, receiving_in_qty: 0, transfer_in_qty: 0, transfer_out_qty: 0 },
            // Barang baru VHP yang belum ada di /data-sheets -> WAJIB masuk ke main dengan stock_awal = 12.5!
            { store_no: "01", item_code: "1100099", opening_qty: 12.5, in_qty: 0, out_qty: 0, actual_qty: 12.5, receiving_in_qty: 0, transfer_in_qty: 0, transfer_out_qty: 0 },
            // Existing unlocked item: opening VHP=2 & actual VHP=2 (VHP belum potong resep), di app stock_awal=2 & out_vhp=4 -> stock_akhir=-2, effective=-2+4=2 === VHP!
            { store_no: "29", item_code: "3302172", opening_qty: 2, in_qty: 0, out_qty: 0, actual_qty: 2, receiving_in_qty: 0, transfer_in_qty: 0, transfer_out_qty: 0 },
            // Gudang 02 Jakarta -> WAJIB tetap dikecualikan!
            { store_no: "02", item_code: "1100088", opening_qty: 9, in_qty: 0, out_qty: 0, actual_qty: 9, receiving_in_qty: 0, transfer_in_qty: 0, transfer_out_qty: 0 },
          ],
        },
      },
    });

    const res = await ingestVhpCloudPayload(auditPayload, propertyId, db);
    assert.equal(res.ok, true);
    if (!res.ok) return;

    const mainItems = await db.$queryRaw<{ item_code: string; item_name: string; stock_awal: string; stock_akhir: string; average_price: string | null }[]>`
      SELECT item_code, item_name, stock_awal::text, stock_akhir::text, average_price::text
      FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND store = 'main' AND period_month = ${periodMonth}::date
      ORDER BY item_code
    `;
    const item1100001 = mainItems.find((i) => i.item_code === "1100001");
    assert.ok(item1100001);
    assert.equal(Number(item1100001.stock_awal), 20, "inventory-audit penuh wajib menyelaraskan stok awal barang VHP lama ke opening_qty VHP (20)");
    assert.equal(res.counts.auditOpeningUpdated, 1, "counts.auditOpeningUpdated wajib melaporkan 1 barang yang disesuaikan stok awalnya");

    const item1100099 = mainItems.find((i) => i.item_code === "1100099");
    assert.ok(item1100099, "Barang baru VHP (1100099) wajib otomatis masuk ke /data-sheets");
    assert.equal(item1100099.item_name, "Daging Sapi Sirloin");
    assert.equal(Number(item1100099.stock_awal), 12.5, "Barang baru VHP wajib memakai stok awal VHP (12.5)");
    assert.equal(Number(item1100099.stock_akhir), 12.5);
    assert.equal(Number(item1100099.average_price), 145000);

    const sgItem = await db.$queryRaw<{ stock_awal: string; stock_akhir: string }[]>`
      SELECT stock_awal::text, stock_akhir::text FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND store = 'sg_food' AND period_month = ${periodMonth}::date AND item_code = '3302172'
    `;
    assert.equal(Number(sgItem[0].stock_awal), 2, "Stok 30 Nov barang lama tetap utuh");

    const jktCount = await db.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND period_month = ${periodMonth}::date AND item_code = '1100088'
    `;
    assert.equal(jktCount[0].c, 0, "Gudang 02 Jakarta wajib tetap dikecualikan");

    const hkManual = await db.$queryRaw<{ stock_awal: string; stock_akhir: string }[]>`
      SELECT stock_awal::text, stock_akhir::text FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND store = 'hk' AND period_month = ${periodMonth}::date AND item_code = 'HKW-MANUAL-01'
    `;
    assert.equal(Number(hkManual[0].stock_akhir), 5, "Item manual *W-* tidak boleh dinolkan");

    // Pastikan balance_drift TIDAK muncul palsu untuk 3302172 karena seluruh out_vhp dikecualikan dari saldo VHP
    const driftAlerts = await db.$queryRaw<{ item_code: string; category: string }[]>`
      SELECT item_code, category FROM public.vhp_inventory_audit_alerts
      WHERE property_id = ${propertyId}::uuid AND period_month = ${periodMonth}::date
        AND item_code = '3302172' AND category = 'balance_drift'
    `;
    assert.equal(driftAlerts.length, 0, "out_vhp tidak boleh memicu balance_drift palsu terhadap saldo VHP");

    // Tambah out_vhp BARU -> stock_akhir turun jadi -3, tetapi balance_drift tetap 0 (seluruh out_vhp dikecualikan)
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_movements (
        property_id, store, period_month, movement_date, item_code, day, qty_in, qty_out, location, note, movement_kind, vhp_source_hash
      )
      VALUES (${propertyId}::uuid, 'sg_food', ${periodMonth}::date, ${todayWib}::date, '3302172', ${adjDay}::smallint, null, 1, 'Otomatis Kasir', 'POS baru', 'out_vhp', 'pos:new:3302172')
    `;
    await db.$executeRaw`SELECT public.recalc_web_stock_month(${propertyId}::uuid, 'sg_food', ${periodMonth}::date)`;
    const res2 = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({
        ...auditPayload,
        fetched_at: new Date(Date.now() + 5000).toISOString(),
        streams: {
          inventory_audit: {
            ...auditPayload.streams.inventory_audit!,
            balances: [
              ...auditPayload.streams.inventory_audit!.balances,
            ],
          },
        },
      }),
      propertyId,
      db,
    );
    assert.equal(res2.ok, true);
    const sgAfter = await db.$queryRaw<{ stock_akhir: string }[]>`
      SELECT stock_akhir::text FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND store = 'sg_food' AND period_month = ${periodMonth}::date AND item_code = '3302172'
    `;
    assert.equal(Number(sgAfter[0].stock_akhir), -3, "out_vhp baru tetap aktif memotong stok akhir secara live");
    const driftAfter = await db.$queryRaw<{ item_code: string }[]>`
      SELECT item_code FROM public.vhp_inventory_audit_alerts
      WHERE property_id = ${propertyId}::uuid AND period_month = ${periodMonth}::date
        AND item_code = '3302172' AND category = 'balance_drift'
    `;
    assert.equal(driftAfter.length, 0, "seluruh out_vhp tetap dikecualikan agar tidak memicu alarm palsu");

    // 4. Uji opening_hints: saat receiving/transfer membuat item BARU dalam batch operasional, item baru memakai opening VHP, sementara item lama tetap terjaga
    const opWithHintsPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: periodMonth,
      period_end: todayWib,
      business_date: todayWib,
      fetched_at: new Date(Date.now() + 9000).toISOString(),
      opening_hints: [
        { store_no: "01", item_code: "1100001", opening_qty: 999 }, // item lama -> WAJIB diabaikan!
        { store_no: "29", item_code: "1100777", opening_qty: 7.25 }, // item baru yang menerima transfer di batch sama!
      ],
      streams: {
        inventory_transfers: {
          date_from: periodMonth,
          date_to: todayWib,
          full_period_covered: false,
          items: [
            {
              transfer_date: todayWib,
              doc_no: "TF-HINT-01",
              from_store_no: "01",
              to_store_no: "29",
              item_code: "1100777",
              qty: 2,
              amount: 20_000,
              unit_price: 10_000,
            },
          ],
        },
      },
    });
    const resHint = await ingestVhpCloudPayload(opWithHintsPayload, propertyId, db);
    assert.equal(resHint.ok, true);
    const oldItemAfterHint = await db.$queryRaw<{ stock_awal: string }[]>`
      SELECT stock_awal::text FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND store = 'main' AND period_month = ${periodMonth}::date AND item_code = '1100001'
    `;
    assert.equal(Number(oldItemAfterHint[0].stock_awal), 20, "opening_hints pada stream transfer tidak boleh mengubah stok awal barang lama (tetap 20, bukan 999)");
    const newHintItem = await db.$queryRaw<{ stock_awal: string; total_transfer_in: string; stock_akhir: string; opening_locked: boolean }[]>`
      SELECT stock_awal::text, total_transfer_in::text, stock_akhir::text, opening_locked FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND store = 'sg_food' AND period_month = ${periodMonth}::date AND item_code = '1100777'
    `;
    assert.equal(Number(newHintItem[0].stock_awal), 7.25, "Barang baru yang lahir dari transfer wajib mendapat opening_qty VHP via opening_hints");
    assert.equal(newHintItem[0].opening_locked, true, "Barang baru dengan stok awal non-nol VHP wajib terkunci opening_locked agar aman dari rollover bulan sebelumnya");
    assert.equal(Number(newHintItem[0].total_transfer_in), 2);
    assert.equal(Number(newHintItem[0].stock_akhir), 9.25);

    // 5. Regresi ADR-015 Jalur A (tanggal 1-8 vs tanggal 9+):
    //    - Pada tgl 1-8 (hari <= 8): transfer VHP tgl 5 hanya masuk vhp_transfer_staging (guard melindungi input manual).
    //    - Pada tgl >= 9 (hari >= 9): VHP menjadi acuan tunggal; transfer VHP tgl 5 otomatis diposting sebagai vhp_sync,
    //      sedangkan web_manual yang cocok pada kunci sama otomatis direkonsiliasi (reconciled_by_transfer_id) tanpa menghapus baris manual.
    const isDay1To8Today = Number(todayWib.slice(8, 10)) <= 8;
    const day5Date = `${periodMonth.slice(0, 7)}-05`;
    const day6Date = `${periodMonth.slice(0, 7)}-06`;
    const day10Date = `${periodMonth.slice(0, 7)}-10`;
    const day1To8GuardPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: periodMonth,
      period_end: day10Date,
      business_date: day10Date,
      fetched_at: new Date(Date.now() + 15000).toISOString(),
      streams: {
        inventory_transfers: {
          date_from: periodMonth,
          date_to: day10Date,
          full_period_covered: false,
          items: [
            {
              transfer_date: day5Date,
              doc_no: "TF-DAY5-GUARD",
              from_store_no: "01",
              to_store_no: "29",
              item_code: "1100001",
              qty: 3,
              amount: 30_000,
              unit_price: 10_000,
            },
            {
              transfer_date: day10Date,
              doc_no: "TF-DAY10-OK",
              from_store_no: "01",
              to_store_no: "29",
              item_code: "1100001",
              qty: 1,
              amount: 10_000,
              unit_price: 10_000,
            },
          ],
        },
      },
    });
    const resGuard = await ingestVhpCloudPayload(day1To8GuardPayload, propertyId, db);
    assert.equal(resGuard.ok, true);
    const stagingDay5 = await db.$queryRaw<{ qty: string; item_name: string }[]>`
      SELECT qty::text, item_name FROM public.vhp_transfer_staging
      WHERE property_id = ${propertyId}::uuid
        AND transfer_date = ${day5Date}::date
        AND item_code = '1100001'
    `;
    assert.equal(stagingDay5.length, 1, "transfer VHP tgl 5 wajib dicerminkan ke vhp_transfer_staging");
    assert.equal(Number(stagingDay5[0].qty), 3);
    const postedDay5Vhp = await db.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.sheet_stock_transfers
      WHERE property_id = ${propertyId}::uuid
        AND transfer_date = ${day5Date}::date
        AND item_code = '1100001'
        AND source = 'vhp_sync'
        AND status = 'posted'
    `;
    assert.equal(
      postedDay5Vhp[0].c,
      isDay1To8Today ? 0 : 1,
      isDay1To8Today
        ? "pada tgl 1-8 transfer VHP tgl 5 ditahan di staging"
        : "pada tgl >= 9 (ADR-015) transfer VHP tgl 5 wajib otomatis diposting sebagai vhp_sync",
    );
    const postedDay10Vhp = await db.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.sheet_stock_transfers
      WHERE property_id = ${propertyId}::uuid
        AND transfer_date = ${day10Date}::date
        AND item_code = '1100001'
        AND source = 'vhp_sync'
        AND status = 'posted'
    `;
    assert.equal(postedDay10Vhp[0].c, 1, "transfer VHP tgl >= 9 tetap auto-post seperti biasa");

    // 6. Regresi ADR-015 auto-rekonsiliasi & anti-prune lintas tanggal:
    //    mencatat Outgoing manual tgl 5 (cocok kunci VHP) dan tgl 6 (hanya manual) + vhp_sync historis tgl 2.
    const day2Date = `${periodMonth.slice(0, 7)}-02`;
    if (isDay1To8Today) {
      await db.$executeRaw`
        INSERT INTO public.sheet_stock_transfers (
          property_id, period_month, transfer_date, from_store, to_store,
          item_code, item_name, unit, qty, doc_no, status, source, vhp_source_hash
        )
        VALUES (
          ${propertyId}::uuid, ${periodMonth}::date, ${day2Date}::date, 'main', 'sg_food',
          '1100001', 'Bawang Putih', 'Kg', 4, 'TF-DAY2-HIST', 'posted', 'vhp_sync',
          (SELECT vhp_source_hash FROM public.vhp_transfer_staging WHERE property_id = ${propertyId}::uuid AND transfer_date = ${day5Date}::date AND item_code = '1100001' LIMIT 1) || '-day2'
        )
      `;
    }
    const insertedManualDay5 = await db.$queryRaw<{ id: string }[]>`
      INSERT INTO public.sheet_stock_transfers (
        property_id, period_month, transfer_date, from_store, to_store,
        item_code, item_name, unit, qty, doc_no, status, source, created_by_username
      )
      VALUES (
        ${propertyId}::uuid, ${periodMonth}::date, ${day5Date}::date, 'main', 'sg_food',
        '1100001', 'Bawang Putih', 'Kg', 3, 'MAN-DAY5', 'posted', 'web_manual', 'gita'
      )
      RETURNING id::text AS id
    `;
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_movements (
        property_id, store, period_month, movement_date, item_code, day,
        qty_out, location, movement_kind, transfer_id, counterparty_store
      )
      VALUES (
        ${propertyId}::uuid, 'main', ${periodMonth}::date, ${day5Date}::date, '1100001', 5,
        3, 'Outgoing ke sg_food', 'transfer_out', ${insertedManualDay5[0].id}::uuid, 'sg_food'
      )
    `;
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_movements (
        property_id, store, period_month, movement_date, item_code, day,
        qty_in, movement_kind, transfer_id, counterparty_store
      )
      VALUES (
        ${propertyId}::uuid, 'sg_food', ${periodMonth}::date, ${day5Date}::date, '1100001', 5,
        3, 'transfer_in', ${insertedManualDay5[0].id}::uuid, 'main'
      )
    `;
    const insertedManualDay6 = await db.$queryRaw<{ id: string }[]>`
      INSERT INTO public.sheet_stock_transfers (
        property_id, period_month, transfer_date, from_store, to_store,
        item_code, item_name, unit, qty, doc_no, status, source, created_by_username
      )
      VALUES (
        ${propertyId}::uuid, ${periodMonth}::date, ${day6Date}::date, 'main', 'sg_food',
        '1100001', 'Bawang Putih', 'Kg', 2, 'MAN-DAY6-ONLY', 'posted', 'web_manual', 'fadli'
      )
      RETURNING id::text AS id
    `;
    // Ambil hash kanonis yang dihasilkan ingest untuk TF-DAY2-HIST dengan menyinkronkan dulu full_period_covered: false
    const day2SeedPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: periodMonth,
      period_end: day10Date,
      business_date: day10Date,
      fetched_at: new Date(Date.now() + 20000).toISOString(),
      streams: {
        inventory_transfers: {
          date_from: periodMonth,
          date_to: day10Date,
          full_period_covered: false,
          items: [
            {
              transfer_date: day2Date,
              doc_no: "TF-DAY2-HIST",
              from_store_no: "01",
              to_store_no: "29",
              item_code: "1100001",
              qty: 4,
              amount: 40_000,
              unit_price: 10_000,
            },
          ],
        },
      },
    });
    const resSeedDay2 = await ingestVhpCloudPayload(day2SeedPayload, propertyId, db);
    assert.equal(resSeedDay2.ok, true);
    if (isDay1To8Today) {
      // Pada tgl 1-8, samakan vhp_source_hash baris historis tgl 2 dengan hash kanonis di staging lalu jalankan full_period_covered: true
      await db.$executeRaw`
        UPDATE public.sheet_stock_transfers
        SET vhp_source_hash = (
          SELECT vhp_source_hash FROM public.vhp_transfer_staging
          WHERE property_id = ${propertyId}::uuid AND transfer_date = ${day2Date}::date AND doc_no = 'TF-DAY2-HIST'
          LIMIT 1
        )
        WHERE property_id = ${propertyId}::uuid AND transfer_date = ${day2Date}::date AND doc_no = 'TF-DAY2-HIST' AND source = 'vhp_sync'
      `;
    }
    const fullSyncWithDay5Manual = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: periodMonth,
      period_end: day10Date,
      business_date: day10Date,
      fetched_at: new Date(Date.now() + 25000).toISOString(),
      streams: {
        inventory_transfers: {
          date_from: periodMonth,
          date_to: day10Date,
          full_period_covered: true,
          items: [
            {
              transfer_date: day2Date,
              doc_no: "TF-DAY2-HIST",
              from_store_no: "01",
              to_store_no: "29",
              item_code: "1100001",
              qty: 4,
              amount: 40_000,
              unit_price: 10_000,
            },
            {
              transfer_date: day5Date,
              doc_no: "TF-DAY5-GUARD",
              from_store_no: "01",
              to_store_no: "29",
              item_code: "1100001",
              qty: 3,
              amount: 30_000,
              unit_price: 10_000,
            },
            {
              transfer_date: day10Date,
              doc_no: "TF-DAY10-OK",
              from_store_no: "01",
              to_store_no: "29",
              item_code: "1100001",
              qty: 1,
              amount: 10_000,
              unit_price: 10_000,
            },
          ],
        },
      },
    });
    const resFullPruneCheck = await ingestVhpCloudPayload(fullSyncWithDay5Manual, propertyId, db);
    assert.equal(resFullPruneCheck.ok, true);
    const day2HistSurvives = await db.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.sheet_stock_transfers
      WHERE property_id = ${propertyId}::uuid
        AND transfer_date = ${day2Date}::date
        AND doc_no = 'TF-DAY2-HIST'
        AND source = 'vhp_sync'
        AND status = 'posted'
    `;
    assert.equal(
      day2HistSurvives[0].c,
      1,
      "Outgoing manual tgl 5 TIDAK boleh memicu prune terhadap transfer vhp_sync historis tgl 2 pada rute & barang yang sama",
    );
    if (!isDay1To8Today) {
      const manualDay5State = await db.$queryRaw<{ reconciled_by_transfer_id: string | null }[]>`
        SELECT reconciled_by_transfer_id::text AS reconciled_by_transfer_id
        FROM public.sheet_stock_transfers
        WHERE id = ${insertedManualDay5[0].id}::uuid
      `;
      assert.ok(
        manualDay5State[0]?.reconciled_by_transfer_id,
        "Pada tgl >= 9, baris web_manual tgl 5 yang cocok kunci VHP wajib otomatis ditandai reconciled_by_transfer_id (tanpa dihapus)",
      );
      const manualDay5MovsUnreconciled = await db.$queryRaw<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.sheet_hk_movements
        WHERE transfer_id = ${insertedManualDay5[0].id}::uuid
          AND reconciled_by_movement_id IS NULL
      `;
      assert.equal(
        manualDay5MovsUnreconciled[0].c,
        0,
        "Pasangan movement web_manual tgl 5 wajib ditandai reconciled_by_movement_id agar 0 hitung ganda",
      );
      const manualDay6State = await db.$queryRaw<{ reconciled_by_transfer_id: string | null }[]>`
        SELECT reconciled_by_transfer_id::text AS reconciled_by_transfer_id
        FROM public.sheet_stock_transfers
        WHERE id = ${insertedManualDay6[0].id}::uuid
      `;
      assert.equal(
        manualDay6State[0]?.reconciled_by_transfer_id,
        null,
        "Baris web_manual tgl 6 yang tidak ada di VHP wajib tetap aktif (reconciled_by_transfer_id IS NULL)",
      );
      const autoReconcileAudits = await db.$queryRaw<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.sheet_audit_logs
        WHERE property_id = ${propertyId}::uuid
          AND action = 'transfer_reconcile'
          AND actor_username = 'system:vhp-transfer'
          AND (after_data->>'auto_reconcile')::boolean = true
      `;
      assert.ok(
        autoReconcileAudits[0].c >= 2,
        "Auto-rekonsiliasi ADR-015 wajib tercatat pada sheet_audit_logs (action=transfer_reconcile, auto_reconcile=true)",
      );

      // Kasus batas kritis: transfer VHP tgl 5 yang sudah merekonsiliasi web_manual diedit qty-nya (3 -> 4, hash berubah)
      // sehingga baris vhp_sync lama dipangkas (ON DELETE SET NULL) sambil baris vhp_sync baru diposting pada transaksi sama.
      // Baris web_manual tgl 5 WAJIB langsung direkonsiliasi ulang ke vhp_sync baru pada siklus yang sama (0 hitung ganda!).
      const editedVhpDay5Payload = vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        property_id: propertyId,
        period_start: periodMonth,
        period_end: day10Date,
        business_date: day10Date,
        fetched_at: new Date(Date.now() + 30000).toISOString(),
        streams: {
          inventory_transfers: {
            date_from: periodMonth,
            date_to: day10Date,
            full_period_covered: true,
            items: [
              {
                transfer_date: day2Date,
                doc_no: "TF-DAY2-HIST",
                from_store_no: "01",
                to_store_no: "29",
                item_code: "1100001",
                qty: 4,
                amount: 40_000,
                unit_price: 10_000,
              },
              {
                transfer_date: day5Date,
                doc_no: "TF-DAY5-GUARD",
                from_store_no: "01",
                to_store_no: "29",
                item_code: "1100001",
                qty: 4,
                amount: 40_000,
                unit_price: 10_000,
              },
              {
                transfer_date: day10Date,
                doc_no: "TF-DAY10-OK",
                from_store_no: "01",
                to_store_no: "29",
                item_code: "1100001",
                qty: 1,
                amount: 10_000,
                unit_price: 10_000,
              },
            ],
          },
        },
      });
      const resEditedDay5 = await ingestVhpCloudPayload(editedVhpDay5Payload, propertyId, db);
      assert.equal(resEditedDay5.ok, true);
      const manualDay5AfterEdit = await db.$queryRaw<{ reconciled_by_transfer_id: string | null }[]>`
        SELECT reconciled_by_transfer_id::text AS reconciled_by_transfer_id
        FROM public.sheet_stock_transfers
        WHERE id = ${insertedManualDay5[0].id}::uuid
      `;
      assert.ok(
        manualDay5AfterEdit[0]?.reconciled_by_transfer_id,
        "Setelah transfer VHP diedit (prune lama + insert baru), web_manual tgl 5 wajib tetap ter-reconcile ke VHP baru dalam transaksi yang sama",
      );
      const manualDay5MovsAfterEdit = await db.$queryRaw<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.sheet_hk_movements
        WHERE transfer_id = ${insertedManualDay5[0].id}::uuid
          AND reconciled_by_movement_id IS NULL
      `;
      assert.equal(
        manualDay5MovsAfterEdit[0].c,
        0,
        "Pasangan movement web_manual tgl 5 tidak boleh aktif kembali (hitung ganda) setelah transfer VHP pasangannya diedit",
      );
      const activeDay5Total = await db.$queryRaw<{ tot: string }[]>`
        SELECT coalesce(sum(qty_out), 0)::text AS tot
        FROM public.sheet_hk_movements
        WHERE property_id = ${propertyId}::uuid
          AND store = 'main'
          AND movement_date = ${day5Date}::date
          AND item_code = '1100001'
          AND movement_kind = 'transfer_out'
          AND reconciled_by_movement_id IS NULL
      `;
      assert.equal(
        Number(activeDay5Total[0].tot),
        4,
        "Total aktif transfer_out tgl 5 wajib tepat 4 (bukan 4 + 3 = 7 hitung ganda)",
      );
    }
  } finally {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.allow_sheet_audit_log_admin_delete', 'I_UNDERSTAND_DIRECT_SQL_ONLY', true)",
      );
      await tx.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
    });
  }
});

test("inventory-audit auto-sync Stok Awal: 6 barang sisa kode sementara -> 0, penyesuaian Pak Trian tgl 1-8, proteksi WIP/*W-*/partial/arsip, idempoten", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP tidak terpasang di DB uji.");
    return;
  }
  const hasTables = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT (
      to_regclass('public.vhp_inventory_audit_alerts') IS NOT NULL
      AND to_regclass('public.sheet_hk_items') IS NOT NULL
      AND to_regclass('public.vhp_master_items') IS NOT NULL
    ) AS ok
  `;
  if (!hasTables[0]?.ok) {
    t.skip("Tabel stok/audit inventaris belum terpasang.");
    return;
  }

  const todayWib = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  const periodMonth = `${todayWib.slice(0, 7)}-01`;
  const closedPastMonth = "2026-10-01";
  const code = `TEST-OPENING-AUTO-SYNC-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code) VALUES ('Uji Auto-Sync Stok Awal VHP', ${code}) RETURNING id::text AS id
  `;
  const propertyId = created[0].id;

  try {
    const stores = ["bar", "sg_food", "banquet", "dbc", "main", "hk", "kitchen", "bev"] as const;
    for (const store of stores) {
      await db.$executeRaw`
        INSERT INTO public.sheet_hk_months (
          property_id, store, period_month, sheet_name, content_hash, item_count, total_value, input_mode
        )
        VALUES
          (${propertyId}::uuid, ${store}, ${periodMonth}::date, ${store}, ${`web:${periodMonth}:1`}, 0, 0, 'web'),
          (${propertyId}::uuid, ${store}, ${closedPastMonth}::date, ${store}, ${`web:${closedPastMonth}:1`}, 0, 0, 'web')
        ON CONFLICT (property_id, store, period_month) DO NOTHING
      `;
    }

    await db.$executeRaw`
      INSERT INTO public.vhp_master_items (
        property_id, item_code, item_name, main_group_no, subgroup_no, unit, content, vk_preis, ek_aktuell, ek_letzter, is_active
      )
      VALUES
        (${propertyId}::uuid, '2200008', 'Sprite Slim 250Ml', 2, 200, 'Can', 250, 4712.5, 4712.5, 4712.5, true),
        (${propertyId}::uuid, '2201058', 'Gilbey''s Dry Gin 700ml', 2, 201, 'Btl', 700, 150000, 150000, 150000, true),
        (${propertyId}::uuid, '1108010', 'Tuna Can @185gr', 1, 108, 'Can', 185, 22000, 22000, 22000, true),
        (${propertyId}::uuid, '3324036', 'Ice Tong Kecil', 3, 324, 'Pcs', 1, 15000, 15000, 15000, true),
        (${propertyId}::uuid, '2201202', 'Syrup Monin Grenadine 700Ml', 2, 201, 'Btl', 700, 185000, 185000, 185000, true),
        (${propertyId}::uuid, '1104002', 'Bawang Merah', 1, 104, 'Kg', 1000, 42000, 42000, 42000, true),
        (${propertyId}::uuid, '1100001', 'Ayam Fillet', 1, 100, 'Kg', 1000, 45000, 45000, 45000, true)
    `;

    // Seed 6 barang sisa kode sementara (memakai kode resmi VHP dengan opening_locked=true seperti kondisi produksi)
    // + 1 barang penyesuaian Pak Trian + 1 barang cocok + 1 manual *W-* + 1 semi_finished WIP + 1 gudang non-VHP (bev) + 1 bulan arsip lampau
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_items (
        property_id, store, period_month, row_no, item_code, item_name, unit, content, item_section,
        stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
        average_price, last_price, stock_value, version, opening_locked, price_locked, metadata_locked
      )
      VALUES
        (${propertyId}::uuid, 'bar', ${periodMonth}::date, 1, '2200008', 'Sprite Slim 250Ml', 'Can', 250, 'standard', 15, 0, 0, 0, 0, 15, null, null, null, 1, true, false, true),
        (${propertyId}::uuid, 'bar', ${periodMonth}::date, 2, '2201058', 'Gilbey''s Dry Gin 700ml', 'Btl', 700, 'standard', 1, 0, 0, 0, 0, 1, null, null, null, 1, true, false, true),
        (${propertyId}::uuid, 'sg_food', ${periodMonth}::date, 1, '1108010', 'Tuna Can @185gr', 'Can', 185, 'standard', 1, 0, 0, 0, 0, 1, null, null, null, 1, true, false, true),
        (${propertyId}::uuid, 'banquet', ${periodMonth}::date, 1, '3324036', 'Ice Tong Kecil', 'Pcs', 1, 'standard', 1, 0, 0, 0, 0, 1, null, null, null, 1, true, false, true),
        (${propertyId}::uuid, 'dbc', ${periodMonth}::date, 1, '2201202', 'Syrup Monin Grenadine 700Ml', 'Btl', 700, 'standard', 0.9, 0, 0, 0, 0, 0.9, 185000, 185000, 166500, 1, true, false, false),
        (${propertyId}::uuid, 'dbc', ${periodMonth}::date, 2, '1104002', 'Bawang Merah', 'Kg', 1000, 'standard', 0.03, 0, 0, 0, 0, 0.03, 42000, 42000, 1260, 1, true, false, false),
        (${propertyId}::uuid, 'main', ${periodMonth}::date, 1, '1100001', 'Ayam Fillet', 'Kg', 1000, 'standard', 10, 0, 0, 0, 0, 10, 45000, 45000, 450000, 1, true, false, false),
        (${propertyId}::uuid, 'kitchen', ${periodMonth}::date, 1, '1104002', 'Bawang Merah', 'Kg', 1000, 'standard', 0.68, 0, 0, 0, 0, 0.68, 42000, 42000, 28560, 1, true, false, false),
        (${propertyId}::uuid, 'kitchen', ${periodMonth}::date, 2, '9900001', 'Saus Base WIP', 'Kg', 1, 'semi_finished', 3.5, 0, 0, 0, 0, 3.5, null, null, null, 1, true, false, false),
        (${propertyId}::uuid, 'hk', ${periodMonth}::date, 1, 'HKW-MANUAL-01', 'Sapu Manual', 'Pcs', 1, 'standard', 5, 0, 0, 0, 0, 5, null, null, null, 1, true, false, false),
        (${propertyId}::uuid, 'bev', ${periodMonth}::date, 1, '2200008', 'Sprite Slim 250Ml', 'Can', 250, 'standard', 7, 0, 0, 0, 0, 7, null, null, null, 1, true, false, false),
        (${propertyId}::uuid, 'bar', ${closedPastMonth}::date, 1, '2200008', 'Sprite Slim 250Ml', 'Can', 250, 'standard', 15, 0, 0, 0, 0, 15, null, null, null, 1, true, false, true)
    `;

    // Tambah 1 mutasi out_vhp di DBC Bawang Merah agar terbukti mutasi berjalan tetap utuh saat stock_awal disesuaikan ke 0
    const movDay = Number(todayWib.slice(8, 10));
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_movements (
        property_id, store, period_month, movement_date, item_code, day, qty_in, qty_out, location, note, movement_kind, vhp_source_hash
      )
      VALUES (
        ${propertyId}::uuid, 'dbc', ${periodMonth}::date, ${todayWib}::date, '1104002', ${movDay}::smallint, null, 0.025, 'Otomatis Kasir', 'POS', 'out_vhp', 'pos:dbc:1104002'
      )
    `;
    await db.$executeRaw`SELECT public.recalc_web_stock_month(${propertyId}::uuid, 'dbc', ${periodMonth}::date)`;

    // 1. Uji snapshot parsial (full_vhp_snapshot = false) -> TIDAK boleh menolkan satu pun barang
    const partialRes = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        property_id: propertyId,
        period_start: periodMonth,
        period_end: todayWib,
        business_date: todayWib,
        fetched_at: new Date().toISOString(),
        streams: {
          inventory_audit: {
            business_date: todayWib,
            period_month: periodMonth,
            full_vhp_snapshot: false,
            balances: [
              { store_no: "01", item_code: "1100001", opening_qty: 14.5, in_qty: 0, out_qty: 0, actual_qty: 14.5 },
            ],
          },
        },
      }),
      propertyId,
      db,
    );
    assert.equal(partialRes.ok, true);
    const barAfterPartial = await db.$queryRaw<{ stock_awal: string }[]>`
      SELECT stock_awal::text FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND store = 'bar' AND period_month = ${periodMonth}::date AND item_code = '2200008'
    `;
    assert.equal(Number(barAfterPartial[0].stock_awal), 15, "Snapshot parsial tidak boleh mengubah stock_awal");

    // 2. Uji full_vhp_snapshot = true (simulasi Tarik Data Sekarang / GitHub Actions malam):
    //    6 barang sisa kode sementara semuanya 0 di gudang VHP terkait (absen dari balances),
    //    Main Store Ayam Fillet disesuaikan Pak Trian 10 -> 14.5, Kitchen Bawang Merah tetap 0.68.
    const fullAuditPayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: periodMonth,
      period_end: todayWib,
      business_date: todayWib,
      fetched_at: new Date(Date.now() + 2000).toISOString(),
      streams: {
        inventory_audit: {
          business_date: todayWib,
          period_month: periodMonth,
          full_vhp_snapshot: true,
          balances: [
            { store_no: "01", item_code: "1100001", opening_qty: 14.5, in_qty: 0, out_qty: 0, actual_qty: 14.5 },
            { store_no: "03", item_code: "1104002", opening_qty: 0.68, in_qty: 0, out_qty: 0, actual_qty: 0.68 },
          ],
        },
      },
    });
    const run1 = await ingestVhpCloudPayload(fullAuditPayload, propertyId, db);
    assert.equal(run1.ok, true);
    if (!run1.ok) return;
    assert.equal(run1.inventoryAuditMutated, true);
    assert.equal(run1.counts.auditOpeningUpdated, 7, "6 barang ke 0 + 1 barang (1100001) ke 14.5 = 7 penyesuaian");

    const rowsAfterRun1 = await db.$queryRaw<{ store: string; item_code: string; stock_awal: string; stock_akhir: string; version: number; opening_locked: boolean }[]>`
      SELECT store, item_code, stock_awal::text, stock_akhir::text, version, opening_locked
      FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND period_month = ${periodMonth}::date
    `;
    const findRow = (store: string, itemCode: string) =>
      rowsAfterRun1.find((r) => r.store === store && r.item_code === itemCode);

    // 6 barang dari permintaan pemilik semuanya otomatis menjadi 0
    assert.equal(Number(findRow("bar", "2200008")?.stock_awal), 0);
    assert.equal(Number(findRow("bar", "2200008")?.stock_akhir), 0);
    assert.equal(Number(findRow("bar", "2201058")?.stock_awal), 0);
    assert.equal(Number(findRow("sg_food", "1108010")?.stock_awal), 0);
    assert.equal(Number(findRow("banquet", "3324036")?.stock_awal), 0);
    assert.equal(Number(findRow("dbc", "2201202")?.stock_awal), 0);
    assert.equal(Number(findRow("dbc", "1104002")?.stock_awal), 0);
    assert.equal(Number(findRow("dbc", "1104002")?.stock_akhir), -0.025, "Mutasi out_vhp 0.025 di DBC wajib tetap utuh");

    // Penyesuaian Pak Trian naik 10 -> 14.5 + barang cocok tetap 0.68 (version tidak naik sia-sia)
    assert.equal(Number(findRow("main", "1100001")?.stock_awal), 14.5);
    assert.equal(Number(findRow("main", "1100001")?.stock_akhir), 14.5);
    assert.equal(Number(findRow("kitchen", "1104002")?.stock_awal), 0.68);
    assert.equal(findRow("kitchen", "1104002")?.version, 1, "Barang yang sudah cocok tidak boleh di-update sia-sia");

    // Proteksi WIP, *W-*, dan gudang non-VHP (bev)
    assert.equal(Number(findRow("kitchen", "9900001")?.stock_awal), 3.5, "Item semi_finished WIP wajib dilindungi");
    assert.equal(Number(findRow("hk", "HKW-MANUAL-01")?.stock_awal), 5, "Item kode sementara *W-* wajib dilindungi");
    assert.equal(Number(findRow("bev", "2200008")?.stock_awal), 7, "Gudang non-VHP (bev) wajib dilindungi");

    // 0 alert opening_mismatch untuk ke-6 barang + 1100001 pasca penyesuaian
    const openingAlerts = await db.$queryRaw<{ store: string; item_code: string }[]>`
      SELECT store, item_code FROM public.vhp_inventory_audit_alerts
      WHERE property_id = ${propertyId}::uuid
        AND period_month = ${periodMonth}::date
        AND category = 'opening_mismatch'
        AND item_code IN ('2200008', '2201058', '1108010', '3324036', '2201202', '1104002', '1100001')
        AND store <> 'bev'
    `;
    assert.equal(openingAlerts.length, 0, "Tidak boleh ada sisa opening_mismatch untuk 6 barang & 1100001 setelah auto-sync");

    // Audit log wajib tercatat untuk penyesuaian stok awal
    const auditLogs = await db.$queryRaw<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.sheet_audit_logs
      WHERE property_id = ${propertyId}::uuid
        AND actor_username = 'system:vhp-audit-sync'
        AND action = 'item_update'
    `;
    assert.equal(auditLogs[0].c, 5, "5 gudang tersentuh (banquet, bar, dbc, main, sg_food) wajib tercatat di sheet_audit_logs");

    // 3. Tarikan kedua identik -> 100% idempoten (0 update, idempotentHit = true) & tidak menyisakan auditOpeningUpdated basi di all.summary.counts
    const run2 = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({
        ...fullAuditPayload,
        fetched_at: new Date(Date.now() + 4000).toISOString(),
      }),
      propertyId,
      db,
    );
    assert.equal(run2.ok, true);
    if (!run2.ok) return;
    assert.equal(run2.idempotentHit, true, "Tarikan kedua dengan saldo VHP identik wajib idempotentHit=true");
    assert.equal(run2.inventoryAuditMutated, false);
    assert.equal(run2.counts.auditOpeningUpdated, undefined);
    const allSyncAfterRun2 = await db.$queryRaw<{ summary: { counts?: Record<string, unknown> } }[]>`
      SELECT summary FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid AND stream = 'all'
    `;
    assert.equal(
      allSyncAfterRun2[0]?.summary?.counts?.auditOpeningUpdated,
      undefined,
      "all.summary.counts tidak boleh menyisakan angka auditOpeningUpdated basi dari tarikan sebelumnya",
    );

    // 3b. Skenario gudang baru dibuka (spa) setelah tarikan pertama dengan mutasi berjalan -> tarikan berikutnya
    //     dengan snapshot VHP identik tetap otomatis menyelaraskan stok awal spa tanpa menimpa mutasi hariannya!
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_months (property_id, store, period_month, sheet_name, content_hash, item_count, total_value, warnings, input_mode, version)
      VALUES (${propertyId}::uuid, 'spa', ${periodMonth}::date, 'Bulan Uji Spa', 'web:test:spa', 1, 0, '[]'::jsonb, 'web', 1)
    `;
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_items (
        property_id, store, period_month, row_no, item_code, item_name, unit, item_section,
        stock_awal, total_in, total_transfer_in, total_out, total_transfer_out, stock_akhir,
        average_price, last_price, stock_value, version, opening_locked, price_locked, metadata_locked
      ) VALUES (
        ${propertyId}::uuid, 'spa', ${periodMonth}::date, 1, '1108010', 'Tuna Can @185gr', 'Can', 'standard',
        5, 0, 0, 2, 0, 3, NULL, NULL, NULL, 1, true, false, false
      )
    `;
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_movements (
        property_id, store, period_month, movement_date, item_code, day, qty_in, qty_out,
        location, note, movement_kind
      ) VALUES (
        ${propertyId}::uuid, 'spa', ${periodMonth}::date, ${todayWib}::date, '1108010', ${Number(todayWib.slice(8, 10))}::smallint,
        NULL, 2, 'Spa', 'Pemakaian harian spa', 'out_usage'
      )
    `;
    const run2b = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({
        ...fullAuditPayload,
        fetched_at: new Date(Date.now() + 5000).toISOString(),
      }),
      propertyId,
      db,
    );
    assert.equal(run2b.ok, true);
    if (!run2b.ok) return;
    assert.equal(run2b.idempotentHit, false, "Gudang baru dibuka dengan selisih stok awal wajib memicu penyesuaian walau payload VHP identik");
    assert.equal(run2b.counts.auditOpeningUpdated, 1);
    const spaAfterSync = await db.$queryRaw<{ stock_awal: string; total_out: string; stock_akhir: string }[]>`
      SELECT stock_awal::text, total_out::text, stock_akhir::text FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND store = 'spa' AND period_month = ${periodMonth}::date AND item_code = '1108010'
    `;
    assert.equal(Number(spaAfterSync[0].stock_awal), 0);
    assert.equal(Number(spaAfterSync[0].total_out), 2, "Mutasi pemakaian harian spa wajib tetap utuh");
    assert.equal(Number(spaAfterSync[0].stock_akhir), -2);

    // 4. Simulasi Pak Trian merevisi lagi stok akhir di VHP (14.5 -> 12.25) -> tarikan ketiga langsung ikut berubah!
    const run3 = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({
        ...fullAuditPayload,
        fetched_at: new Date(Date.now() + 6000).toISOString(),
        streams: {
          inventory_audit: {
            business_date: todayWib,
            period_month: periodMonth,
            full_vhp_snapshot: true,
            balances: [
              { store_no: "01", item_code: "1100001", opening_qty: 12.25, in_qty: 0, out_qty: 0, actual_qty: 12.25 },
              { store_no: "03", item_code: "1104002", opening_qty: 0.68, in_qty: 0, out_qty: 0, actual_qty: 0.68 },
            ],
          },
        },
      }),
      propertyId,
      db,
    );
    assert.equal(run3.ok, true);
    if (!run3.ok) return;
    assert.equal(run3.counts.auditOpeningUpdated, 1);
    const mainAfterRun3 = await db.$queryRaw<{ stock_awal: string; stock_akhir: string }[]>`
      SELECT stock_awal::text, stock_akhir::text FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND store = 'main' AND period_month = ${periodMonth}::date AND item_code = '1100001'
    `;
    assert.equal(Number(mainAfterRun3[0].stock_awal), 12.25);
    assert.equal(Number(mainAfterRun3[0].stock_akhir), 12.25);

    // 5. Bulan arsip lampau (2026-10-01) TIDAK boleh disentuh meski dikirim full_vhp_snapshot=true
    const closedRes = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({
        source: "vhp_cloud_readonly",
        readonly_enforced: true,
        property_id: propertyId,
        period_start: closedPastMonth,
        period_end: "2026-10-31",
        business_date: todayWib,
        fetched_at: new Date(Date.now() + 8000).toISOString(),
        streams: {
          inventory_audit: {
            business_date: todayWib,
            period_month: closedPastMonth,
            full_vhp_snapshot: true,
            balances: [
              { store_no: "01", item_code: "1100001", opening_qty: 1, in_qty: 0, out_qty: 0, actual_qty: 1 },
            ],
          },
        },
      }),
      propertyId,
      db,
    );
    assert.equal(closedRes.ok, true);
    const closedBar = await db.$queryRaw<{ stock_awal: string }[]>`
      SELECT stock_awal::text FROM public.sheet_hk_items
      WHERE property_id = ${propertyId}::uuid AND store = 'bar' AND period_month = ${closedPastMonth}::date AND item_code = '2200008'
    `;
    assert.equal(Number(closedBar[0].stock_awal), 15, "Bulan arsip lampau tidak boleh diubah oleh auto-sync VHP");
  } finally {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.allow_sheet_audit_log_admin_delete', 'I_UNDERSTAND_DIRECT_SQL_ONLY', true)",
      );
      await tx.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
    });
  }
});

test("ingestVhpCloudPayload: live_room_day tersimpan di occupancy, mendeteksi mutasi real-time, & bebas bocor nominal rupiah di getVhpCloudSyncOverview", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP tidak terpasang di DB uji.");
    return;
  }

  const code = `TEST-VHP-LIVE-OCC-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code)
    VALUES ('__test_vhp_live_room_day__', ${code})
    RETURNING id::text AS id
  `;
  const propertyId = created[0].id;

  const baseLive = {
    date: "2026-12-18",
    hotel_ci_date: "2026-12-18",
    paid_by_type: { krakatau: 2, krakatau_suite: 0, sanghyang_deluxe: 9, sanghyang_suite: 0, baduy_condo: 3, baduy_suite: 5 },
    arrivals_by_type: { krakatau: 2, krakatau_suite: 0, sanghyang_deluxe: 9, sanghyang_suite: 0, baduy_condo: 3, baduy_suite: 5 },
    comp_by_type: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
    house_use_by_type: { krakatau: 0, krakatau_suite: 0, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 0, baduy_suite: 0 },
    saleable_by_type: { krakatau: 17, krakatau_suite: 3, sanghyang_deluxe: 22, sanghyang_suite: 2, baduy_condo: 12, baduy_suite: 5 },
    ooo_by_type: { krakatau: 1, krakatau_suite: 1, sanghyang_deluxe: 0, sanghyang_suite: 0, baduy_condo: 2, baduy_suite: 0 },
    available_by_type: { krakatau: 16, krakatau_suite: 2, sanghyang_deluxe: 22, sanghyang_suite: 2, baduy_condo: 10, baduy_suite: 5 },
    saleable_total: 61,
    ooo_total: 4,
    available_total: 57,
    unmapped_paid_rooms: 0,
    unmapped_house_use_rooms: 4,
    paid_total: 19,
    day_use_total: 0,
    arrivals_total: 19,
    stay_over_total: 0,
    comp_total: 0,
    house_use_total: 4,
    paid_pax: 57,
    total_pax: 66,
    room_revenue_local: 19_029_040,
  };

  try {
    const p1: VhpCloudIngestPayloadInput = {
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-12-01",
      period_end: "2026-12-17",
      business_date: "2026-12-19",
      fetched_at: "2026-12-18T18:50:00Z",
      streams: {
        occupancy: {
          pii_masked: true,
          business_date: "2026-12-19",
          summary: {
            total_rooms_registered: 80,
            sleeping_rooms: 61,
            room_categories: 8,
            active_reservations: 121,
            in_house: 23,
            reserved_future: 98,
          },
          live_room_day: baseLive,
        },
      },
    };

    const r1 = await ingestVhpCloudPayload(vhpCloudIngestPayloadSchema.parse(p1), propertyId, db);
    assert.equal(r1.ok, true);
    if (!r1.ok) return;
    assert.equal(r1.occupancyChanged, true);
    assert.equal(r1.idempotentHit, false);

    // 2. Payload identik -> idempoten & occupancyChanged=false
    const r2 = await ingestVhpCloudPayload(vhpCloudIngestPayloadSchema.parse(p1), propertyId, db);
    assert.equal(r2.ok, true);
    if (!r2.ok) return;
    assert.equal(r2.occupancyChanged, false);
    assert.equal(r2.idempotentHit, true);

    // 3. Check-in baru menambah 1 kamar SRD -> occupancyChanged=true & idempotentHit=false
    const p3: VhpCloudIngestPayloadInput = {
      ...p1,
      fetched_at: "2026-12-18T19:00:00Z",
      streams: {
        occupancy: {
          ...p1.streams.occupancy!,
          live_room_day: {
            ...baseLive,
            paid_by_type: { ...baseLive.paid_by_type, sanghyang_deluxe: 10 },
            paid_total: 20,
            room_revenue_local: 19_529_040,
          },
        },
      },
    };
    const r3 = await ingestVhpCloudPayload(vhpCloudIngestPayloadSchema.parse(p3), propertyId, db);
    assert.equal(r3.ok, true);
    if (!r3.ok) return;
    assert.equal(r3.occupancyChanged, true);
    assert.equal(r3.idempotentHit, false);

    // 4. Overview bebas nominal rupiah (room_revenue_local disaring), sementara DB menyimpan lengkap untuk /data-sheets.
    const overview = await getVhpCloudSyncOverview(propertyId, db);
    const liveOverview = (overview.streams.occupancy?.summary as Record<string, unknown> | undefined)?.live_room_day as
      | Record<string, unknown>
      | undefined;
    assert.ok(liveOverview, "overview streams.occupancy.summary.live_room_day wajib ada");
    assert.equal(liveOverview.date, "2026-12-18");
    assert.equal(liveOverview.paid_total, 20);
    assert.equal("room_revenue_local" in liveOverview, false, "overview tidak boleh membocorkan room_revenue_local");

    const dbRow = await db.$queryRaw<{ summary: { live_room_day?: unknown }; last_synced_at: Date | string | null }[]>`
      SELECT summary, last_synced_at FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid AND stream = 'occupancy'
    `;
    const parsedLive = liveRoomDaySchema.parse(dbRow[0]?.summary?.live_room_day);
    assert.equal(parsedLive.room_revenue_local, 19_529_040);
    const hkLiveDay = buildHkVhpRoomDayFromLiveOccupancy(parsedLive, toIsoTimestamp(dbRow[0]?.last_synced_at));
    assert.equal(hkLiveDay.source, "live");
    assert.equal(hkLiveDay.date, "2026-12-18");
    assert.equal(hkLiveDay.paidTotal, 20);
    assert.equal(hkLiveDay.availableTotal, 57);
    assert.ok(hkLiveDay.liveSyncedAt && hkLiveDay.liveSyncedAt.includes("T"), "liveSyncedAt wajib RFC 3339 dari last_synced_at PG");
  } finally {
    await db.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
  }
});

test("ingestVhpCloudPayload: tanggal 1 bulan baru intraday (receiving+transfer) mengisi Daily Inventory tanpa merusak all.period_end atau melahirkan weekly_meetings revenue 0", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP tidak terpasang di DB uji.");
    return;
  }

  const code = `TEST-VHP-DAY1-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code)
    VALUES ('__test_vhp_day1_intraday__', ${code})
    RETURNING id::text AS id
  `;
  const propertyId = created[0].id;
  // Pakai bulan berjalan kalender WIB nyata (agar bulan 'web' tidak ditolak sebagai bulan masa depan oleh guard Daily Inventory).
  const todayWib = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const curMonthStart = `${todayWib.slice(0, 7)}-01`;
  const curDay2 = `${todayWib.slice(0, 7)}-02`;
  const prevEndDate = new Date(`${curMonthStart}T00:00:00Z`);
  prevEndDate.setUTCDate(prevEndDate.getUTCDate() - 1);
  const prevMonthEnd = prevEndDate.toISOString().slice(0, 10);
  const prevMonthStart = `${prevMonthEnd.slice(0, 7)}-01`;

  try {
    // Siapkan gudang Main Store terbuka ('web') pada bulan berjalan agar receiving intraday tanggal 1 langsung terposting.
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_months (property_id, store, period_month, sheet_name, content_hash, item_count, total_value, warnings, input_mode, version)
      VALUES (${propertyId}::uuid, 'main', ${curMonthStart}::date, 'Bulan Berjalan Uji', 'web:test:curmonth', 0, 0, '[]'::jsonb, 'web', 1)
    `;

    // 1. Ingest penuh bulan lalu (Night Audit akhir bulan lalu, bdate = tanggal 1 bulan baru).
    const prevFull: VhpCloudIngestPayloadInput = {
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: prevMonthStart,
      period_end: prevMonthEnd,
      business_date: curMonthStart,
      fetched_at: `${curMonthStart}T01:17:00Z`,
      streams: {
        fo_turnover: {
          report_date: prevMonthEnd,
          grand_total_turnover: { day_net: 10_000_000, day_gross: 12_100_000, mtd_net: 900_000_000, mtd_gross: 1_089_000_000 },
          departments_turnover: [
            {
              dept_no: 0,
              name: "Front Office",
              day_net: 10_000_000,
              day_gross: 12_100_000,
              mtd_net: 900_000_000,
              mtd_gross: 1_089_000_000,
              articles: [{ art_no: 100, description: "Lodging", day_net: 10_000_000, day_gross: 12_100_000, mtd_net: 900_000_000, mtd_gross: 1_089_000_000 }],
            },
          ],
        },
        receiving: {
          date_from: prevMonthStart,
          date_to: prevMonthEnd,
          summary: { reconciled: true, total_debit: 50_000_000, total_credit: 50_000_000, line_count: 1, journal_count: 1, full_period_covered: true, qty_is_physical: true },
          items: [
            { receive_date: prevMonthEnd, art_no: "1100001", description: "Ayam Fillet", unit: "Kg", qty: 50, value: 2_500_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY", store_no: "01", qty_is_physical: true },
          ],
        },
      },
    };
    const rPrev1 = await ingestVhpCloudPayload(vhpCloudIngestPayloadSchema.parse(prevFull), propertyId, db);
    assert.equal(rPrev1.ok, true);
    if (!rPrev1.ok) return;
    assert.equal(rPrev1.idempotentHit, false);

    // 2. Step 2a tanggal 1 bulan baru: POST intraday receiving + transfers saja sebelum Night Audit tanggal 2 berjalan.
    const day1Intraday: VhpCloudIngestPayloadInput = {
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: curMonthStart,
      period_end: curMonthStart,
      business_date: curMonthStart,
      fetched_at: `${curMonthStart}T01:18:00Z`,
      streams: {
        receiving: {
          date_from: curMonthStart,
          date_to: curMonthStart,
          summary: { reconciled: false, total_debit: 500_000, total_credit: 500_000, line_count: 1, journal_count: 1, full_period_covered: true, receiving_source: "live_stock_in", gl_posted: false, qty_is_physical: true },
          items: [
            { receive_date: curMonthStart, art_no: "1100001", description: "Ayam Fillet", unit: "Kg", qty: 10, value: 500_000, supplier_name: "CASH ANYER", rcv_kind: "INVENTORY", store_no: "01", doc_no: "RCV-DAY1-001", qty_is_physical: true },
          ],
        },
        inventory_transfers: {
          date_from: curMonthStart,
          date_to: curMonthStart,
          full_period_covered: true,
          items: [],
        },
      },
    };
    const rDay1 = await ingestVhpCloudPayload(vhpCloudIngestPayloadSchema.parse(day1Intraday), propertyId, db);
    assert.equal(rDay1.ok, true);
    if (!rDay1.ok) return;
    assert.equal(rDay1.meetingId, null, "Intraday tanggal 1 tanpa fo-turnover TIDAK boleh melahirkan baris weekly_meetings revenue 0");
    assert.ok((rDay1.dailyInventoryPosted ?? 0) >= 1, "Receiving intraday tanggal 1 wajib tetap terposting ke Daily Inventory");

    const day1Movements = await db.$queryRaw<{ qty_in: string }[]>`
      SELECT qty_in::text FROM public.sheet_hk_movements
      WHERE property_id = ${propertyId}::uuid AND store = 'main' AND period_month = ${curMonthStart}::date AND movement_kind = 'in_vhp'
    `;
    assert.equal(day1Movements.length, 1, "Baris in_vhp tanggal 1 wajib benar-benar tersimpan di sheet_hk_movements");
    assert.equal(Number(day1Movements[0].qty_in), 10);

    // Pastikan tidak ada baris weekly_meetings bulan baru ber-total_revenue=0!
    const curMeetingsBeforeAudit = await db.$queryRaw<{ id: string; total_revenue: string }[]>`
      SELECT id::text, total_revenue::text FROM public.weekly_meetings
      WHERE property_id = ${propertyId}::uuid AND period_start >= ${curMonthStart}::date
    `;
    assert.equal(curMeetingsBeforeAudit.length, 0, "Tidak boleh ada weekly_meetings bulan baru dengan total_revenue=0 sebelum Night Audit");

    // Pastikan head `all` tetap di akhir bulan lalu dengan jumlah outlet utuh (tidak terkorupsi jadi tanggal 1 / outlets=0)!
    const allAfterDay1 = await db.$queryRaw<{ period_end: string; summary: { counts?: { outlets?: number } } }[]>`
      SELECT period_end::text, summary FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid AND stream = 'all'
    `;
    assert.equal(allAfterDay1[0]?.period_end?.slice(0, 10), prevMonthEnd, "all.period_end wajib tetap akhir bulan lalu sampai Night Audit masuk");
    assert.equal(allAfterDay1[0]?.summary?.counts?.outlets, 1, "all.summary.counts.outlets wajib tetap utuh");

    // 3. Pengulangan siklus 09:17 WIB di tanggal 1 dengan data identik: bulan lalu & intraday tgl 1 keduanya idempoten (0 ping-pong)!
    const rPrev2 = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({ ...prevFull, fetched_at: `${curMonthStart}T09:17:00Z` }),
      propertyId,
      db,
    );
    assert.equal(rPrev2.ok, true);
    if (!rPrev2.ok) return;
    assert.equal(rPrev2.idempotentHit, true, "Siklus bulan lalu 09:17 WIB identik di tanggal 1 wajib idempotentHit=true");
    assert.equal(rPrev2.meetingId, null);

    const rDay1Repeat = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({ ...day1Intraday, fetched_at: `${curMonthStart}T09:18:00Z` }),
      propertyId,
      db,
    );
    assert.equal(rDay1Repeat.ok, true);
    if (!rDay1Repeat.ok) return;
    assert.equal(rDay1Repeat.idempotentHit, true, "Intraday tanggal 1 identik pada siklus 09:17 WIB wajib idempotentHit=true");

    // 4. Night Audit tanggal 2 masuk (tanggal 1 penuh dengan fo_turnover) -> memajukan head ke curMonthStart dengan bersih.
    const day1Audit: VhpCloudIngestPayloadInput = {
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: curMonthStart,
      period_end: curMonthStart,
      business_date: curDay2,
      fetched_at: `${curDay2}T01:17:00Z`,
      streams: {
        fo_turnover: {
          report_date: curMonthStart,
          grand_total_turnover: { day_net: 25_000_000, day_gross: 30_250_000, mtd_net: 25_000_000, mtd_gross: 30_250_000 },
          departments_turnover: [
            {
              dept_no: 0,
              name: "Front Office",
              day_net: 25_000_000,
              day_gross: 30_250_000,
              mtd_net: 25_000_000,
              mtd_gross: 30_250_000,
              articles: [{ art_no: 100, description: "Lodging", day_net: 25_000_000, day_gross: 30_250_000, mtd_net: 25_000_000, mtd_gross: 30_250_000 }],
            },
          ],
        },
        receiving: day1Intraday.streams.receiving,
      },
    };
    const rDay2 = await ingestVhpCloudPayload(vhpCloudIngestPayloadSchema.parse(day1Audit), propertyId, db);
    assert.equal(rDay2.ok, true);
    if (!rDay2.ok) return;
    assert.ok(rDay2.meetingId, "Night Audit tanggal 2 wajib membuat weekly_meetings resmi untuk tanggal 1");
    const allAfterDay2 = await db.$queryRaw<{ period_end: string }[]>`
      SELECT period_end::text FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid AND stream = 'all'
    `;
    assert.equal(allAfterDay2[0]?.period_end?.slice(0, 10), curMonthStart);
  } finally {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.allow_sheet_audit_log_admin_delete', 'I_UNDERSTAND_DIRECT_SQL_ONLY', true)",
      );
      await tx.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
    });
  }
});

test("ingestVhpCloudPayload: report-archive multi-chunk (tgl 1-10 & 11-20) idempoten per chunk tanpa ping-pong daily_hash, namun peka saat 1 hari di chunk 1 berubah", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP tidak terpasang di DB uji.");
    return;
  }

  const code = `TEST-VHP-RA-CHUNK-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code)
    VALUES ('__test_vhp_ra_multichunk__', ${code})
    RETURNING id::text AS id
  `;
  const propertyId = created[0].id;

  try {
    const makeDailyChunk = (from: string, to: string, date: string, revText: string): VhpCloudIngestPayloadInput => ({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: from,
      period_end: to,
      business_date: "2026-12-21",
      fetched_at: "2026-12-21T01:17:00Z",
      streams: {
        report_archive: {
          private_archive_only: true,
          business_date: "2026-12-21",
          date_from: from,
          date_to: to,
          daily_archives: [
            {
              report_date: date,
              nitehist_reports: { "85": [revText] },
              out_of_order: [],
              resplan_rows: [],
            },
          ],
          gl_bs_accounts: [],
          gl_bs_movements: [],
          gl_vouchers: [],
          master_snapshot: null,
        },
      },
    });

    const chunk1 = makeDailyChunk("2026-12-01", "2026-12-10", "2026-12-05", "REV-DEC05-V1");
    const chunk2 = makeDailyChunk("2026-12-11", "2026-12-20", "2026-12-18", "REV-DEC18-V1");

    // Putaran 1: kedua chunk baru -> reportArchiveChanged=true
    const r1a = await ingestVhpCloudPayload(vhpCloudIngestPayloadSchema.parse(chunk1), propertyId, db);
    const r1b = await ingestVhpCloudPayload(vhpCloudIngestPayloadSchema.parse(chunk2), propertyId, db);
    assert.equal(r1a.ok && r1a.reportArchiveChanged, true);
    assert.equal(r1b.ok && r1b.reportArchiveChanged, true);

    // Putaran 2 (09:17 WIB, data identik): kedua chunk wajib idempoten (0 tulis ulang, 0 reportArchiveChanged!)
    const r2a = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({ ...chunk1, fetched_at: "2026-12-21T09:17:00Z" }),
      propertyId,
      db,
    );
    const r2b = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({ ...chunk2, fetched_at: "2026-12-21T09:17:00Z" }),
      propertyId,
      db,
    );
    assert.equal(r2a.ok, true);
    assert.equal(r2b.ok, true);
    if (!r2a.ok || !r2b.ok) return;
    assert.equal(r2a.reportArchiveChanged, false, "Chunk 1 (1-10) identik tidak boleh ping-pong reportArchiveChanged=true");
    assert.equal(r2a.idempotentHit, true, "Chunk 1 (1-10) identik wajib idempotentHit=true");
    assert.equal(r2b.reportArchiveChanged, false, "Chunk 2 (11-20) identik wajib reportArchiveChanged=false");
    assert.equal(r2b.idempotentHit, true, "Chunk 2 (11-20) identik wajib idempotentHit=true");

    // Putaran 3: 1 hari di chunk 1 (2026-12-05) berubah -> wajib terdeteksi & tersimpan!
    const chunk1Updated = makeDailyChunk("2026-12-01", "2026-12-10", "2026-12-05", "REV-DEC05-V2");
    const r3a = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse({ ...chunk1Updated, fetched_at: "2026-12-21T15:17:00Z" }),
      propertyId,
      db,
    );
    assert.equal(r3a.ok, true);
    if (!r3a.ok) return;
    assert.equal(r3a.reportArchiveChanged, true, "Perubahan di chunk 1 wajib langsung terdeteksi");
    assert.equal(r3a.idempotentHit, false);

    const savedDay = await db.$queryRaw<{ nitehist_reports: Record<string, string[]> }[]>`
      SELECT nitehist_reports FROM public.vhp_report_daily_archive
      WHERE property_id = ${propertyId}::uuid AND report_date = '2026-12-05'::date
    `;
    assert.deepEqual(savedDay[0]?.nitehist_reports?.["85"], ["REV-DEC05-V2"]);
  } finally {
    await db.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
  }
});

test("OUT otomatis resep POS DB: menyimpan nama menu terjual 'dari menu ...' ke sheet_hk_movements.note, idempoten, ikut terbarukan saat nama menu VHP berubah, dan konsisten RLS lintas akun", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP (supabase/migrations) tidak terpasang di DB uji Prisma-only.");
    return;
  }

  const code = `TEST-POS-NOTE-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code)
    VALUES ('__test_pos_out_menu_note__', ${code})
    RETURNING id::text AS id
  `;
  const propertyId = created[0].id;
  const todayWib = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const periodMonth = `${todayWib.slice(0, 7)}-01`;
  const saleDate = todayWib;

  try {
    await db.$executeRaw`
      INSERT INTO public.sheet_hk_months (property_id, store, period_month, sheet_name, content_hash, item_count, total_value, warnings, input_mode, version)
      VALUES (${propertyId}::uuid, 'bar', ${periodMonth}::date, 'dBar Uji Menu Note', 'web:test:bar-menu-note', 0, 0, '[]'::jsonb, 'web', 1)
    `;

    const buildPayload = (mineralMenuName: string, fetchedAt: string): VhpCloudIngestPayloadInput => ({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: saleDate,
      period_end: saleDate,
      business_date: saleDate,
      fetched_at: fetchedAt,
      streams: {
        inventory_master: {
          cost_basis_param_1024: 0,
          stores: [{ store_no: "03", name: "Bar" }],
          main_groups: [{ group_no: 2, name: "BEVERAGE" }],
          subgroups: [{ subgroup_no: 1, name: "MINERAL" }],
          items: [
            {
              item_code: "2200001",
              name: "Air Mineral 330 Ml",
              main_group_no: 2,
              subgroup_no: 1,
              unit: "Btl",
              content: 1,
              vk_preis: 1322.64,
              ek_aktuell: 1322.64,
              ek_letzter: 1322.64,
            },
            {
              item_code: "2201020",
              name: "Tequilla Jose Cuervo 750Ml",
              main_group_no: 2,
              subgroup_no: 1,
              unit: "Btl",
              content: 1,
              vk_preis: 400000,
              ek_aktuell: 400000,
              ek_letzter: 400000,
            },
          ],
        },
        pos_recipes: {
          cost_basis_param_1024: 0,
          departments: [{ dept_no: 3, name: "d'Bar Karaoke & DBC" }],
          pos_subgroups: [
            { dept_no: 3, subgroup_no: 20, name: "SOFT DRINK" },
            { dept_no: 3, subgroup_no: 21, name: "SPIRIT" },
          ],
          pos_articles: [
            {
              dept_no: 3,
              art_no: 5108,
              name: mineralMenuName,
              subgroup_no: 20,
              main_group_no: 2,
              unit_price: 25000,
              art_type: 0,
              recipe_no: 803007,
              stock_art_no: 0,
              is_open_item: false,
              is_active: true,
            },
            {
              dept_no: 3,
              art_no: 6007,
              name: "TEQUILA JOSE CUERVO BOTTLE",
              subgroup_no: 21,
              main_group_no: 2,
              unit_price: 1500000,
              art_type: 0,
              recipe_no: 804006,
              stock_art_no: 0,
              is_open_item: false,
              is_active: true,
            },
            {
              dept_no: 3,
              art_no: 6775,
              name: "PKG TEQUILA JOSE CUERVO BOTTLE",
              subgroup_no: 21,
              main_group_no: 2,
              unit_price: 0,
              art_type: 0,
              recipe_no: 804006,
              stock_art_no: 0,
              is_open_item: false,
              is_active: true,
            },
          ],
          recipes: [
            { recipe_no: 803007, name: "Mineral Water 330ml", category_no: 2, portion: 1, raw_portion: 1, batch_cost_vhp: 1322.64, unit_cost_vhp: 1322.64 },
            { recipe_no: 804006, name: "Tequila Bottle", category_no: 2, portion: 1, raw_portion: 1, batch_cost_vhp: 400000, unit_cost_vhp: 400000 },
          ],
          recipe_lines: [
            [803007, "2200001", 1, 0, 0],
            [804006, "2201020", 1, 0, 0],
          ],
        },
        pos_journal: {
          date_from: saleDate,
          date_to: saleDate,
          items: [
            { tx_date: saleDate, dept_no: 3, department: "d'Bar Karaoke & DBC", room_no: "", table_no: "1", bill_no: "B1", art_no: "5108", qty: 10, description: mineralMenuName, amount: 250000 },
            { tx_date: saleDate, dept_no: 3, department: "d'Bar Karaoke & DBC", room_no: "", table_no: "2", bill_no: "B2", art_no: "6007", qty: 2, description: "TEQUILA JOSE CUERVO BOTTLE", amount: 3000000 },
            { tx_date: saleDate, dept_no: 3, department: "d'Bar Karaoke & DBC", room_no: "", table_no: "3", bill_no: "B3", art_no: "6775", qty: 1, description: "PKG TEQUILA JOSE CUERVO BOTTLE", amount: 0 },
          ],
          cancellations: [],
        },
      },
    });

    // 1. Ingest pertama -> sheet_hk_movements.note harus berisi 'dari menu ...' untuk 1 menu & multi-menu
    const r1 = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse(buildPayload("Mineral Water 330ml", `${saleDate}T14:00:00Z`)),
      propertyId,
      db,
    );
    assert.equal(r1.ok, true);
    if (!r1.ok) return;
    assert.equal(r1.posAuditMutated, true);

    const movs1 = await db.$queryRaw<{ item_code: string; qty_out: string; location: string; note: string }[]>`
      SELECT item_code, qty_out::text, location, note
      FROM public.sheet_hk_movements
      WHERE property_id = ${propertyId}::uuid
        AND store = 'bar'
        AND period_month = ${periodMonth}::date
        AND movement_kind = 'out_vhp'
      ORDER BY item_code ASC
    `;
    assert.equal(movs1.length, 2);
    assert.equal(
      movs1[0].note,
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Mineral Water 330ml)",
    );
    assert.equal(
      movs1[1].note,
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu TEQUILA JOSE CUERVO BOTTLE, PKG TEQUILA JOSE CUERVO BOTTLE)",
    );

    // 2. Pengulangan identik -> 100% idempoten
    const r2 = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse(buildPayload("Mineral Water 330ml", `${saleDate}T15:17:00Z`)),
      propertyId,
      db,
    );
    assert.equal(r2.ok, true);
    if (!r2.ok) return;
    assert.equal(r2.posAuditMutated, false);

    // 3. Nama menu berubah di VHP -> hash berubah & note otomatis terbarukan di DB
    const r3 = await ingestVhpCloudPayload(
      vhpCloudIngestPayloadSchema.parse(buildPayload("Mineral Water 330ml Cold", `${saleDate}T20:17:00Z`)),
      propertyId,
      db,
    );
    assert.equal(r3.ok, true);
    if (!r3.ok) return;
    assert.equal(r3.posAuditMutated, true);

    const movs3 = await db.$queryRaw<{ note: string }[]>`
      SELECT note
      FROM public.sheet_hk_movements
      WHERE property_id = ${propertyId}::uuid
        AND store = 'bar'
        AND item_code = '2200001'
        AND movement_kind = 'out_vhp'
    `;
    assert.equal(
      movs3[0]?.note,
      "OUT otomatis resep POS (d'Bar Karaoke & DBC, dari menu Mineral Water 330ml Cold)",
    );

    // 4. Verifikasi paritas RLS nyata (SET LOCAL ROLE authenticated + anon) pada sheet_hk_movements
    // dan vhp_pos_daily_consumption lintas seluruh tingkat akses, termasuk akun baru tak terdaftar.
    const futureUserEmail = `staf_baru_${Date.now()}@sanghyang-analytics.local`;
    const rlsScenarios: Array<{ label: string; email: string; expectedCount: number }> = [
      { label: "developer (farras)", email: "farras@sanghyang-analytics.local", expectedCount: 2 },
      { label: "all_in (awi)", email: "awi@sanghyang-analytics.local", expectedCount: 2 },
      { label: "read_only (gm)", email: "gm@sanghyang-analytics.local", expectedCount: 2 },
      { label: "department bar (supomo)", email: "supomo@sanghyang-analytics.local", expectedCount: 2 },
      { label: "akun baru masa depan (unlisted -> default semua gudang)", email: futureUserEmail, expectedCount: 2 },
      { label: "department kitchen (gita -> bukan bar)", email: "gita@sanghyang-analytics.local", expectedCount: 0 },
      { label: "marketing (fadil -> tanpa data-sheets)", email: "fadil@sanghyang-analytics.local", expectedCount: 0 },
      { label: "dashboardOnly (direksi -> tanpa data-sheets)", email: "direksi@sanghyang-analytics.local", expectedCount: 0 },
    ];

    const ROLLBACK_SENTINEL = "__TEST_RLS_ROLLBACK_ONLY__";
    try {
      await db.$transaction(async (tx) => {
        for (const sc of rlsScenarios) {
          // Gunakan baris user sementara terisolasi ke propertyId uji (tidak pernah di-commit).
          const existing = await tx.$queryRaw<{ id: string }[]>`
            SELECT id::text AS id FROM auth.users WHERE lower(email) = lower(${sc.email}) LIMIT 1
          `;
          let uid: string;
          if (existing[0]?.id) {
            uid = existing[0].id;
          } else {
            const ins = await tx.$queryRaw<{ id: string }[]>`
              INSERT INTO auth.users (id, email)
              VALUES (gen_random_uuid(), ${sc.email})
              RETURNING id::text AS id
            `;
            uid = ins[0].id;
          }
          await tx.$executeRaw`
            INSERT INTO public.profiles (id, property_id, role)
            VALUES (${uid}::uuid, ${propertyId}::uuid, 'staff')
            ON CONFLICT (id) DO UPDATE SET property_id = EXCLUDED.property_id
          `;

          await tx.$executeRaw`SET LOCAL ROLE authenticated`;
          await tx.$executeRaw`SELECT set_config('request.jwt.claim.sub', ${uid}, true)`;
          const movCnt = await tx.$queryRaw<{ c: number }[]>`
            SELECT count(*)::int AS c
            FROM public.sheet_hk_movements
            WHERE property_id = ${propertyId}::uuid
              AND store = 'bar'
              AND movement_kind = 'out_vhp'
          `;
          const consCnt = await tx.$queryRaw<{ c: number }[]>`
            SELECT count(*)::int AS c
            FROM public.vhp_pos_daily_consumption
            WHERE property_id = ${propertyId}::uuid
              AND target_store = 'bar'
          `;
          await tx.$executeRaw`RESET ROLE`;

          assert.equal(
            movCnt[0]?.c,
            sc.expectedCount,
            `RLS sheet_hk_movements gagal untuk ${sc.label}`,
          );
          assert.equal(
            consCnt[0]?.c,
            sc.expectedCount,
            `RLS vhp_pos_daily_consumption gagal untuk ${sc.label} (harus paritas dengan sheet_hk_movements)`,
          );
        }
        throw new Error(ROLLBACK_SENTINEL);
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== ROLLBACK_SENTINEL) {
        throw err;
      }
    }

    // Peran anon wajib ditolak membaca vhp_pos_daily_consumption (REVOKE ALL).
    await assert.rejects(
      async () =>
        db.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL ROLE anon`;
          await tx.$queryRaw`SELECT count(*)::int AS c FROM public.vhp_pos_daily_consumption`;
        }),
      /permission denied|42501/i,
    );
  } finally {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.allow_sheet_audit_log_admin_delete', 'I_UNDERSTAND_DIRECT_SQL_ONLY', true)",
      );
      await tx.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
    });
  }
});

test("ingestVhpCloudPayload stream finance + domain_catalog (standalone & historis): tersimpan ke DB, tidak merusak head/streams_applied 'all', idempoten, dan terbaca di Knowledge Graph tanpa Rp/PII", async (t) => {
  if (!(await hasVhpOperationalTables())) {
    t.skip("Tabel operasional VHP (supabase/migrations) tidak terpasang di DB uji Prisma-only.");
    return;
  }

  const code = `TEST-VHP-FIN-KG-${Date.now()}`;
  const created = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO public.properties (name, code)
    VALUES ('__test_vhp_finance_kg__', ${code})
    RETURNING id::text AS id
  `;
  const propertyId = created[0].id;

  try {
    // 1. Ingest operasional awal periode Desember 1-24
    const basePayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-12-01",
      period_end: "2026-12-24",
      business_date: "2026-12-25",
      fetched_at: "2026-12-25T01:00:00Z",
      streams: {
        fo_turnover: {
          report_date: "2026-12-24",
          grand_total_turnover: { day_net: 5_000_000, day_gross: 6_050_000, mtd_net: 120_000_000, mtd_gross: 145_200_000 },
          departments_turnover: [
            {
              dept_no: 0,
              name: "Front Office",
              day_net: 5_000_000,
              day_gross: 6_050_000,
              mtd_net: 120_000_000,
              mtd_gross: 145_200_000,
              articles: [{ art_no: 100, description: "Lodging", day_net: 5_000_000, day_gross: 6_050_000, mtd_net: 120_000_000, mtd_gross: 145_200_000 }],
            },
          ],
        },
        occupancy: {
          pii_masked: true,
          business_date: "2026-12-25",
          summary: {
            total_rooms_registered: 80,
            sleeping_rooms: 69,
            room_categories: 11,
            active_reservations: 45,
            in_house: 24,
            reserved_future: 21,
          },
        },
      },
    });
    const baseRes = await ingestVhpCloudPayload(basePayload, propertyId);
    assert.equal(baseRes.ok, true);
    if (!baseRes.ok) return;

    const beforeAllRows = await db.$queryRaw<
      { period_start: string; period_end: string; content_hash: string; summary: Record<string, unknown> }[]
    >`
      SELECT period_start::text, period_end::text, content_hash, summary
      FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid AND stream = 'all'
    `;
    const beforeAll = beforeAllRows[0];
    assert.equal(beforeAll.period_end.slice(0, 10), "2026-12-24");

    // 2. POST standalone stream finance dengan period_end historis (2026-11-30 < head 2026-12-24) berisi domain_catalog
    const financePayload = vhpCloudIngestPayloadSchema.parse({
      source: "vhp_cloud_readonly",
      readonly_enforced: true,
      property_id: propertyId,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      business_date: "2026-12-25",
      fetched_at: "2026-12-25T02:00:00Z",
      streams: {
        finance: {
          pii_masked: true,
          business_date: "2026-12-25",
          ar_report_date: "2026-12-24",
          summary: {
            gl_main_groups_count: 90,
            gl_fstype_count: 11,
            gl_journal_headers_total: 420,
            ar_group_balance_lines: 18,
            ar_transferred_journal_lines: 7,
          },
          domain_catalog: {
            pii_masked: true,
            hotel_departments: [{ dept_no: 0, name: "Front Office" }, { dept_no: 4, name: "Sunset Grill" }],
            market_segments: [{ code: 1, group: 1, name: "FIT-TA" }, { code: 2, group: 2, name: "Corporate" }],
            segment_groups: [{ code: 1, name: "Retail" }],
            booking_sources: [{ code: 1, name: "Traveloka" }, { code: 2, name: "Direct Website" }],
            rate_codes: [{ code: "CORP1", description: "Corporate Rate", segment_hint: "Corporate" }],
            arrangements_total: 153,
            arrangements_by_category: { "Paket Kamar & Reguler": 73, "OTA & Online": 20 },
            arrangements_samples: [{ code: "PKG1", description: "Paket Liburan", category: "Paket Kamar & Reguler" }],
            fo_billing_articles_total: 42,
            fo_billing_articles: [{ art_no: 10, name: "Extra Bed", art_type: 0 }],
            payment_methods: ["Cash", "QRIS"],
            fo_divisions: ["Front Office"],
            gl_main_groups_total: 90,
            gl_main_groups_samples: ["Room Revenue"],
            night_audit_reports_total: 30,
            night_audit_reports: [{ rf: 1, title: "Daily Flash Report" }],
            currencies: [{ code: "IDR", name: "RUPIAH" }, { code: "USD", name: "AMERICAN DOLLAR" }],
          },
        },
      },
    });
    const finRes = await ingestVhpCloudPayload(financePayload, propertyId);
    assert.equal(finRes.ok, true);
    if (!finRes.ok) return;
    assert.equal(finRes.idempotentHit, false, "ingest pertama finance + domain_catalog wajib menandai perubahan");

    // 3. Verifikasi baris 'all' tidak mundur period_end, mempertahankan counts & streams_applied, serta content_hash operasional
    const afterAllRows = await db.$queryRaw<
      { period_start: string; period_end: string; content_hash: string; summary: Record<string, unknown> }[]
    >`
      SELECT period_start::text, period_end::text, content_hash, summary
      FROM public.vhp_cloud_sync_state
      WHERE property_id = ${propertyId}::uuid AND stream = 'all'
    `;
    const afterAll = afterAllRows[0];
    assert.equal(afterAll.period_end.slice(0, 10), "2026-12-24", "standalone finance historis tidak boleh memundurkan all.period_end");
    assert.equal(afterAll.content_hash, beforeAll.content_hash, "standalone finance tidak boleh menimpa content_hash operasional");
    assert.deepEqual(afterAll.summary.counts, beforeAll.summary.counts, "standalone finance tidak boleh mereset all.summary.counts");
    const applied = afterAll.summary.streams_applied as string[];
    assert.ok(applied.includes("fo-turnover") && applied.includes("occupancy") && applied.includes("finance"), `streams_applied harus bergabung: ${JSON.stringify(applied)}`);

    // 4. Kirim ulang payload finance identik -> idempoten (0 mutasi)
    const finRepeat = await ingestVhpCloudPayload(financePayload, propertyId);
    assert.equal(finRepeat.ok, true);
    if (!finRepeat.ok) return;
    assert.equal(finRepeat.idempotentHit, true, "kirim ulang finance identik wajib idempoten (idempotentHit=true)");

    // 5. Baca ulang lewat loadVhpDeepSummaryForGraph -> assembleGraph -> simpul operasional:vhp-domain-catalog
    const deep = await loadVhpDeepSummaryForGraph(db, propertyId);
    assert.ok(deep?.domainCatalog, "loadVhpDeepSummaryForGraph wajib membaca domain_catalog dari baris finance di DB");
    assert.equal(deep.domainCatalog.arrangementsTotal, 153);
    assert.equal(deep.domainCatalog.rateCodesSample[0]?.code, "CORP1");

    const graph = assembleGraph({
      now: new Date("2026-12-25T02:05:00Z"),
      ownOutlets: [{ outletKey: "resort", competitorName: "Sanghyang Indah Spa Resort", label: "Kamar & Resort" }],
      competitors: [],
      promos: [],
      reviews: [],
      articles: [],
      marketSize: {
        daysPerMonth: 30,
        tpk: null,
        marketCapMonthly: null,
        sanghyang: { actual: null, estimatedShare: null },
        rows: [],
      } as unknown as GraphInput["marketSize"],
      ratesCapturedAt: "2026-12-25",
      rates: [],
      vhpDeepSummary: deep,
    });
    const dcNode = graph.nodes.find((n) => n.id === "operasional:vhp-domain-catalog");
    assert.ok(dcNode, "simpul operasional:vhp-domain-catalog wajib terbentuk dari hasil ingest DB nyata");
    assert.doesNotMatch(`${dcNode.label} ${dcNode.detail.join(" ")}`, /\bRp\b|\bRp\.?\s?\d|—/i);
  } finally {
    await db.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
  }
});
