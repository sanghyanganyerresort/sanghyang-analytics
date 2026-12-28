import { describe, expect, it } from "vitest";
import {
  buildGanttRows,
  buildGroupedGanttRows,
  buildHierarchicalTimeline,
  buildTimelineScale,
  collapseAllYears,
  collectGroupIdsByLevel,
  computeBarGeometry,
  computeDateLineX,
  computeHierarchicalBarGeometry,
  computeHierarchicalDateX,
  createDefaultColumnExpansion,
  expandAllYears,
  expandDateIntoView,
  expandQuarterWeeks,
  inclusiveDurationDays,
  summarizeScheduleCompletion,
  type GanttFilterState,
  type GroupedGanttGroupRow,
} from "./gantt-tree";
import type { MarketingScheduleItem } from "./types";

function makeItem(overrides: Partial<MarketingScheduleItem> & { id: string; title: string }): MarketingScheduleItem {
  return {
    propertyId: "prop-1",
    parentId: null,
    dependsOnId: null,
    outletKey: "sunset-grill",
    itemKind: "promo",
    description: "",
    startDate: "2026-06-01",
    endDate: "2026-06-10",
    status: "active",
    progressPct: 0,
    picName: "Fadil",
    channel: "Instagram",
    sourceType: "manual",
    sourcePlatform: null,
    sourceRef: null,
    sourceUrl: null,
    userEdited: true,
    sortOrder: 0,
    version: 1,
    createdBy: "farras",
    updatedBy: "farras",
    createdAt: "2026-05-01T00:00:00.000Z",
    updatedAt: "2026-05-01T00:00:00.000Z",
    ...overrides,
  };
}

const NO_FILTER: GanttFilterState = { outlet: "all", status: "all", source: "all", search: "" };

