import { describe, expect, it } from "vitest";
import { dataReminders } from "./data-status";
import { needs } from "./needs";

const upload = (start: string, end: string, exported: string) => ({
  period_start: start, period_end: end, revenue_source: "fo", journal_filename: "a.txt", purchase_filename: "b.txt", revenue_filename: "c.txt", fo_journal_filename: "d.txt",
  revenue_exported_at: exported, journal_exported_at: exported, purchase_exported_at: exported, fo_journal_exported_at: exported,
});
const reminders = (today: string, end: string) => dataReminders({ today, meetings: [upload("2026-10-01", "2026-10-31", "2026-11-05T03:00:00Z"), upload("2026-11-01", end, `${today}T03:00:00Z`)], notConnected: [] });
const base = { today: "2026-11-24", reminders: null, balance: null, waImport: undefined };

describe("needs: the 'Perlu Anda' box", () => {
  it("is empty when nothing has to be done", () => {
    expect(needs(base).items).toEqual([]);
    expect(needs({ ...base, balance: { remaining: 9e6, daysLeft: 30 } }).items).toEqual([]);
    expect(needs({ ...base, balance: { remaining: 9e6, daysLeft: null } }).items).toEqual([]);
  });

  it("says on which day the ad balance ends and the last day to top up", () => {
    expect(needs({ ...base, balance: { remaining: 1_531_493, daysLeft: 6 } }).items).toEqual([
      { title: "Saldo iklan habis sekitar Senin 30 Nov", detail: "Sisa Rp1.531.493. Isi paling lambat Minggu 29 Nov.", href: "/marketing?bagian=google", action: "Lihat saldo" },
    ]);
    expect(needs({ ...base, balance: { remaining: 1000, daysLeft: 0 } }).items[0].detail).toContain("Isi sekarang");
  });

  it("lists the missing data after the balance, with what is missing and without dead upload links", () => {
    const r = needs({ ...base, reminders: reminders("2026-11-24", "2026-11-22"), balance: { remaining: 1e6, daysLeft: 4 } });
    expect(r.items.map((i) => i.title)).toEqual(["Saldo iklan habis sekitar Sabtu 28 Nov", "Data VHP belum lengkap"]);
    expect(r.items[1].detail).toContain("Revenue (23 Nov)");
    expect(r.items[1].href).toBeUndefined();
    expect(r.items[1].action).toBeUndefined();
    expect(r.note).toBeNull();
  });

  it("puts data that is more than a week behind first", () => {
    const r = needs({ ...base, reminders: reminders("2026-11-24", "2026-11-10"), balance: { remaining: 1e6, daysLeft: 4 } });
    expect(r.items[0].title).toMatch(/^Sudah 13 hari data VHP belum tersinkron/);
    expect(r.items[0].href).toBeUndefined();
  });

  it("complete but provisional data is a note, not a task", () => {
    const r = needs({ ...base, reminders: reminders("2026-11-24", "2026-11-23") });
    expect(r.items).toEqual([]);
    expect(r.note).toMatch(/masih sementara/);
  });

  it("asks for CS's booking file when it was never imported or is more than a week old", () => {
    expect(needs({ ...base, waImport: null }).items[0]).toMatchObject({ title: "Import file BOOKING BY WA", detail: "Belum pernah diimport.", action: "Import" });
    expect(needs({ ...base, waImport: "2026-11-16T05:00:00Z" }).items[0].detail).toBe("Terakhir diimport 16 Nov.");
    expect(needs({ ...base, waImport: "2026-11-20T05:00:00Z" }).items).toEqual([]);
    expect(needs(base).items, "not read (no Marketing access): nothing asked").toEqual([]);
  });

  it("hides the BOOKING BY WA import prompt for read-only accounts while keeping informational items", () => {
    const r = needs({
      ...base,
      reminders: reminders("2026-11-24", "2026-11-22"),
      balance: { remaining: 1_500_000, daysLeft: 4 },
      waImport: null,
      readOnly: true,
    });
    expect(r.items.map((i) => i.title)).toEqual([
      "Saldo iklan habis sekitar Sabtu 28 Nov",
      "Data VHP belum lengkap",
    ]);
    expect(r.items.some((i) => i.title === "Import file BOOKING BY WA")).toBe(false);
    expect(needs({ ...base, waImport: "2026-11-10T05:00:00Z", readOnly: true }).items).toEqual([]);
  });

  it("uses VHP Cloud auto-sync title without manual upload link when auto-sync is waiting for data", () => {
    const autoReminders = dataReminders({
      today: "2026-12-06",
      meetings: [upload("2026-11-01", "2026-11-30", "2026-12-01T00:05:00+07:00"), upload("2026-12-01", "2026-12-02", "2026-12-03T00:05:00+07:00")],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-05T19:00:00Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-04",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-05T19:00:00Z",
      },
    });
    const r = needs({ ...base, today: "2026-12-06", reminders: autoReminders });
    expect(r.items[0]).toMatchObject({
      title: "Sinkronisasi otomatis VHP Cloud masih menunggu data:",
    });
    expect(r.items[0].detail).not.toContain("Pembelian");
    expect(r.items[0].href).toBeUndefined();
    expect(r.items[0].action).toBeUndefined();
    expect(r.items.some((it) => it.href === "/upload-mingguan")).toBe(false);
  });

  it("does not add a notification when daily VHP streams are complete and only monthly RCV To GL is pending", () => {
    const autoReminders = dataReminders({
      today: "2026-12-06",
      meetings: [
        upload("2026-11-01", "2026-11-30", "2026-12-01T00:05:00+07:00"),
        { ...upload("2026-12-01", "2026-12-05", "2026-12-06T00:05:00+07:00"), purchase_filename: "(Belum diunggah)" },
      ],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:00:00Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-06T02:00:00Z",
        receivingInventoryRows: 0,
        receivingDateTo: null,
      },
    });
    const r = needs({ ...base, today: "2026-12-06", reminders: autoReminders });
    expect(r.items).toEqual([]);
    expect(r.note).toBeNull();
  });

  it("uses sync-check fallback detail (not RCV To GL copy) when VHP Cloud auto-sync errors with complete historical rows", () => {
    const errReminders = dataReminders({
      today: "2026-12-06",
      meetings: [
        upload("2026-11-01", "2026-11-30", "2026-12-01T00:05:00+07:00"),
        upload("2026-12-01", "2026-12-05", "2026-12-06T00:05:00+07:00"),
      ],
      notConnected: [],
      vhpCloudSync: {
        status: "error",
        lastSyncedAt: "2026-12-06T02:00:00Z",
        businessDate: "2026-12-06",
      },
    });
    const r = needs({ ...base, today: "2026-12-06", reminders: errReminders });
    expect(r.items[0].title).toContain("VHP Cloud mengalami gangguan");
    expect(r.items[0].detail).not.toContain("Transfer Receiving to GL");
  });
});
