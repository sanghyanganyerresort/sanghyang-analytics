import { describe, expect, it } from "vitest";
import { compactDays, dataBanner, dataReminders, missingDays, supersededProvisional, uploadCoverage, type UploadPeriod } from "./data-status";

const m = (start: string, end: string, extra: Partial<UploadPeriod> = {}) => ({
  period_start: start,
  period_end: end,
  revenue_source: "fo" as const,
  journal_filename: "penjualan.txt",
  purchase_filename: "(Belum diunggah)",
  ...extra,
});

describe("missingDays", () => {
  it("lists every day no upload covers", () => {
    expect(missingDays([{ start: "2026-11-01", end: "2026-11-02" }, { start: "2026-11-04", end: "2026-11-04" }], "2026-11-01", "2026-11-05")).toEqual([
      "2026-11-03",
      "2026-11-05",
    ]);
  });
});

describe("compactDays", () => {
  it("joins runs of days", () => {
    expect(compactDays(["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-17"])).toBe("1–3 Nov, 17 Nov");
    expect(compactDays([])).toBe("");
    expect(compactDays(["2026-11-30", "2026-12-01"])).toBe("30 Nov–1 Des");
  });
});

describe("uploadCoverage", () => {
  it("counts revenue only from Turnover uploads and purchases only when a purchase file was given", () => {
    const c = uploadCoverage([
      m("2026-11-01", "2026-11-16", { purchase_filename: "Pembelian1.txt", journal_filename: null }),
      m("2026-11-17", "2026-11-17"),
      m("2026-11-18", "2026-11-18", { revenue_source: "journal" }),
    ]);
    expect(c.revenue.map(({ start, end }) => ({ start, end }))).toEqual([
      { start: "2026-11-01", end: "2026-11-16" },
      { start: "2026-11-17", end: "2026-11-17" },
    ]);
    expect(c.sales.map((s) => s.start)).toEqual(["2026-11-17", "2026-11-18"]);
    expect(c.purchase.map(({ start, end }) => ({ start, end }))).toEqual([{ start: "2026-11-01", end: "2026-11-16" }]);
  });

  it("never counts a placeholder file name as data (22 Nov: an upload written outside the app hid missing days)", () => {
    const c = uploadCoverage([m("2026-11-01", "2026-11-21", { journal_filename: "(Belum diunggah)", fo_journal_filename: "(Belum diunggah)" })]);
    expect(c.sales).toEqual([]);
    expect(c.foJournal).toEqual([]);
  });

  it("membatasi cakupan pembelian VHP Cloud hingga tanggal akhir RCV To GL aktual di purchase_filename", () => {
    const c = uploadCoverage([
      m("2026-12-01", "2026-12-05", {
        purchase_filename: "vhp_cloud_readonly:receiving:2026-12-01_2026-12-03",
        purchase_exported_at: "2026-12-06T02:31:20Z",
      }),
    ]);
    expect(c.purchase.map(({ start, end }) => ({ start, end }))).toEqual([
      { start: "2026-12-01", end: "2026-12-03" },
    ]);
  });
});

describe("dataReminders", () => {
  it("lists every source with the days still missing up to yesterday", () => {
    const r = dataReminders({
      today: "2026-11-18",
      meetings: [m("2026-11-01", "2026-11-16", { purchase_filename: "Pembelian1.txt" }), m("2026-11-17", "2026-11-17")],
      notConnected: ["Liquor"],
      hkThrough: "2026-11-16",
    });
    expect(r.through).toBe("2026-11-17");
    expect(r.complete).toBe(false);
    expect(r.groups).toEqual([
      {
        name: "VHP",
        items: [
          { label: "Revenue", missing: null },
          { label: "Penjualan per Artikel", missing: null },
          // No sync/print time known for these rows, so VHP Cloud sync refresh status is shown without manual export instructions.
          { label: "Pembelian", missing: "17 Nov · menunggu sinkronisasi pembelian VHP Cloud" },
          { label: "F/O Journal", missing: "1–17 Nov" },
        ],
      },
      {
        name: "Google Sheets",
        items: [
          { label: "HK", missing: "17 Nov" },
          { label: "Liquor", missing: "belum tersambung" },
        ],
      },
    ]);
  });

  it("marks a day as not closed when its only report was printed that same day", () => {
    const r = dataReminders({
      today: "2026-11-18",
      meetings: [
        m("2026-11-01", "2026-11-16", { purchase_filename: "p.txt" }),
        // Receiving List 1-17 printed 17 Nov 12:01 WIB: 17 Nov is not closed yet.
        { ...m("2026-11-01", "2026-11-17", { purchase_filename: "p2.txt", revenue_source: null, journal_filename: null }), revenue_filename: "(Belum diunggah)", purchase_exported_at: "2026-11-17T05:01:29+00:00" },
        { ...m("2026-11-17", "2026-11-17"), revenue_exported_at: "2026-11-18T05:20:00+00:00" },
      ],
      notConnected: [],
    });
    expect(r.groups[0].items).toEqual([
      { label: "Revenue", missing: null },
      { label: "Penjualan per Artikel", missing: null },
      { label: "Pembelian", missing: "17 Nov belum tutup" },
      { label: "F/O Journal", missing: "1–17 Nov" },
    ]);
  });

  it("marks stale purchase sync after 7 days without manual export instructions", () => {
    const upload = (printed: string) => ({
      ...m("2026-11-01", "2026-11-17", { purchase_filename: "p.txt", revenue_source: null, journal_filename: null }),
      revenue_filename: "(Belum diunggah)",
      purchase_exported_at: printed,
    });
    const fresh = dataReminders({ today: "2026-11-24", meetings: [upload("2026-11-18T08:21:01+00:00")], notConnected: [] });
    expect(fresh.groups[0].items[2]).toEqual({ label: "Pembelian", missing: "18–23 Nov" });
    const stale = dataReminders({ today: "2026-11-25", meetings: [upload("2026-11-18T08:21:01+00:00")], notConnected: [] });
    expect(stale.groups[0].items[2].missing).toBe("18–24 Nov · sinkronisasi pembelian belum diperbarui (terakhir 18 Nov)");
    expect(stale.groups[0].items[2].missing).not.toMatch(/ekspor ulang/i);
  });

  it("on the 1st checks the whole previous month", () => {
    const r = dataReminders({ today: "2026-12-01", meetings: [], notConnected: [] });
    expect(r.from).toBe("2026-11-01");
    expect(r.groups[0].items[0]).toEqual({ label: "Revenue", missing: "1–30 Nov" });
  });
});