describe("gantt-tree: hierarki WBS, rollup otomatis, filter, anti-siklus, dan geometri skala", () => {
  it("menyusun hierarki WBS (1, 1.1, 1.1.1, 1.2, 2) dan menghitung rollup tanggal serta progres berbobot durasi", () => {
    const program = makeItem({
      id: "p1",
      title: "Kampanye Libur Sekolah",
      itemKind: "program",
      startDate: "2026-06-15",
      endDate: "2026-06-20",
      progressPct: 0,
      sortOrder: 1,
    });
    // Anak A: 10 hari (2026-06-01..2026-06-10), progres 100%
    const childA = makeItem({
      id: "c1",
      parentId: "p1",
      title: "Teaser Reels IG",
      itemKind: "promo",
      startDate: "2026-06-01",
      endDate: "2026-06-10",
      progressPct: 0, // di-rollup dari cucu
      sortOrder: 1,
    });
    const grandChildA = makeItem({
      id: "g1",
      parentId: "c1",
      title: "Produksi Video Pantai",
      itemKind: "task",
      startDate: "2026-06-01",
      endDate: "2026-06-10",
      progressPct: 100,
      sortOrder: 1,
    });
    // Anak B: 30 hari (2026-06-11..2026-07-10), progres 20%
    const childB = makeItem({
      id: "c2",
      parentId: "p1",
      title: "Paket Seafood Keluarga",
      itemKind: "task",
      startDate: "2026-06-11",
      endDate: "2026-07-10",
      progressPct: 20,
      sortOrder: 2,
    });
    const root2 = makeItem({
      id: "p2",
      title: "Promo Kemerdekaan",
      outletKey: "resort",
      startDate: "2026-08-01",
      endDate: "2026-08-20",
      progressPct: 50,
      sortOrder: 2,
    });

    const rows = buildGanttRows([program, childA, grandChildA, childB, root2], new Set(), NO_FILTER);
    expect(rows.map((r) => [r.item.id, r.wbs, r.depth])).toEqual([
      ["p1", "1", 0],
      ["c1", "1.1", 1],
      ["g1", "1.1.1", 2],
      ["c2", "1.2", 1],
      ["p2", "2", 0],
    ]);

    const p1Row = rows[0];
    expect(p1Row.isSummary).toBe(true);
    expect(p1Row.hasChildren).toBe(true);
    expect(p1Row.childCount).toBe(2);
    expect(p1Row.descendantCount).toBe(3);
    expect(p1Row.effectiveStart).toBe("2026-06-01");
    expect(p1Row.effectiveEnd).toBe("2026-07-10");
    expect(p1Row.durationDays).toBe(40);
    // Rata-rata berbobot durasi: (10 * 100 + 30 * 20) / 40 = 1600 / 40 = 40%
    expect(p1Row.effectiveProgress).toBe(40);
  });

  it("menghormati tombol lipat (collapsedIds) baik tanpa filter maupun saat filter outlet aktif", () => {
    const parent = makeItem({
      id: "p1",
      title: "Program Nataru",
      outletKey: "resort",
      itemKind: "program",
      startDate: "2026-12-01",
      endDate: "2026-12-31",
    });
    const child = makeItem({
      id: "c1",
      parentId: "p1",
      title: "Dinner BBQ Pantai",
      outletKey: "sunset-grill",
      itemKind: "task",
      startDate: "2026-12-24",
      endDate: "2026-12-25",
      progressPct: 80,
    });
    const other = makeItem({
      id: "p2",
      title: "Promo D'Spa",
      outletKey: "dspa",
      startDate: "2026-11-01",
      endDate: "2026-11-15",
    });

    // Dilipat tanpa filter -> hanya induk + item lain yang tampil, rollup induk tetap utuh
    const collapsed = buildGanttRows([parent, child, other], new Set(["p1"]), NO_FILTER);
    expect(collapsed.map((r) => r.item.id)).toEqual(["p2", "p1"]);
    const p1Collapsed = collapsed.find((r) => r.item.id === "p1")!;
    expect(p1Collapsed.effectiveProgress).toBe(80);
    expect(p1Collapsed.descendantCount).toBe(1);

    const outletFilter: GanttFilterState = {
      outlet: "sunset-grill",
      status: "all",
      source: "all",
      search: "",
    };

    // Filter outlet = "sunset-grill" tanpa collapse -> induk dipertahankan sebagai konteks dan anak tampil
    const filteredExpanded = buildGanttRows([parent, child, other], new Set(), outletFilter);
    expect(filteredExpanded.map((r) => ({ id: r.item.id, wbs: r.wbs, matches: r.matchesFilter }))).toEqual([
      { id: "p1", wbs: "1", matches: false },
      { id: "c1", wbs: "1.1", matches: true },
    ]);

    // Filter outlet = "sunset-grill" dengan induk dilipat -> collapsedIds tetap dihormati (anak tersembunyi)
    const filteredCollapsed = buildGanttRows([parent, child, other], new Set(["p1"]), outletFilter);
    expect(
      filteredCollapsed.map((r) => ({
        id: r.item.id,
        wbs: r.wbs,
        matches: r.matchesFilter,
        hasChildren: r.hasChildren,
        childCount: r.childCount,
      })),
    ).toEqual([{ id: "p1", wbs: "1", matches: false, hasChildren: true, childCount: 1 }]);
  });

  it("mengecualikan anak berstatus cancelled dari bobot progres dan rentang rollup induk bila ada anak aktif lain", () => {
    const parent = makeItem({
      id: "p-mix",
      title: "Kampanye Akhir Tahun",
      itemKind: "program",
      startDate: "2026-12-10",
      endDate: "2026-12-15",
      progressPct: 0,
      sortOrder: 1,
    });
    const activeChild = makeItem({
      id: "c-act",
      parentId: "p-mix",
      title: "Promo Dinner Aktif",
      itemKind: "task",
      startDate: "2026-12-10",
      endDate: "2026-12-19",
      status: "in_progress",
      progressPct: 80,
      sortOrder: 1,
    });
    const cancelledChild = makeItem({
      id: "c-can",
      parentId: "p-mix",
      title: "Konser Dibatalkan",
      itemKind: "task",
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      status: "cancelled",
      progressPct: 0,
      sortOrder: 2,
    });

    const rows = buildGanttRows([parent, activeChild, cancelledChild], new Set(), NO_FILTER);
    const parentRow = rows.find((r) => r.item.id === "p-mix")!;
    // Anak dibatalkan tidak boleh menarik tanggal menjadi 1..31 Des atau menurunkan progres dari 80%
    expect(parentRow.effectiveStart).toBe("2026-12-10");
    expect(parentRow.effectiveEnd).toBe("2026-12-19");
    expect(parentRow.effectiveProgress).toBe(80);
    expect(parentRow.descendantCount).toBe(2);

    // Bila seluruh anak berstatus cancelled, induk kembali memakai startDate/endDate/progressPct sendiri (monotonik)
    const allCancelledParent = makeItem({
      id: "p-all-can",
      title: "Program Dibatalkan",
      itemKind: "program",
      startDate: "2026-11-10",
      endDate: "2026-11-12",
      progressPct: 50,
    });
    const onlyCancelledChild = makeItem({
      id: "c-only-can",
      parentId: "p-all-can",
      title: "Sub-tugas Batal",
      itemKind: "task",
      startDate: "2026-11-05",
      endDate: "2026-11-20",
      status: "cancelled",
      progressPct: 10,
    });
    const allCanRows = buildGanttRows([allCancelledParent, onlyCancelledChild], new Set(), NO_FILTER);
    const allCanParentRow = allCanRows.find((r) => r.item.id === "p-all-can")!;
    expect(allCanParentRow.effectiveStart).toBe("2026-11-10");
    expect(allCanParentRow.effectiveEnd).toBe("2026-11-12");
    expect(allCanParentRow.effectiveProgress).toBe(50);
    expect(allCanParentRow.descendantCount).toBe(1);
  });

  it("melindungi pohon dari siklus (A -> B -> A), self-parent, dan parent orphan tanpa kehilangan baris", () => {
    const a = makeItem({ id: "a", parentId: "b", title: "Siklus A", sortOrder: 1 });
    const b = makeItem({ id: "b", parentId: "a", title: "Siklus B", sortOrder: 2 });
    const self = makeItem({ id: "s", parentId: "s", title: "Self Parent", sortOrder: 3 });
    const orphan = makeItem({ id: "o", parentId: "missing-uuid", title: "Orphan Child", sortOrder: 4 });

    const rows = buildGanttRows([a, b, self, orphan], new Set(), NO_FILTER);
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.depth === 0)).toBe(true);
    expect(rows.map((r) => r.wbs)).toEqual(["1", "2", "3", "4"]);
  });

  it("membangun skala waktu zoom day, week, dan month secara kontigu serta menghitung geometri batang dan garis tanggal", () => {
    expect(inclusiveDurationDays("2026-06-01", "2026-06-01")).toBe(1);
    expect(inclusiveDurationDays("2026-06-01", "2026-06-10")).toBe(10);

    for (const zoom of ["day", "week", "month"] as const) {
      const scale = buildTimelineScale("2026-01-01", "2026-12-31", zoom);
      expect(scale.zoom).toBe(zoom);
      expect(scale.totalDays).toBe(365);
      expect(scale.groups.length).toBeGreaterThan(0);
      expect(scale.columns.length).toBeGreaterThan(0);
      const colSum = scale.columns.reduce((acc, c) => acc + c.widthPx, 0);
      const grpSum = scale.groups.reduce((acc, g) => acc + g.widthPx, 0);
      expect(colSum).toBe(scale.totalWidthPx);
      expect(grpSum).toBe(scale.totalWidthPx);
      if (zoom === "day") {
        expect(scale.columns).toHaveLength(365);
        expect(scale.columns.some((c) => c.isWeekend)).toBe(true);
      }
      if (zoom === "month") {
        expect(scale.groups.map((g) => g.label)).toEqual(["2026"]);
        expect(scale.columns).toHaveLength(12);
      }
    }

    const scale = buildTimelineScale("2026-06-01", "2026-06-30", "day");
    // Batang di dalam rentang
    const inside = computeBarGeometry("2026-06-05", "2026-06-10", scale);
    expect(inside).toEqual({
      visible: true,
      leftPx: 4 * 32,
      widthPx: 6 * 32,
      clippedLeft: false,
      clippedRight: false,
    });
    // Batang terpotong kiri dan kanan
    const spanning = computeBarGeometry("2026-05-20", "2026-07-10", scale);
    expect(spanning.visible).toBe(true);
    expect(spanning.clippedLeft).toBe(true);
    expect(spanning.clippedRight).toBe(true);
    expect(spanning.leftPx).toBe(0);
    expect(spanning.widthPx).toBe(30 * 32);
    // Batang di luar rentang
    expect(computeBarGeometry("2026-07-01", "2026-07-05", scale).visible).toBe(false);
    expect(computeBarGeometry("2026-05-01", "2026-05-31", scale).visible).toBe(false);

    // Batang 1 hari pada zoom month tetap memiliki lebar minimal 8px agar bisa diklik
    const monthScale = buildTimelineScale("2026-01-01", "2026-12-31", "month");
    const oneDay = computeBarGeometry("2026-06-15", "2026-06-15", monthScale);
    expect(oneDay.visible).toBe(true);
    expect(oneDay.widthPx).toBeGreaterThanOrEqual(8);

    // Garis tanggal hari ini
    expect(computeDateLineX("2026-06-01", scale)).toBe(16);
    expect(computeDateLineX("2026-05-31", scale)).toBeNull();
    expect(computeDateLineX("2026-07-01", scale)).toBeNull();
  });
});

