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
    await db.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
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
    await db.$executeRaw`DELETE FROM public.properties WHERE id = ${propertyId}::uuid`;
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