describe("dataReminders behind", () => {
  it("counts the days since the last revenue day, up to yesterday", () => {
    const r = dataReminders({ today: "2026-11-20", meetings: [m("2026-11-01", "2026-11-17")], notConnected: [] });
    expect(r.behind).toEqual({ days: 2, from: "2026-11-18", to: "2026-11-19", text: "18–19 Nov" });
  });

  it("is null when revenue reaches yesterday", () => {
    expect(dataReminders({ today: "2026-11-18", meetings: [m("2026-11-01", "2026-11-17")], notConnected: [] }).behind).toBeNull();
  });

  it("looks back past the start of the month", () => {
    const r = dataReminders({ today: "2026-12-02", meetings: [m("2026-11-01", "2026-11-28")], notConnected: [] });
    expect(r.behind).toMatchObject({ days: 3, from: "2026-11-29", to: "2026-12-01" });
  });

  it("is null without any revenue upload (nothing to count from)", () => {
    expect(dataReminders({ today: "2026-11-20", meetings: [], notConnected: [] }).behind).toBeNull();
  });
});

describe("dataBanner (owner 21–22 Nov: one banner; weekly uploads are provisional, the monthly one is final)", () => {
  const full = (extra = {}) => ({ purchase_filename: "Pembelian.txt", fo_journal_filename: "fo.txt", ...extra });
  // October uploaded complete, so last month never turns the banner red unless a test says so.
  const oct = m("2026-10-01", "2026-10-31", full({ purchase_exported_at: "2026-11-02T01:00:00Z" }));

  it("is red only when revenue is more than 7 days behind, and lists everything still missing", () => {
    const b = dataBanner(dataReminders({ today: "2026-11-26", meetings: [oct, m("2026-11-01", "2026-11-17", full())], notConnected: ["Liquor"], hkThrough: "2026-11-25" }));
    expect(b).toMatchObject({ tone: "red", title: "Sudah 8 hari data VHP belum tersinkron (18–25 Nov)." });
    expect(b?.items.map((i) => i.label)).toEqual(["Revenue", "Penjualan per Artikel", "Pembelian", "F/O Journal"]);
    expect(b?.items[0]).toEqual({ label: "Revenue", missing: "18–25 Nov" });
  });

  it("is amber up to 7 days behind (weekly uploads)", () => {
    const b = dataBanner(dataReminders({ today: "2026-11-21", meetings: [oct, m("2026-11-01", "2026-11-17", full())], notConnected: [], hkThrough: "2026-11-20" }));
    expect(b).toMatchObject({ tone: "amber", title: "Data belum lengkap:" });
    expect(b?.items[0]).toEqual({ label: "Revenue", missing: "18–20 Nov" });
  });

  it("lists only what is left once revenue is in", () => {
    const b = dataBanner(
      dataReminders({
        today: "2026-11-21",
        meetings: [oct, m("2026-11-01", "2026-11-17", full()), m("2026-11-18", "2026-11-20", { fo_journal_filename: "fo.txt" })],
        notConnected: ["Liquor"],
        hkThrough: "2026-11-19",
      }),
    );
    expect(b).toMatchObject({ tone: "amber", title: "Data belum lengkap:" });
    expect(b?.items).toEqual([
      { label: "Pembelian", missing: "18–20 Nov · sinkronisasi pembelian belum diperbarui (terakhir 2 Nov)" },
      { label: "HK", missing: "20 Nov" },
    ]);
  });

  it("when everything is in, still says this month is provisional; sheets without a link never count", () => {
    const meetings = [oct, m("2026-11-01", "2026-11-20", full({ purchase_exported_at: "2026-11-21T01:00:00Z" }))];
    const b = dataBanner(dataReminders({ today: "2026-11-21", meetings, notConnected: ["Liquor"], hkThrough: "2026-11-20" }));
    expect(b).toEqual({ tone: "amber", title: "Data Nov 2026 masih sementara. Angka resmi mengikuti sinkronisasi penuh VHP Cloud (1–30 Nov) di awal Desember.", items: [] });
    expect(dataBanner(null)).toBeNull();
  });

  it("turns red after the 5th when last month was not synced complete", () => {
    const octShort = m("2026-10-01", "2026-10-30", full({ purchase_exported_at: "2026-11-02T01:00:00Z" }));
    const nov = m("2026-11-01", "2026-11-05", full({ purchase_exported_at: "2026-11-06T01:00:00Z" }));
    const b = dataBanner(dataReminders({ today: "2026-11-06", meetings: [octShort, nov], notConnected: [] }));
    expect(b).toMatchObject({ tone: "red", title: "Data Okt 2026 belum lengkap (31 Okt). Periksa sinkronisasi VHP Cloud untuk periode 1–31 Okt." });
    // Up to the 5th the admin may still be correcting last month: not red yet.
    expect(dataBanner(dataReminders({ today: "2026-11-05", meetings: [octShort, nov], notConnected: [] }))?.tone).toBe("amber");
  });
});