describe("gantt-tree: grouping baris multi-level (Outlet -> Promo/Event -> Kategori -> Item -> Sub-tugas)", () => {
  it("mengelompokkan item akar 3 tingkat, mempertahankan sub-tugas di bawah induknya, dan menghitung rollup akurat", () => {
    const promo1 = makeItem({
      id: "promo-1",
      outletKey: "sunset-grill",
      itemKind: "promo",
      campaignCategory: "potongan_harga",
      title: "Diskon 20% Seafood",
      startDate: "2026-12-01",
      endDate: "2026-12-10",
      progressPct: 100,
    });
    const sub1 = makeItem({
      id: "sub-1",
      parentId: "promo-1",
      outletKey: "sunset-grill",
      itemKind: "task",
      title: "Cetak Tent Card",
      startDate: "2026-12-01",
      endDate: "2026-12-10",
      progressPct: 100,
    });
    const promo2 = makeItem({
      id: "promo-2",
      outletKey: "sunset-grill",
      itemKind: "promo",
      campaignCategory: "harga_spesial",
      title: "Mulai Rp 199.000 Grill",
      startDate: "2026-12-11",
      endDate: "2026-12-30",
      progressPct: 40,
    });
    const ev1 = makeItem({
      id: "ev-1",
      outletKey: "sunset-grill",
      itemKind: "event",
      campaignCategory: "acara_live_music",
      title: "Sunset Acoustic Night",
      startDate: "2026-12-24",
      endDate: "2026-12-24",
      progressPct: 0,
    });
    const cancelledPromo = makeItem({
      id: "promo-cancel",
      outletKey: "sunset-grill",
      itemKind: "promo",
      campaignCategory: "potongan_harga",
      title: "Diskon Batal",
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      status: "cancelled",
      progressPct: 0,
    });
    const resortPromo = makeItem({
      id: "resort-1",
      outletKey: "resort",
      itemKind: "program",
      title: "Paket Bundling Staycation Nataru",
      startDate: "2026-12-20",
      endDate: "2026-12-31",
      progressPct: 50,
    });

    const rows = buildGroupedGanttRows([promo1, sub1, promo2, ev1, cancelledPromo, resortPromo], new Set(), NO_FILTER);

    // Urutan outlet mengikuti SCHEDULE_OUTLETS (resort sebelum sunset-grill), hanya outlet ber-item yang tampil
    const outletRows = rows.filter((r): r is GroupedGanttGroupRow => r.rowType === "group-outlet");
    expect(outletRows.map((r) => r.id)).toEqual(["grp:outlet:resort", "grp:outlet:sunset-grill"]);
    expect(outletRows.map((r) => r.label)).toEqual(["Kamar & Resort", "Sunset Grill"]);

    // Di dalam Sunset Grill: Promo dulu baru Event
    const sgKinds = rows.filter(
      (r): r is GroupedGanttGroupRow => r.rowType === "group-kind" && r.outletKey === "sunset-grill",
    );
    expect(sgKinds.map((r) => [r.id, r.label])).toEqual([
      ["grp:kind:sunset-grill:promo", "Promo"],
      ["grp:kind:sunset-grill:event", "Event"],
    ]);

    // Rollup kategori potongan_harga mengecualikan item cancelled dari rentang & progres
    const catPotongan = rows.find((r) => r.id === "grp:cat:sunset-grill:promo:potongan_harga");
    expect(catPotongan && catPotongan.rowType === "group-category").toBe(true);
    if (catPotongan && catPotongan.rowType === "group-category") {
      expect(catPotongan.label).toBe("Potongan Harga");
      expect(catPotongan.effectiveStart).toBe("2026-12-01");
      expect(catPotongan.effectiveEnd).toBe("2026-12-10");
      expect(catPotongan.effectiveProgress).toBe(100);
      expect(catPotongan.itemCount).toBe(2);
      expect(catPotongan.descendantCount).toBe(3); // promo1 + sub1 + cancelledPromo
      expect(catPotongan.hasChildren).toBe(true);
      expect(catPotongan.isSummary).toBe(true);
    }

    // Kedalaman item akar = 3, sub-tugas = 4
    const promo1Row = rows.find((r) => r.rowType === "item" && r.item.id === "promo-1");
    const sub1Row = rows.find((r) => r.rowType === "item" && r.item.id === "sub-1");
    expect(promo1Row?.depth).toBe(3);
    expect(sub1Row?.depth).toBe(4);
    expect(sub1Row?.wbs.startsWith(`${promo1Row?.wbs}.`)).toBe(true);

    // Rollup outlet Sunset Grill: 10 hari @ 100% + 20 hari @ 40% + 1 hari @ 0% = 1800 / 31 = 58%
    const sgOutlet = outletRows.find((r) => r.outletKey === "sunset-grill")!;
    expect(sgOutlet.effectiveStart).toBe("2026-12-01");
    expect(sgOutlet.effectiveEnd).toBe("2026-12-30");
    expect(sgOutlet.effectiveProgress).toBe(Math.round((10 * 100 + 20 * 40 + 1 * 0) / 31));
    expect(sgOutlet.itemCount).toBe(4);
    expect(sgOutlet.descendantCount).toBe(5);

    // Helper collectGroupIdsByLevel bekerja baik dari items maupun rows untuk aksi Ringkas 1 klik
    const groupIds = collectGroupIdsByLevel([promo1, sub1, promo2, ev1, cancelledPromo, resortPromo]);
    expect(groupIds.outletIds).toEqual(["grp:outlet:resort", "grp:outlet:sunset-grill"]);
    expect(groupIds.kindIds).toContain("grp:kind:sunset-grill:promo");
    expect(groupIds.kindIds).toContain("grp:kind:sunset-grill:event");
    expect(groupIds.categoryIds).toContain("grp:cat:sunset-grill:promo:potongan_harga");

    // Ringkas ke Outlet -> hanya baris outlet yang muncul
    const collapsedToOutlet = buildGroupedGanttRows(
      [promo1, sub1, promo2, ev1, cancelledPromo, resortPromo],
      new Set(groupIds.outletIds),
      NO_FILTER,
    );
    expect(collapsedToOutlet.map((r) => r.rowType)).toEqual(["group-outlet", "group-outlet"]);

    // Ringkas ke Kategori -> tidak ada baris item yang muncul
    const collapsedToCategory = buildGroupedGanttRows(
      [promo1, sub1, promo2, ev1, cancelledPromo, resortPromo],
      new Set(groupIds.categoryIds),
      NO_FILTER,
    );
    expect(collapsedToCategory.some((r) => r.rowType === "item")).toBe(false);
    expect(collapsedToCategory.some((r) => r.rowType === "group-category")).toBe(true);
  });
});

