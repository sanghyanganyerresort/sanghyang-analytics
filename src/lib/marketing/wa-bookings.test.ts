import { describe, expect, it } from "vitest";
import { bookingsIn, parseWaBookings, unwrapExcelCellValue, waNightsIn } from "./wa-bookings.ts";

const d = (iso: string) => new Date(`${iso}T00:00:00Z`);
const HEAD = ["NO", "NAMA TAMU", "NO WA", "NO KAMAR", "CHECK-IN", "CHECK-OUT"];

describe("parseWaBookings (file BOOKING BY WA, owner 25 Nov 2026)", () => {
  it("keeps number, dates and rooms only, never the name or the phone number", () => {
    const r = parseWaBookings([HEAD, [1, "BUDI", "0812", 132, d("2026-11-01"), d("2026-11-02")], [2, "ANI", 812, "316-321", d("2026-11-14"), d("2026-11-15")]]);
    expect(r.problems).toEqual([]);
    expect(r.bookings).toEqual([
      { ord: 1, no: 1, checkIn: "2026-11-01", checkOut: "2026-11-02", rooms: ["132"] },
      { ord: 2, no: 2, checkIn: "2026-11-14", checkOut: "2026-11-15", rooms: ["316", "317", "318", "319", "320", "321"] },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/BUDI|ANI|0812/);
  });

  it("finds the header anywhere, skips empty rows and reads dd/mm/yyyy text and lists of rooms", () => {
    const r = parseWaBookings([[], ["BOOKING BY WA"], [" no ", "nama tamu", "no wa", "No Kamar", "Check In", "Check Out"], [null, null, null, null, null, null], [3, "X", "1", "101, 102", "05/11/2026", "07/11/2026"]]);
    expect(r.bookings).toEqual([{ ord: 1, no: 3, checkIn: "2026-11-05", checkOut: "2026-11-07", rooms: ["101", "102"] }]);
  });

  it("says which row cannot be read instead of guessing", () => {
    const r = parseWaBookings([HEAD, [1, "X", "1", 101, "kemarin", d("2026-11-02")], [2, "X", "1", null, d("2026-11-02"), d("2026-11-03")], [3, "X", "1", 101, d("2026-11-05"), d("2026-11-04")]]);
    expect(r.bookings).toEqual([]);
    expect(r.problems).toEqual(["Baris 2 (no 1): tanggal check-in tidak terbaca.", "Baris 3 (no 2): nomor kamar kosong.", "Baris 4 (no 3): check-out sebelum check-in."]);
  });

  it("refuses a file without the expected columns", () => {
    expect(parseWaBookings([["Nama", "Tanggal"], ["X", d("2026-11-01")]]).problems[0]).toMatch(/kolom NO KAMAR, CHECK-IN, CHECK-OUT/);
  });

  it("menolak tanggal kalender ilegal (31/02, 31/04), menerima ISO/serial Excel/bulan Indonesia, dan menolak check-out sama dengan check-in", () => {
    const badDates = parseWaBookings([
      HEAD,
      [1, "A", "1", 101, "31/02/2026", "02/03/2026"],
      [2, "B", "1", 102, "31/04/2026", "02/05/2026"],
      [3, "C", "1", 103, "05/11/2026", "05/11/2026"],
    ]);
    expect(badDates.bookings).toEqual([]);
    expect(badDates.problems).toHaveLength(3);
    expect(badDates.problems[0]).toMatch(/check-in tidak terbaca/);
    expect(badDates.problems[1]).toMatch(/check-in tidak terbaca/);
    expect(badDates.problems[2]).toMatch(/minimal 1 malam|setelah check-in/i);

    // 46331 = 2026-11-05, 46332 = 2026-11-06 di kalender serial Excel (1900 epoch)
    const okFormats = parseWaBookings([
      HEAD,
      [1, "A", "1", "0101", "2026-11-01", "2026-11-02"],
      [2, "B", "1", "102", 46331, 46332],
      [3, "C", "1", "103", "5 Des 2026", "7 Des 2026"],
      [4, "D", "1", "105; 106", "05/11/2026 14:00", "06/11/2026 12:00"],
    ]);
    expect(okFormats.problems).toEqual([]);
    expect(okFormats.bookings).toEqual([
      { ord: 1, no: 1, checkIn: "2026-11-01", checkOut: "2026-11-02", rooms: ["101"] },
      { ord: 2, no: 2, checkIn: "2026-11-05", checkOut: "2026-11-06", rooms: ["102"] },
      { ord: 3, no: 3, checkIn: "2026-12-05", checkOut: "2026-12-07", rooms: ["103"] },
      { ord: 4, no: 4, checkIn: "2026-11-05", checkOut: "2026-11-06", rooms: ["105", "106"] },
    ]);
  });

  it("melewati baris kosong bernomor urut/TOTAL, menolak kamar duplikat & malam tumpang tindih, dan mengizinkan checkout-checkin di hari sama", () => {
    const r = parseWaBookings([
      HEAD,
      [1, "A", "1", "101", "01/11/2026", "02/11/2026"],
      [2, "B", "1", "101", "02/11/2026", "03/11/2026"],
      [3, null, null, null, null, null],
      ["TOTAL", null, null, null, null, null],
    ]);
    expect(r.problems).toEqual([]);
    expect(r.bookings).toHaveLength(2);

    const dup = parseWaBookings([
      HEAD,
      [1, "A", "1", "101, 101", "01/11/2026", "02/11/2026"],
      [2, "B", "1", "102", "01/11/2026", "03/11/2026"],
      [3, "C", "1", "102", "02/11/2026", "04/11/2026"],
    ]);
    expect(dup.problems).toHaveLength(2);
    expect(dup.problems[0]).toMatch(/duplikat/i);
    expect(dup.problems[1]).toMatch(/tumpang tindih|duplikat/i);
  });

  it("mengekstrak nilai sel ExcelJS richText, hyperlink, formula, dan menolak error formula", () => {
    expect(unwrapExcelCellValue({ richText: [{ text: "NO " }, { text: "KAMAR" }] })).toBe("NO KAMAR");
    expect(unwrapExcelCellValue({ text: "101", hyperlink: "https://example.com" })).toBe("101");
    expect(unwrapExcelCellValue({ formula: "C2+1", result: 46331 })).toBe(46331);
    expect(unwrapExcelCellValue({ formula: "C2+1", result: { error: "#REF!" } })).toBeNull();
    expect(unwrapExcelCellValue({ error: "#VALUE!" })).toBeNull();
  });
});

describe("waNightsIn: deduplikasi multi-segmen pada kamar & malam sama", () => {
  it("menghitung 1 malam saat 1 kamar terpecah 2 segmen pada tanggal sama tetapi tetap menjumlahkan seluruh revenue", () => {
    const s = waNightsIn(
      [
        { row_no: 1, night: "2026-03-18", room: "118", lodging: 613_000, segment: "FIT" },
        { row_no: 1, night: "2026-03-18", room: "118", lodging: 298_000, segment: "WALK IN" },
      ],
      { since: "2026-03-01", until: "2026-03-31" },
      "2026-03-31",
    );
    expect(s.nights).toBe(1);
    expect(s.revenue).toBe(911_000);
    expect(s.bySegment).toEqual({ FIT: 1 });
  });
});

describe("bookingsIn: closings counted on the check-in date", () => {
  const list = [
    { ord: 1, no: 1, checkIn: "2026-11-01", checkOut: "2026-11-02", rooms: ["131"] },
    { ord: 2, no: 2, checkIn: "2026-11-02", checkOut: "2026-11-03", rooms: ["119"] },
    { ord: 3, no: 3, checkIn: "2026-11-08", checkOut: "2026-11-09", rooms: ["101"] },
  ];
  it("counts the bookings whose check-in falls in the period", () => {
    expect(bookingsIn(list, { since: "2026-11-02", until: "2026-11-08" })).toBe(2);
    expect(bookingsIn([], { since: "2026-11-02", until: "2026-11-08" })).toBe(0);
  });
});

describe("waNightsIn: WA room nights next to VHP", () => {
  const n = (night: string, room: string, lodging: number | null, segment: string | null, row_no = 1) => ({ row_no, night, room, lodging, segment });
  it("adds room revenue per guest type and lists nights VHP has no room charge for", () => {
    const s = waNightsIn([n("2026-11-01", "131", 500_000, "FIT"), n("2026-11-02", "119", 363_000, "WALK IN", 2), n("2026-11-21", "535", null, null, 29), n("2026-11-26", "101", null, null, 30)], { since: "2026-11-01", until: "2026-11-30" }, "2026-11-24");
    expect(s).toEqual({ nights: 2, revenue: 863_000, bySegment: { FIT: 1, "WALK IN": 1 }, missing: ["no 29: kamar 535 malam 21 Nov"] });
  });
});