describe("provisional days (owner 21 Nov: pulling through today is allowed, marked as not final)", () => {
  it("names today's VHP data as provisional in the banner, even when the rest is complete", () => {
    const meetings = [m("2026-10-01", "2026-10-31", { fo_journal_filename: "fo.txt", purchase_filename: "P.txt", purchase_exported_at: "2026-11-02T01:00:00Z" }), m("2026-11-01", "2026-11-21", { fo_journal_filename: "fo.txt", purchase_filename: "P.txt", revenue_exported_at: "2026-11-21T11:02:00Z", journal_exported_at: "2026-11-21T11:02:00Z", fo_journal_exported_at: "2026-11-21T11:02:00Z", purchase_exported_at: "2026-11-21T11:02:00Z" })];
    const r = dataReminders({ today: "2026-11-21", meetings, notConnected: [], hkThrough: "2026-11-20" });
    expect(r.provisional).toEqual(["Revenue", "Penjualan per Artikel", "Pembelian", "F/O Journal"]);
    const b = dataBanner(r);
    expect(b?.tone).toBe("amber");
    expect(b?.items).toEqual([
      { label: "Revenue", missing: "21 Nov sementara, diperbarui otomatis besok" },
      { label: "Penjualan per Artikel", missing: "21 Nov sementara, diperbarui otomatis besok" },
      { label: "Pembelian", missing: "21 Nov sementara, diperbarui otomatis besok" },
      { label: "F/O Journal", missing: "21 Nov sementara, diperbarui otomatis besok" },
    ]);
  });

  it("adds the note to a source that is also missing days", () => {
    const meetings = [m("2026-10-01", "2026-10-31", { fo_journal_filename: "fo.txt", purchase_filename: "P.txt" }), m("2026-11-01", "2026-11-17", { fo_journal_filename: "fo.txt", purchase_filename: "P.txt" }), m("2026-11-21", "2026-11-21", { journal_filename: null, revenue_exported_at: "2026-11-21T11:02:00Z" })];
    const b = dataBanner(dataReminders({ today: "2026-11-21", meetings, notConnected: [] }));
    expect(b?.items.find((i) => i.label === "Revenue")).toEqual({ label: "Revenue", missing: "18–20 Nov · 21 Nov sementara, diperbarui otomatis besok" });
  });
});

describe("supersededProvisional (owner 21 Nov: a later pull replaces a not-final one)", () => {
  const up = (id: string, start: string, end: string, printed: string | null, kinds = { revenue: true, journal: true, purchase: false, foJournal: true }) => ({ id, start, end, printed, kinds });
  const mine = up("new", "2026-11-01", "2026-11-22", "2026-11-23");

  it("drops an upload of the same start whose last day was not closed when it was printed", () => {
    expect(supersededProvisional(mine, [up("a", "2026-11-01", "2026-11-21", "2026-11-21")])).toEqual(["a"]);
  });

  it("keeps final uploads, other starts, uploads with data the new one lacks, and unknown print days", () => {
    expect(
      supersededProvisional(mine, [
        up("final", "2026-11-01", "2026-11-20", "2026-11-21"),
        up("other-start", "2026-11-21", "2026-11-21", "2026-11-21"),
        up("has-purchase", "2026-11-01", "2026-11-21", "2026-11-21", { revenue: true, journal: true, purchase: true, foJournal: true }),
        up("unknown", "2026-11-01", "2026-11-21", null),
      ]),
    ).toEqual([]);
  });

  it("treats an upload whose last day was not closed (room revenue 0) as provisional, whenever it was pulled", () => {
    expect(supersededProvisional(mine, [{ ...up("a", "2026-11-01", "2026-11-21", "2026-11-22"), open: true }])).toEqual(["a"]);
  });

  it("does nothing when the new pull is itself not after that day", () => {
    expect(supersededProvisional(up("new", "2026-11-01", "2026-11-22", "2026-11-21"), [up("a", "2026-11-01", "2026-11-21", "2026-11-21")])).toEqual([]);
  });
});