describe("gantt-tree: grouping kolom 4-tingkat (Tahun -> Quarter -> Minggu -> Hari) dan geometri piecewise linear", () => {
  it("membangun default expansion 2026-12-27 mencakup Hari Ibu, Natal, Hari Ini, Malam Tahun Baru, Tahun Baru serta horizon 2026-2036", () => {
    const exp = createDefaultColumnExpansion("2026-12-27", 2026, 2036);
    expect(exp.expandedYears.has(2026)).toBe(true);
    expect(exp.expandedYears.has(2027)).toBe(true);
    expect(exp.expandedYears.has(2028)).toBe(false);
    expect(exp.expandedYears.has(2036)).toBe(false);

    expect(exp.expandedQuarters.has("2026-Q4")).toBe(true);
    expect(exp.expandedQuarters.has("2027-Q1")).toBe(true);

    const scale = buildHierarchicalTimeline(2026, 2036, exp);
    expect(scale.rangeStart).toBe("2026-01-01");
    expect(scale.rangeEnd).toBe("2036-12-31");
    expect(scale.yearHeaders).toHaveLength(11);

    // 4 baris header sinkron 100% tanpa celah 1 piksel pun
    const sumW = (arr: ReadonlyArray<{ widthPx: number }>) => arr.reduce((acc, x) => acc + x.widthPx, 0);
    expect(sumW(scale.yearHeaders)).toBe(scale.totalWidthPx);
    expect(sumW(scale.quarterHeaders)).toBe(scale.totalWidthPx);
    expect(sumW(scale.weekHeaders)).toBe(scale.totalWidthPx);
    expect(sumW(scale.leafColumns)).toBe(scale.totalWidthPx);

    // Leaf columns kontigu secara piksel dan kalender
    for (let i = 1; i < scale.leafColumns.length; i++) {
      const prev = scale.leafColumns[i - 1];
      const cur = scale.leafColumns[i];
      expect(cur.leftPx).toBe(prev.leftPx + prev.widthPx);
      expect(inclusiveDurationDays(prev.endIso, cur.startIso)).toBe(2);
    }

    // Tanggal kunci akhir Desember 2026 & awal Januari 2027 tampil sebagai kolom harian 34px
    for (const keyDay of ["2026-12-22", "2026-12-24", "2026-12-25", "2026-12-27", "2026-12-31", "2027-01-01"]) {
      const leaf = scale.leafColumns.find((c) => c.granularity === "day" && c.startIso === keyDay);
      expect(leaf, `day leaf ${keyDay}`).toBeDefined();
      expect(leaf!.widthPx).toBe(34);
    }

    // Tahun terlipat 2028..2036 masing-masing tepat 112px dengan placeholder "4 Kuartal"
    const y2028 = scale.yearHeaders.find((h) => h.toggleKey === "2028")!;
    expect(y2028.isExpanded).toBe(false);
    expect(y2028.widthPx).toBe(112);
    const qPh2028 = scale.quarterHeaders.find((h) => h.startIso === "2028-01-01")!;
    expect(qPh2028.label).toBe("4 Kuartal");
    expect(qPh2028.toggleKey).toBe("2028");
    expect(qPh2028.widthPx).toBe(112);
  });

  it("menghitung geometri piecewise linear akurat melintasi hari terbuka, minggu terlipat, kuartal terlipat, dan tahun terlipat", () => {
    const exp = createDefaultColumnExpansion("2026-12-27", 2026, 2036);
    const scale = buildHierarchicalTimeline(2026, 2036, exp);

    // Batang tepat di hari terbuka (24..27 Des 2026 = 4 hari x 34px = 136px)
    const openBar = computeHierarchicalBarGeometry("2026-12-24", "2026-12-27", scale);
    const dec24Leaf = scale.leafColumns.find((c) => c.granularity === "day" && c.startIso === "2026-12-24")!;
    expect(openBar).toEqual({
      visible: true,
      leftPx: dec24Leaf.leftPx,
      widthPx: 4 * 34,
      clippedLeft: false,
      clippedRight: false,
    });

    // Garis tanggal di tengah kolom 27 Des 2026
    const dec27Leaf = scale.leafColumns.find((c) => c.granularity === "day" && c.startIso === "2026-12-27")!;
    expect(computeHierarchicalDateX("2026-12-27", scale)).toBe(dec27Leaf.leftPx + 17);
    expect(computeHierarchicalDateX("2025-12-31", scale)).toBeNull();
    expect(computeHierarchicalDateX("2037-01-01", scale)).toBeNull();

    // Batang penuh 1 tahun di tahun terlipat 2029 -> tepat mengisi 112px kolom tahun 2029
    const y2029Leaf = scale.leafColumns.find((c) => c.granularity === "year" && c.year === 2029)!;
    const full2029 = computeHierarchicalBarGeometry("2029-01-01", "2029-12-31", scale);
    expect(full2029.visible).toBe(true);
    expect(full2029.leftPx).toBe(y2029Leaf.leftPx);
    expect(full2029.widthPx).toBe(112);

    // Batang melintasi batas kuartal/minggu/hari (2026-06-01 di Q2 terlipat s.d. 2026-12-27 di hari terbuka)
    const crossBar = computeHierarchicalBarGeometry("2026-06-01", "2026-12-27", scale);
    expect(crossBar.visible).toBe(true);
    expect(crossBar.leftPx + crossBar.widthPx).toBe(dec27Leaf.leftPx + 34);

    // Helper expandAllYears, collapseAllYears, expandQuarterWeeks, expandDateIntoView
    const allCollapsed = buildHierarchicalTimeline(2026, 2036, collapseAllYears());
    expect(allCollapsed.leafColumns).toHaveLength(11);
    expect(allCollapsed.totalWidthPx).toBe(11 * 112);

    const allYearsExp = buildHierarchicalTimeline(2026, 2036, expandAllYears(2026, 2036));
    expect(allYearsExp.leafColumns).toHaveLength(44);
    expect(allYearsExp.totalWidthPx).toBe(44 * 96);

    const qWeeks2027 = buildHierarchicalTimeline(2026, 2036, expandQuarterWeeks(2027, 2026, 2036));
    expect(qWeeks2027.quarterHeaders.filter((q) => q.toggleKey.startsWith("2027-Q") && q.isExpanded)).toHaveLength(4);

    // expandDateIntoView untuk tanggal di tahun terlipat 2032 otomatis membuka tahun, kuartal, dan pekan tanggal tersebut
    const jumped = expandDateIntoView("2032-08-17", collapseAllYears(), 2026, 2036);
    const jumpedScale = buildHierarchicalTimeline(2026, 2036, jumped);
    const aug17Leaf = jumpedScale.leafColumns.find((c) => c.granularity === "day" && c.startIso === "2032-08-17");
    expect(aug17Leaf).toBeDefined();
    expect(aug17Leaf!.widthPx).toBe(34);
  });

  it("regresi adversarial: sub-tugas mewarisi jenis & kategori kampanye akarnya saat disaring (Event tidak bocor ke Promo)", () => {
    const ev = makeItem({
      id: "ev-1",
      outletKey: "dragon-beach-club",
      itemKind: "event",
      campaignCategory: "acara_live_music",
      title: "NYE DJ Night",
      startDate: "2026-12-30",
      endDate: "2026-12-31",
    });
    const evTask = makeItem({
      id: "ev-task-1",
      parentId: "ev-1",
      outletKey: "dragon-beach-club",
      itemKind: "task",
      campaignCategory: "harga_spesial",
      title: "Booking Sound System",
      startDate: "2026-12-28",
      endDate: "2026-12-29",
    });
    const pr = makeItem({
      id: "pr-1",
      outletKey: "sunset-grill",
      itemKind: "promo",
      campaignCategory: "potongan_harga",
      title: "Diskon 25% BBQ",
      startDate: "2026-12-20",
      endDate: "2026-12-27",
    });
    const prTask = makeItem({
      id: "pr-task-1",
      parentId: "pr-1",
      outletKey: "sunset-grill",
      itemKind: "task",
      campaignCategory: "",
      title: "Desain Banner BBQ",
      startDate: "2026-12-18",
      endDate: "2026-12-19",
    });

    const eventOnly = buildGroupedGanttRows([ev, evTask, pr, prTask], new Set(), {
      ...NO_FILTER,
      campaignKind: "event",
    });
    expect(eventOnly.some((r) => r.id === "ev-1")).toBe(true);
    expect(eventOnly.some((r) => r.id === "ev-task-1")).toBe(true);
    expect(eventOnly.some((r) => r.id === "pr-1")).toBe(false);

    const promoOnly = buildGroupedGanttRows([ev, evTask, pr, prTask], new Set(), {
      ...NO_FILTER,
      campaignKind: "promo",
    });
    expect(promoOnly.some((r) => r.id === "pr-1")).toBe(true);
    expect(promoOnly.some((r) => r.id === "pr-task-1")).toBe(true);
    expect(promoOnly.some((r) => r.id === "ev-1")).toBe(false);
    expect(promoOnly.some((r) => r.id === "ev-task-1")).toBe(false);

    const discountOnly = buildGroupedGanttRows([ev, evTask, pr, prTask], new Set(), {
      ...NO_FILTER,
      campaignCategory: "potongan_harga",
    });
    expect(discountOnly.some((r) => r.id === "pr-1")).toBe(true);
    expect(discountOnly.some((r) => r.id === "pr-task-1")).toBe(true);
    expect(discountOnly.some((r) => r.id === "ev-1")).toBe(false);
  });

  it("hideCompleted menyembunyikan kampanye 100% selesai, mempertahankan kampanye belum 100% (termasuk anti-pembulatan palsu 99.6%), dan menormalisasi all-outlets + outlet sub-tugas", () => {
    const doneLeaf = makeItem({
      id: "done-leaf",
      outletKey: "sunset-grill",
      title: "Promo Selesai 100%",
      startDate: "2026-08-01",
      endDate: "2026-08-31",
      status: "completed",
      progressPct: 100,
    });
    const doneParent = makeItem({
      id: "done-parent",
      outletKey: "dspa",
      itemKind: "program",
      title: "Program Spa Selesai",
      startDate: "2026-09-01",
      endDate: "2026-09-10",
      status: "active",
      progressPct: 0, // rollup dari 2 anak 100%
    });
    const doneChild1 = makeItem({
      id: "done-child-1",
      parentId: "done-parent",
      outletKey: "dspa",
      itemKind: "task",
      title: "Anak 1 Selesai",
      startDate: "2026-09-01",
      endDate: "2026-09-05",
      status: "completed",
      progressPct: 100,
    });
    const doneChild2 = makeItem({
      id: "done-child-2",
      parentId: "done-parent",
      outletKey: "dspa",
      itemKind: "task",
      title: "Anak 2 Selesai",
      startDate: "2026-09-06",
      endDate: "2026-09-10",
      status: "completed",
      progressPct: 100,
    });

    // Edge case pembulatan 99.6%: 99 hari @ 100% + 1 hari @ 60% tidak boleh dibulatkan menjadi 100% atau dianggap selesai!
    const almostDoneParent = makeItem({
      id: "almost-parent",
      outletKey: "all-outlets", // legacy outletKey wajib dilebur ke "resort"
      itemKind: "program",
      title: "Program 99.6% Belum Selesai",
      startDate: "2026-10-01",
      endDate: "2027-01-08",
      status: "active",
      progressPct: 0,
    });
    const longDoneChild = makeItem({
      id: "long-done-child",
      parentId: "almost-parent",
      outletKey: "resort",
      itemKind: "task",
      title: "Fase Persiapan 99 Hari",
      startDate: "2026-10-01",
      endDate: "2027-01-07",
      status: "completed",
      progressPct: 100,
    });
    const shortPendingChild = makeItem({
      id: "short-pending-child",
      parentId: "almost-parent",
      outletKey: "sunset-grill", // sub-tugas lintas outlet wajib mempertahankan warna/outletKey aslinya
      itemKind: "task",
      title: "Evaluasi Hari Terakhir",
      startDate: "2027-01-08",
      endDate: "2027-01-08",
      status: "in_progress",
      progressPct: 60,
    });

    const items = [doneLeaf, doneParent, doneChild1, doneChild2, almostDoneParent, longDoneChild, shortPendingChild];

    const summary = summarizeScheduleCompletion(items);
    expect(summary.totalRootCount).toBe(3);
    expect(summary.completedRootCount).toBe(2);
    expect(summary.incompleteRootCount).toBe(1);
    expect(summary.incompleteItemCount).toBe(3);
    expect(summary.incompleteOutletCounts.get("resort")).toBe(2); // almostParent (all-outlets -> resort) + longDoneChild
    expect(summary.incompleteOutletCounts.get("sunset-grill")).toBe(1); // shortPendingChild
    expect(summary.allOutletCounts.get("all-outlets")).toBeUndefined();

    // Default (hideCompleted: true): hanya almost-parent + anak-anaknya yang muncul, di bawah Kamar & Resort (bukan Kampanye Resort)
    const activeOnly = buildGroupedGanttRows(items, new Set(), { ...NO_FILTER, hideCompleted: true });
    expect(activeOnly.some((r) => r.id === "done-leaf")).toBe(false);
    expect(activeOnly.some((r) => r.id === "done-parent")).toBe(false);
    expect(activeOnly.some((r) => r.id === "done-child-1")).toBe(false);
    expect(activeOnly.some((r) => r.id === "grp:outlet:all-outlets")).toBe(false);
    expect(activeOnly.some((r) => r.id === "grp:outlet:resort")).toBe(true);

    const almostRow = activeOnly.find((r) => r.rowType === "item" && r.item.id === "almost-parent");
    expect(almostRow?.effectiveProgress).toBe(99);
    expect(almostRow?.outletKey).toBe("resort");

    // Sub-tugas Sunset Grill di bawah program Resort wajib mempertahankan outletKey "sunset-grill"
    const pendingChildRow = activeOnly.find((r) => r.rowType === "item" && r.item.id === "short-pending-child");
    expect(pendingChildRow?.outletKey).toBe("sunset-grill");

    // Mode riwayat terbuka (hideCompleted: false): seluruh kampanye tampil
    const withHistory = buildGroupedGanttRows(items, new Set(), { ...NO_FILTER, hideCompleted: false });
    expect(withHistory.some((r) => r.id === "done-leaf")).toBe(true);
    expect(withHistory.some((r) => r.id === "done-parent")).toBe(true);
    expect(withHistory.some((r) => r.id === "almost-parent")).toBe(true);
  });

  it("menyelaraskan effectiveProgress leaf berstatus completed ke 100% dan menangani induk dengan seluruh anak cancelled di bawah hideCompleted", () => {
    // Leaf berstatus completed namun progressPct belum tersinkron (< 100) tetap konsisten 100% dengan rollup grup
    const patchedCompletedLeaf = makeItem({
      id: "patched-completed",
      outletKey: "dbar",
      title: "Promo Selesai Tanpa Sync Progress",
      startDate: "2026-07-01",
      endDate: "2026-07-10",
      status: "completed",
      progressPct: 50,
    });
    // Induk aktif dengan seluruh anak cancelled tetap mengacu ke status/progress induk sendiri
    const cancelledKidsParent = makeItem({
      id: "parent-all-cancelled",
      outletKey: "banquet",
      itemKind: "program",
      title: "Program Banquet Revisi",
      startDate: "2026-11-01",
      endDate: "2026-11-20",
      status: "active",
      progressPct: 30,
    });
    const cancelledKid = makeItem({
      id: "kid-cancelled",
      parentId: "parent-all-cancelled",
      outletKey: "banquet",
      itemKind: "task",
      title: "Sub-tugas Batal",
      startDate: "2026-11-05",
      endDate: "2026-11-10",
      status: "cancelled",
      progressPct: 0,
    });

    const items = [patchedCompletedLeaf, cancelledKidsParent, cancelledKid];

    const summary = summarizeScheduleCompletion(items);
    expect(summary.completedRootCount).toBe(1);
    expect(summary.incompleteRootCount).toBe(1);

    const activeRows = buildGroupedGanttRows(items, new Set(), { ...NO_FILTER, hideCompleted: true });
    expect(activeRows.some((r) => r.id === "patched-completed")).toBe(false);
    expect(activeRows.some((r) => r.id === "parent-all-cancelled")).toBe(true);

    const allRows = buildGroupedGanttRows(items, new Set(), { ...NO_FILTER, hideCompleted: false });
    const leafRow = allRows.find((r) => r.rowType === "item" && r.item.id === "patched-completed");
    const dbarOutletRow = allRows.find((r) => r.id === "grp:outlet:dbar");
    expect(leafRow?.effectiveProgress).toBe(100);
    expect(dbarOutletRow?.effectiveProgress).toBe(100);
  });
});
