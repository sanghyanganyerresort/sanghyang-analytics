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
});