describe("day not closed in VHP (owner 22 Nov: room revenue 0 on the last day although pulled the day after)", () => {
  it("keeps the last day 'belum tutup' when the report says its room revenue is still 0", () => {
    const meetings = [
      m("2026-11-01", "2026-11-21", { fo_journal_filename: "fo.txt", purchase_filename: "P.txt", revenue_exported_at: "2026-11-22T02:00:00Z", journal_exported_at: "2026-11-22T02:00:00Z", fo_journal_exported_at: "2026-11-22T02:00:00Z", purchase_exported_at: "2026-11-22T02:00:00Z", revenue_open_day: true }),
    ];
    const r = dataReminders({ today: "2026-11-22", meetings, notConnected: [] });
    expect(r.groups[0].items[0]).toEqual({ label: "Revenue", missing: "21 Nov belum tutup" });
  });
});

describe("VHP Cloud auto-sync menonaktifkan banner unggah manual saat aliran sehat", () => {
  it("menghilangkan banner kuning unggah manual saat Nov lengkap dan Des tersinkron sampai Night Audit terakhir", () => {
    const meetings = [
      m("2026-11-01", "2026-11-30", {
        fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
        purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
        revenue_exported_at: "2026-12-01T00:05:00+07:00",
        journal_exported_at: "2026-12-01T00:05:00+07:00",
        fo_journal_exported_at: "2026-12-01T00:05:00+07:00",
        purchase_exported_at: "2026-12-01T00:05:00+07:00",
      }),
      m("2026-12-01", "2026-12-04", {
        fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-04",
        revenue_exported_at: "2026-12-05T00:05:00+07:00",
        journal_exported_at: "2026-12-05T00:05:00+07:00",
        fo_journal_exported_at: "2026-12-05T00:05:00+07:00",
      }),
    ];
    const r = dataReminders({
      today: "2026-12-06",
      meetings,
      notConnected: [],
      hkThrough: "2026-11-30",
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-05T19:00:00Z", // 2026-12-06 02:00 WIB
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-04",
      },
    });
    expect(r.vhpAutoSync?.active).toBe(true);
    expect(r.behind).toBeNull();
    expect(r.lastMonth).toBeNull();
    expect(dataBanner(r)).toBeNull();
  });

  it("menampilkan peringatan merah jujur bila status sinkronisasi otomatis VHP Cloud error", () => {
    const r = dataReminders({
      today: "2026-12-06",
      meetings: [],
      notConnected: [],
      vhpCloudSync: {
        status: "error",
        lastSyncedAt: "2026-12-05T19:00:00Z",
        businessDate: "2026-12-06",
      },
    });
    const b = dataBanner(r);
    expect(b?.tone).toBe("red");
    expect(b?.title).toMatch(/VHP Cloud mengalami gangguan/i);
  });

  it("tetap menandai Pembelian belum lengkap bila stream receiving error atau belum pernah sinkron meski fo-turnover ok", () => {
    const meetings = [
      m("2026-11-01", "2026-11-30", {
        fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
        purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
        revenue_exported_at: "2026-12-01T00:05:00+07:00",
        journal_exported_at: "2026-12-01T00:05:00+07:00",
        fo_journal_exported_at: "2026-12-01T00:05:00+07:00",
        purchase_exported_at: "2026-12-01T00:05:00+07:00",
      }),
      m("2026-12-01", "2026-12-04", {
        fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-04",
        revenue_exported_at: "2026-12-05T00:05:00+07:00",
        journal_exported_at: "2026-12-05T00:05:00+07:00",
        fo_journal_exported_at: "2026-12-05T00:05:00+07:00",
      }),
    ];
    const r = dataReminders({
      today: "2026-12-06",
      meetings,
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-05T19:00:00Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-04",
        receivingStatus: "error",
        receivingLastSyncedAt: "2026-12-05T19:00:00Z",
      },
    });
    const b = dataBanner(r);
    expect(b?.tone).toBe("amber");
    expect(b?.items).toEqual([{ label: "Pembelian", missing: "1–4 Des · sinkronisasi gagal" }]);
  });

  it("tidak memunculkan banner peringatan global saat stream receiving sehat tetapi inventory_rows = 0 (RCV To GL diposting bulanan), sambil tetap mencatat purchaseGlPending", () => {
    const meetings = [
      m("2026-11-01", "2026-11-30", {
        fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
        purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
        revenue_exported_at: "2026-12-06T02:29:11Z",
        journal_exported_at: "2026-12-06T02:29:11Z",
        fo_journal_exported_at: "2026-12-06T02:29:11Z",
        purchase_exported_at: "2026-12-06T02:29:11Z",
      }),
      m("2026-12-01", "2026-12-02", {
        fo_journal_filename: "3 fo journal 01-02 Des.txt",
        purchase_filename: "4 pembelian 01-02 Des.txt",
        revenue_exported_at: "2026-12-03T09:06:28Z",
        journal_exported_at: "2026-12-03T09:06:28Z",
        fo_journal_exported_at: "2026-12-03T09:06:28Z",
        purchase_exported_at: "2026-12-03T09:38:46Z",
      }),
      m("2026-12-01", "2026-12-05", {
        fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-05",
        purchase_filename: "(Belum diunggah)",
        revenue_exported_at: "2026-12-06T02:31:20Z",
        journal_exported_at: "2026-12-06T02:31:20Z",
        fo_journal_exported_at: "2026-12-06T02:31:20Z",
      }),
    ];
    const r = dataReminders({
      today: "2026-12-06",
      meetings,
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-06T02:59:50Z",
        receivingInventoryRows: 0,
        receivingDateTo: null,
      },
    });
    expect(r.groups[0].items.find((i) => i.label === "Pembelian")).toEqual({ label: "Pembelian", missing: null });
    expect(r.purchaseGlPending).toBe("3–5 Des");
    expect(dataBanner(r)).toBeNull();
  });

  it("menghilangkan banner dan mengosongkan purchaseGlPending bila stream receiving sudah memuat baris RCV To GL sampai latestAuditDate", () => {
    const meetings = [
      m("2026-11-01", "2026-11-30", {
        fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
        purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
        revenue_exported_at: "2026-12-06T02:29:11Z",
        journal_exported_at: "2026-12-06T02:29:11Z",
        fo_journal_exported_at: "2026-12-06T02:29:11Z",
        purchase_exported_at: "2026-12-06T02:29:11Z",
      }),
      m("2026-12-01", "2026-12-05", {
        fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-05",
        purchase_filename: "vhp_cloud_readonly:receiving:2026-12-01_2026-12-05",
        revenue_exported_at: "2026-12-06T02:31:20Z",
        journal_exported_at: "2026-12-06T02:31:20Z",
        fo_journal_exported_at: "2026-12-06T02:31:20Z",
        purchase_exported_at: "2026-12-06T02:31:20Z",
      }),
    ];
    const r = dataReminders({
      today: "2026-12-06",
      meetings,
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-06T02:59:50Z",
        receivingInventoryRows: 120,
        receivingDateTo: "2026-12-05",
      },
    });
    expect(r.purchaseGlPending).toBeNull();
    expect(dataBanner(r)).toBeNull();
  });

  it("tetap mencatat purchaseGlPending tanpa memunculkan banner global saat RCV To GL terposting sebagian (receivingDateTo < latestAuditDate), termasuk pada nama berkas meeting lama", () => {
    const nov = m("2026-11-01", "2026-11-30", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
      purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
      revenue_exported_at: "2026-12-06T02:29:11Z",
      journal_exported_at: "2026-12-06T02:29:11Z",
      fo_journal_exported_at: "2026-12-06T02:29:11Z",
      purchase_exported_at: "2026-12-06T02:29:11Z",
    });
    // Kasus A: purchase_filename sudah merekam tanggal akhir GL aktual (2026-12-03)
    const decPartialNamed = m("2026-12-01", "2026-12-05", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-05",
      purchase_filename: "vhp_cloud_readonly:receiving:2026-12-01_2026-12-03",
      revenue_exported_at: "2026-12-06T02:31:20Z",
      journal_exported_at: "2026-12-06T02:31:20Z",
      fo_journal_exported_at: "2026-12-06T02:31:20Z",
      purchase_exported_at: "2026-12-06T02:31:20Z",
    });
    const rNamed = dataReminders({
      today: "2026-12-06",
      meetings: [nov, decPartialNamed],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-06T02:59:50Z",
        receivingInventoryRows: 42,
        receivingDateTo: "2026-12-03",
      },
    });
    expect(rNamed.purchaseGlPending).toBe("4–5 Des");
    expect(dataBanner(rNamed)).toBeNull();

    // Kasus B: baris meeting lama masih berlabel _2026-12-05 sementara status.receivingDateTo = 2026-12-03
    const decLegacyNamed = {
      ...decPartialNamed,
      purchase_filename: "vhp_cloud_readonly:receiving:2026-12-01_2026-12-05",
    };
    const rLegacy = dataReminders({
      today: "2026-12-06",
      meetings: [nov, decLegacyNamed],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-06T02:59:50Z",
        receivingInventoryRows: 42,
        receivingDateTo: "2026-12-03",
      },
    });
    expect(rLegacy.purchaseGlPending).toBe("4–5 Des");
    expect(dataBanner(rLegacy)).toBeNull();
  });

  it("tetap menampilkan banner global bila stream harian (F/O Journal) tertinggal, tanpa mencampurkan Pembelian menunggu RCV To GL", () => {
    const meetings = [
      m("2026-11-01", "2026-11-30", {
        fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
        purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
        revenue_exported_at: "2026-12-01T00:05:00+07:00",
        journal_exported_at: "2026-12-01T00:05:00+07:00",
        fo_journal_exported_at: "2026-12-01T00:05:00+07:00",
        purchase_exported_at: "2026-12-05T00:05:00+07:00",
      }),
      m("2026-12-01", "2026-12-04", {
        fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-04",
        revenue_exported_at: "2026-12-05T00:05:00+07:00",
        journal_exported_at: "2026-12-05T00:05:00+07:00",
        fo_journal_exported_at: "2026-12-05T00:05:00+07:00",
      }),
      m("2026-12-01", "2026-12-05", {
        fo_journal_filename: null,
        revenue_exported_at: "2026-12-06T00:05:00+07:00",
        journal_exported_at: "2026-12-06T00:05:00+07:00",
      }),
    ];
    const r = dataReminders({
      today: "2026-12-06",
      meetings,
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-06T02:59:50Z",
        receivingInventoryRows: 0,
        receivingDateTo: null,
      },
    });
    const b = dataBanner(r);
    expect(b).toEqual({
      tone: "amber",
      title: "Sinkronisasi otomatis VHP Cloud masih menunggu data:",
      items: [{ label: "F/O Journal", missing: "5 Des" }],
    });
    expect(r.purchaseGlPending).toBe("1–5 Des");
  });

  it("tetap memperingatkan saat stream receiving error walaupun cakupan tanggal pembelian sudah ada, atau saat receiving belum pernah sinkron / basi", () => {
    const nov = m("2026-11-01", "2026-11-30", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
      purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
      revenue_exported_at: "2026-12-01T00:05:00+07:00",
      journal_exported_at: "2026-12-01T00:05:00+07:00",
      fo_journal_exported_at: "2026-12-01T00:05:00+07:00",
      purchase_exported_at: "2026-12-05T00:05:00+07:00",
    });
    const decCovered = m("2026-12-01", "2026-12-05", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-05",
      purchase_filename: "vhp_cloud_readonly:receiving:2026-12-01_2026-12-05",
      revenue_exported_at: "2026-12-06T00:05:00+07:00",
      journal_exported_at: "2026-12-06T00:05:00+07:00",
      fo_journal_exported_at: "2026-12-06T00:05:00+07:00",
      purchase_exported_at: "2026-12-06T00:05:00+07:00",
    });
    const errCovered = dataReminders({
      today: "2026-12-06",
      meetings: [nov, decCovered],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "error",
        receivingLastSyncedAt: "2026-12-06T02:59:50Z",
      },
    });
    expect(dataBanner(errCovered)).toEqual({
      tone: "amber",
      title: "Sinkronisasi otomatis VHP Cloud masih menunggu data:",
      items: [{ label: "Pembelian", missing: "sinkronisasi gagal" }],
    });

    const decNoPurchase = { ...decCovered, purchase_filename: "(Belum diunggah)", purchase_exported_at: null };
    const staleReceiving = dataReminders({
      today: "2026-12-06",
      meetings: [nov, decNoPurchase],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-03T02:59:50Z",
      },
    });
    expect(dataBanner(staleReceiving)).toEqual({
      tone: "amber",
      title: "Sinkronisasi otomatis VHP Cloud masih menunggu data:",
      items: [{ label: "Pembelian", missing: "1–5 Des · sinkronisasi tertunda (terakhir 3 Des)" }],
    });

    const staleCovered = dataReminders({
      today: "2026-12-06",
      meetings: [nov, decCovered],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-03T02:59:50Z",
      },
    });
    expect(dataBanner(staleCovered)).toEqual({
      tone: "amber",
      title: "Sinkronisasi otomatis VHP Cloud masih menunggu data:",
      items: [{ label: "Pembelian", missing: "sinkronisasi tertunda (terakhir 3 Des)" }],
    });

    const neverSyncedCovered = dataReminders({
      today: "2026-12-06",
      meetings: [nov, decCovered],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: null,
        receivingLastSyncedAt: null,
      },
    });
    expect(dataBanner(neverSyncedCovered)).toEqual({
      tone: "amber",
      title: "Sinkronisasi otomatis VHP Cloud masih menunggu data:",
      items: [{ label: "Pembelian", missing: "belum pernah tersinkron" }],
    });
  });

  it("tetap memperingatkan saat stream receiving berstatus partial (rekonsiliasi debit/kredit RCV To GL tidak seimbang)", () => {
    const nov = m("2026-11-01", "2026-11-30", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
      purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
      revenue_exported_at: "2026-12-01T00:05:00+07:00",
      journal_exported_at: "2026-12-01T00:05:00+07:00",
      fo_journal_exported_at: "2026-12-01T00:05:00+07:00",
      purchase_exported_at: "2026-12-05T00:05:00+07:00",
    });
    const decCovered = m("2026-12-01", "2026-12-05", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-05",
      purchase_filename: "vhp_cloud_readonly:receiving:2026-12-01_2026-12-05",
      revenue_exported_at: "2026-12-06T00:05:00+07:00",
      journal_exported_at: "2026-12-06T00:05:00+07:00",
      fo_journal_exported_at: "2026-12-06T00:05:00+07:00",
      purchase_exported_at: "2026-12-06T00:05:00+07:00",
    });
    const rPartial = dataReminders({
      today: "2026-12-06",
      meetings: [nov, decCovered],
      notConnected: [],
      vhpCloudSync: {
        status: "partial",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "partial",
        receivingLastSyncedAt: "2026-12-06T02:59:50Z",
        receivingInventoryRows: 42,
        receivingDateTo: "2026-12-05",
      },
    });
    expect(dataBanner(rPartial)).toEqual({
      tone: "amber",
      title: "Sinkronisasi otomatis VHP Cloud masih menunggu data:",
      items: [{ label: "Pembelian", missing: "rekonsiliasi debit/kredit belum seimbang" }],
    });
  });

  it("membatasi purchaseGlPending pada rentang bulan aktif saat receivingDateTo menunjuk bulan sebelumnya", () => {
    const nov = m("2026-11-01", "2026-11-30", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
      purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
      revenue_exported_at: "2026-12-01T00:05:00+07:00",
      journal_exported_at: "2026-12-01T00:05:00+07:00",
      fo_journal_exported_at: "2026-12-01T00:05:00+07:00",
      purchase_exported_at: "2026-12-05T00:05:00+07:00",
    });
    const decLegacy = m("2026-12-01", "2026-12-05", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-05",
      purchase_filename: "vhp_cloud_readonly:receiving:2026-12-01_2026-12-05",
      revenue_exported_at: "2026-12-06T00:05:00+07:00",
      journal_exported_at: "2026-12-06T00:05:00+07:00",
      fo_journal_exported_at: "2026-12-06T00:05:00+07:00",
      purchase_exported_at: "2026-12-06T00:05:00+07:00",
    });
    const r = dataReminders({
      today: "2026-12-06",
      meetings: [nov, decLegacy],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-06T02:59:50Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-05",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-06T02:59:50Z",
        receivingInventoryRows: 10,
        receivingDateTo: "2026-11-28",
      },
    });
    expect(r.purchaseGlPending).toBe("1–5 Des");
    expect(dataBanner(r)).toBeNull();
  });

  it("tidak mencampurkan Google Sheets HK atau teks legacy Pembelian ke banner merah gangguan VHP Cloud", () => {
    const nov = m("2026-11-01", "2026-11-30", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
      purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
      revenue_exported_at: "2026-12-01T00:05:00+07:00",
      journal_exported_at: "2026-12-01T00:05:00+07:00",
      fo_journal_exported_at: "2026-12-01T00:05:00+07:00",
      purchase_exported_at: "2026-12-05T00:05:00+07:00",
    });
    const dec = m("2026-12-01", "2026-12-04", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-04",
      purchase_filename: "(Belum diunggah)",
      revenue_exported_at: "2026-12-05T00:05:00+07:00",
      journal_exported_at: "2026-12-05T00:05:00+07:00",
      fo_journal_exported_at: "2026-12-05T00:05:00+07:00",
    });
    const r = dataReminders({
      today: "2026-12-06",
      meetings: [nov, dec],
      notConnected: [],
      hkThrough: "2026-11-30",
      vhpCloudSync: {
        status: "error",
        lastSyncedAt: "2026-12-06T02:00:00Z",
        businessDate: "2026-12-06",
        latestAuditDate: "2026-12-04",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-06T02:00:00Z",
      },
    });
    const b = dataBanner(r);
    expect(b?.tone).toBe("red");
    expect(b?.items.some((i) => i.label === "HK")).toBe(false);
    expect(b?.items.some((i) => i.label === "Pembelian")).toBe(false);
    expect(b?.items.map((i) => i.label)).toEqual(["Revenue", "Penjualan per Artikel", "F/O Journal"]);
  });

  it("pada tanggal 1 bulan baru tidak memunculkan banner global hanya karena RCV To GL bulan lalu belum diposting Accounting", () => {
    const novNoRcv = m("2026-11-01", "2026-11-30", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
      purchase_filename: "(Belum diunggah)",
      revenue_exported_at: "2026-12-01T00:05:00+07:00",
      journal_exported_at: "2026-12-01T00:05:00+07:00",
      fo_journal_exported_at: "2026-12-01T00:05:00+07:00",
    });
    const r = dataReminders({
      today: "2026-12-01",
      meetings: [novNoRcv],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-01T01:00:00Z",
        businessDate: "2026-12-01",
        latestAuditDate: "2026-11-30",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-01T01:00:00Z",
        receivingInventoryRows: 0,
        receivingDateTo: null,
      },
    });
    expect(r.purchaseGlPending).toBe("1–30 Nov");
    expect(dataBanner(r)).toBeNull();
  });

  it("tetap memperingatkan celah data kemarin bila sinkronisasi hari ini belum pernah berjalan (sync terakhir masih malam kemarin sebelum Night Audit)", () => {
    const nov = m("2026-11-01", "2026-11-30", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
      purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30",
      revenue_exported_at: "2026-12-01T00:05:00+07:00",
      journal_exported_at: "2026-12-01T00:05:00+07:00",
      fo_journal_exported_at: "2026-12-01T00:05:00+07:00",
      purchase_exported_at: "2026-12-05T00:05:00+07:00",
    });
    const dec6 = m("2026-12-01", "2026-12-06", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-06",
      purchase_filename: "(Belum diunggah)",
      revenue_exported_at: "2026-12-07T06:29:04Z",
      journal_exported_at: "2026-12-07T06:29:04Z",
      fo_journal_exported_at: "2026-12-07T06:29:04Z",
    });
    const staleYesterdayNight = dataReminders({
      today: "2026-12-08",
      meetings: [nov, dec6],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        // 2026-12-07 23:31 WIB (sebelum tengah malam & Night Audit 7 Des)
        lastSyncedAt: "2026-12-07T16:31:35.416Z",
        businessDate: "2026-12-07",
        latestAuditDate: "2026-12-06",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-07T16:31:35.416Z",
        receivingInventoryRows: 0,
        receivingDateTo: null,
      },
    });
    expect(staleYesterdayNight.behind).toEqual({
      days: 1,
      from: "2026-12-07",
      to: "2026-12-07",
      text: "7 Des",
    });
    expect(dataBanner(staleYesterdayNight)).toEqual({
      tone: "amber",
      title: "Sinkronisasi otomatis VHP Cloud masih menunggu data:",
      items: [
        { label: "Revenue", missing: "7 Des" },
        { label: "Penjualan per Artikel", missing: "7 Des" },
        { label: "F/O Journal", missing: "7 Des" },
      ],
    });

    // Setelah sinkronisasi pasca-Night Audit hari ini (8 Des 03:30 WIB) menarik data 7 Des, banner kembali bersih.
    const dec7 = m("2026-12-01", "2026-12-07", {
      fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-07",
      purchase_filename: "(Belum diunggah)",
      revenue_exported_at: "2026-12-07T20:30:00Z",
      journal_exported_at: "2026-12-07T20:30:00Z",
      fo_journal_exported_at: "2026-12-07T20:30:00Z",
    });
    const freshMorning = dataReminders({
      today: "2026-12-08",
      meetings: [nov, dec7],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-07T20:30:00Z", // 2026-12-08 03:30 WIB
        businessDate: "2026-12-08",
        latestAuditDate: "2026-12-07",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-07T20:30:00Z",
        receivingInventoryRows: 0,
        receivingDateTo: null,
      },
    });
    expect(freshMorning.behind).toBeNull();
    expect(dataBanner(freshMorning)).toBeNull();
  });

  it("membaca cakupan receiving-live, receiving-gl-qty, dan receiving-hybrid-qty serta membersihkan purchaseGlPending saat Des 1–7 sudah tersinkron live", () => {
    const cov = uploadCoverage([
      m("2026-11-01", "2026-11-30", {
        purchase_filename: "vhp_cloud_readonly:receiving-gl-qty:2026-11-01_2026-11-30",
      }),
      m("2026-12-01", "2026-12-07", {
        purchase_filename: "vhp_cloud_readonly:receiving-live:2026-12-01_2026-12-07",
      }),
    ]);
    expect(cov.purchase.map(({ start, end }) => ({ start, end }))).toEqual([
      { start: "2026-11-01", end: "2026-11-30" },
      { start: "2026-12-01", end: "2026-12-07" },
    ]);

    const r = dataReminders({
      today: "2026-12-08",
      meetings: [
        m("2026-11-01", "2026-11-30", {
          fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-11-01_2026-11-30",
          purchase_filename: "vhp_cloud_readonly:receiving-gl-qty:2026-11-01_2026-11-30",
        }),
        m("2026-12-01", "2026-12-07", {
          fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-07",
          purchase_filename: "vhp_cloud_readonly:receiving-live:2026-12-01_2026-12-07",
          revenue_exported_at: "2026-12-07T20:30:00Z",
          journal_exported_at: "2026-12-07T20:30:00Z",
          fo_journal_exported_at: "2026-12-07T20:30:00Z",
          purchase_exported_at: "2026-12-07T20:30:00Z",
        }),
      ],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2026-12-07T20:30:00Z",
        businessDate: "2026-12-08",
        latestAuditDate: "2026-12-07",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2026-12-07T20:30:00Z",
        receivingInventoryRows: 200,
        receivingDateTo: "2026-12-07",
      },
    });
    expect(r.complete).toBe(true);
    expect(r.purchaseGlPending).toBeNull();
    expect(dataBanner(r)).toBeNull();
  });

  it("menganggap periode 0 pengiriman (mis. 1 Jan tersinkron penuh full_period_covered) tetap tercakup tanpa purchaseGlPending", () => {
    const r = dataReminders({
      today: "2027-01-02",
      meetings: [
        m("2026-12-01", "2026-12-31", {
          fo_journal_filename: "vhp_cloud_readonly:fo-journal:2026-12-01_2026-12-31",
          purchase_filename: "vhp_cloud_readonly:receiving-live:2026-12-01_2026-12-31",
        }),
        m("2027-01-01", "2027-01-01", {
          fo_journal_filename: "vhp_cloud_readonly:fo-journal:2027-01-01_2027-01-01",
          purchase_filename: "vhp_cloud_readonly:receiving-live:2027-01-01_2027-01-01",
          revenue_exported_at: "2027-01-01T20:30:00Z",
          journal_exported_at: "2027-01-01T20:30:00Z",
          fo_journal_exported_at: "2027-01-01T20:30:00Z",
          purchase_exported_at: "2027-01-01T20:30:00Z",
        }),
      ],
      notConnected: [],
      vhpCloudSync: {
        status: "ok",
        lastSyncedAt: "2027-01-01T20:30:00Z",
        businessDate: "2027-01-02",
        latestAuditDate: "2027-01-01",
        receivingStatus: "ok",
        receivingLastSyncedAt: "2027-01-01T20:30:00Z",
        receivingInventoryRows: 0,
        receivingDateTo: "2027-01-01",
      },
    });
    expect(r.complete).toBe(true);
    expect(r.purchaseGlPending).toBeNull();
    expect(dataBanner(r)).toBeNull();
  });
});
