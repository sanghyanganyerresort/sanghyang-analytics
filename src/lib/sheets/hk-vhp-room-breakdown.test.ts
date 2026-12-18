import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("react", () => ({
  cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

const dbMock = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: dbMock,
}));

vi.mock("@/lib/cache/cached", () => ({
  withCache: async <T,>(fn: () => Promise<T>) => fn(),
}));

import { getHkVhpRoomBreakdownForMonth } from "./hk-vhp-room-breakdown";

describe("getHkVhpRoomBreakdownForMonth", () => {
  beforeEach(() => {
    dbMock.$queryRaw.mockReset();
  });

  it("mengembalikan kosong tanpa menyentuh DB bila propertyId atau monthStart tidak valid", async () => {
    const invalidMonth = await getHkVhpRoomBreakdownForMonth("prop-1", "2026-12-15");
    expect(invalidMonth).toEqual({ days: [], schemaReady: true });
    expect(dbMock.$queryRaw).not.toHaveBeenCalled();

    const emptyProp = await getHkVhpRoomBreakdownForMonth("   ", "2026-12-01");
    expect(emptyProp).toEqual({ days: [], schemaReady: true });
    expect(dbMock.$queryRaw).not.toHaveBeenCalled();
  });

  it("mengembalikan schemaReady=false saat tabel arsip vhp_report_daily_archive belum tersedia (42P01)", async () => {
    dbMock.$queryRaw.mockRejectedValueOnce(new Error('relation "public.vhp_report_daily_archive" does not exist (42P01)'));
    const res = await getHkVhpRoomBreakdownForMonth("00000000-0000-0000-0000-000000000001", "2026-12-01");
    expect(res).toEqual({ days: [], schemaReady: false });
  });

  it("mengagregasi rf=25 & rf=24 dengan pemetaan tipe kamar tersimpan tanpa membocorkan PII tamu", async () => {
    dbMock.$queryRaw
      .mockResolvedValueOnce([
        {
          report_date: "2026-12-17",
          rf24: [
            "83,59",
            "##header",
            "ROOM RECAPITULATION - 17/12/26",
            "##end-header",
            "R O O M           SALEABLE  OCCUPIED   DAYUSE    COMPL     C.B    VACANT  O-O-0",
            "SANGHYANG DELUXE        22         1        0        1                18      2",
            "BADUY SUITE              5         0        0        0                 5       ",
            "-----------------------------------------------------------------------------------",
            "T O T A L               27         1        0        1                23      2",
          ],
          rf25: [
            "135,56",
            "##header",
            "Room Revenue and Occupancy Report",
            "##end-header",
            "RAHMAT RAHASIA, MR.      Agoda Travel             105   2 17/12/26 18/12/26 INA FIT-TA        450,000.00    450,000 Rp      79900        0",
            "##end-of-file",
          ],
        },
      ])
      .mockResolvedValueOnce([{ room_no: "105", room_type: "SRD", version: 2 }]);

    const res = await getHkVhpRoomBreakdownForMonth("00000000-0000-0000-0000-000000000001", "2026-12-01");
    expect(res.schemaReady).toBe(true);
    expect(res.days).toHaveLength(1);
    expect(res.days[0].date).toBe("2026-12-17");
    expect(res.days[0].paidByType.sanghyang_deluxe).toBe(1);
    expect(res.days[0].compByType.sanghyang_deluxe).toBe(1);
    expect(res.days[0].availableByType.sanghyang_deluxe).toBe(20);
    expect(res.days[0].oooByType.sanghyang_deluxe).toBe(2);
    expect(res.days[0].availableByType.baduy_suite).toBe(5);
    expect(res.days[0].availableTotal).toBe(25);
    expect(res.days[0].oooTotal).toBe(2);
    expect(res.days[0].roomRevenueLocal).toBe(450_000);
    expect(JSON.stringify(res)).not.toContain("RAHMAT");
    expect(JSON.stringify(res)).not.toContain("79900");
  });

  it("menggabungkan live_room_day dari stream occupancy untuk hari berjalan, menggantinya otomatis saat arsip NiteHist tersedia, dan tetap jalan di tanggal 1 saat arsip masih kosong", async () => {
    const livePayload = {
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

    // 1. Arsip sampai tgl 17 + live occupancy tgl 18 -> 2 hari terurut (17 archive, 18 live).
    dbMock.$queryRaw
      .mockResolvedValueOnce([
        {
          report_date: "2026-12-17",
          rf24: [
            "83,59",
            "##header",
            "##end-header",
            "SANGHYANG DELUXE        22         1        0        0                21       ",
            "T O T A L               22         1        0        0                21       ",
          ],
          rf25: null,
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          summary: { live_room_day: livePayload },
          last_synced_at: "2026-12-18T18:30:00Z",
        },
      ]);

    const merged = await getHkVhpRoomBreakdownForMonth("00000000-0000-0000-0000-000000000001", "2026-12-01");
    expect(merged.days).toHaveLength(2);
    expect(merged.days[0].date).toBe("2026-12-17");
    expect(merged.days[0].source).toBe("archive");
    expect(merged.days[1].date).toBe("2026-12-18");
    expect(merged.days[1].source).toBe("live");
    expect(merged.days[1].paidTotal).toBe(19);
    expect(merged.days[1].availableTotal).toBe(57);

    // 2. Bila arsip SUDAH punya tgl 18, live tgl 18 tidak boleh menggandakan baris!
    dbMock.$queryRaw
      .mockResolvedValueOnce([
        {
          report_date: "2026-12-18",
          rf24: [
            "83,59",
            "##header",
            "##end-header",
            "SANGHYANG DELUXE        22         5        0        0                17       ",
            "T O T A L               22         5        0        0                17       ",
          ],
          rf25: null,
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          summary: { live_room_day: livePayload },
          last_synced_at: "2026-12-18T18:30:00Z",
        },
      ]);

    const dedup = await getHkVhpRoomBreakdownForMonth("00000000-0000-0000-0000-000000000001", "2026-12-01");
    expect(dedup.days).toHaveLength(1);
    expect(dedup.days[0].source).toBe("archive");
    expect(dedup.days[0].paidTotal).toBe(5);

    // 3. Arsip bulan kosong (mis. tanggal 1 sebelum Night Audit pertama) + live ada di bulan itu -> tetap tampil!
    dbMock.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          summary: { live_room_day: { ...livePayload, date: "2026-12-01", hotel_ci_date: "2026-12-01" } },
          last_synced_at: "2026-12-01T08:00:00Z",
        },
      ]);

    const dayOne = await getHkVhpRoomBreakdownForMonth("00000000-0000-0000-0000-000000000001", "2026-12-01");
    expect(dayOne.days).toHaveLength(1);
    expect(dayOne.days[0].date).toBe("2026-12-01");
    expect(dayOne.days[0].source).toBe("live");

    // 4. Live berada di bulan lain (Desember) saat membuka November -> tidak boleh bocor ke November!
    dbMock.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          summary: { live_room_day: livePayload },
          last_synced_at: "2026-12-18T18:30:00Z",
        },
      ]);

    const otherMonth = await getHkVhpRoomBreakdownForMonth("00000000-0000-0000-0000-000000000001", "2026-11-01");
    expect(otherMonth.days).toHaveLength(0);

    // 5. Snapshot live usang (tanggal lebih lama dari arsip Night Audit terbaru) tidak boleh disisipkan kembali.
    dbMock.$queryRaw
      .mockResolvedValueOnce([
        {
          report_date: "2026-12-18",
          rf24: [
            "83,59",
            "##header",
            "##end-header",
            "SANGHYANG DELUXE        22         5        0        0                17       ",
            "T O T A L               22         5        0        0                17       ",
          ],
          rf25: null,
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          summary: { live_room_day: { ...livePayload, date: "2026-12-17", hotel_ci_date: "2026-12-17" } },
          last_synced_at: "2026-12-17T18:30:00Z",
        },
      ]);

    const staleLive = await getHkVhpRoomBreakdownForMonth("00000000-0000-0000-0000-000000000001", "2026-12-01");
    expect(staleLive.days).toHaveLength(1);
    expect(staleLive.days[0].date).toBe("2026-12-18");
    expect(staleLive.days[0].source).toBe("archive");
  });
});
