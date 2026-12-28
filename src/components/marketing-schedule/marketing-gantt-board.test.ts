import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  MarketingScheduleItem,
  MarketingSchedulePayload,
  ScheduleVhpTarget,
  VhpCampaignCatalog,
} from "@/lib/marketing-schedule/types";
import { buildVhpCampaignCatalog } from "@/lib/marketing-schedule/vhp-catalog-core";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
}));

import { MarketingGanttBoard } from "./marketing-gantt-board";
import { ScheduleItemModal } from "./schedule-item-modal";

function makeItem(overrides: Partial<MarketingScheduleItem> = {}): MarketingScheduleItem {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    propertyId: "prop-1",
    parentId: null,
    dependsOnId: null,
    outletKey: "resort",
    itemKind: "program",
    campaignCategory: "paket_bundling",
    title: "Paket Bundling Libur Nataru 2026",
    description: "Paket menginap keluarga lintas outlet akhir tahun",
    startDate: "2026-12-20",
    endDate: "2026-12-31",
    status: "active",
    progressPct: 40,
    picName: "fadil",
    channel: "Instagram, Website Resmi",
    sourceType: "manual",
    sourcePlatform: null,
    sourceRef: null,
    sourceUrl: null,
    userEdited: false,
    sortOrder: 0,
    version: 1,
    createdBy: "fadil",
    updatedBy: "fadil",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeVhpCatalog(): VhpCampaignCatalog {
  return buildVhpCampaignCatalog({
    syncedAt: "2026-12-27T01:17:00.000Z",
    businessDate: "2026-12-27",
    roomCategories: [
      { zikatnr: 6, code: "SRD", description: "Sanghyang Resort Deluxe", maxRooms: 24 },
      { zikatnr: 2, code: "BS", description: "Baduy Suite", maxRooms: 8 },
    ],
    liveRoomCounts: {
      availableByType: { sanghyang_deluxe: 20, baduy_suite: 8 },
      saleableByType: { sanghyang_deluxe: 22, baduy_suite: 8 },
      oooByType: { sanghyang_deluxe: 2, baduy_suite: 0 },
    },
    arrangements: [
      { code: "RO", description: "Room Only", category: "Paket Kamar VHP" },
      { code: "BB", description: "Bed & Breakfast", category: "Paket Kamar VHP" },
    ],
    rateCodes: [
      { code: "BAR", description: "Best Available Rate", segmentHint: "Direct" },
    ],
    posArticles: [
      {
        deptNo: 4,
        deptName: "Sunset Grill",
        artNo: 135,
        itemName: "Grilled Snapper Platter",
        subgroupNo: 12,
        subgroupName: "Seafood Signature",
        unitPrice: 185000,
        artType: 0,
        recipeNo: 41,
        isOpenItem: false,
        isActive: true,
      },
      {
        deptNo: 4,
        deptName: "Sunset Grill",
        artNo: 136,
        itemName: "Sunset Tropical Mocktail",
        subgroupNo: 21,
        subgroupName: "Beverage",
        unitPrice: 65000,
        artType: 0,
        recipeNo: 0,
        isOpenItem: false,
        isActive: true,
      },
      {
        deptNo: 1,
        deptName: "d'Bistro",
        artNo: 201,
        itemName: "Nasi Goreng Sanghyang",
        subgroupNo: 10,
        subgroupName: "Indonesian Main",
        unitPrice: 70000,
        artType: 0,
        recipeNo: 12,
        isOpenItem: false,
        isActive: true,
      },
    ],
    recentSoldQtyByKey: new Map([
      ["4:135", 14],
      ["1:201", 9],
    ]),
  });
}

function makePayload(canEdit: boolean, todayIso = "2026-12-27"): MarketingSchedulePayload {
  const parent = makeItem();
  const child = makeItem({
    id: "22222222-2222-4222-8222-222222222222",
    parentId: parent.id,
    outletKey: "sunset-grill",
    itemKind: "task",
    campaignCategory: "",
    title: "Desain Menu Malam Tahun Baru Sunset Grill",
    startDate: "2026-12-22",
    endDate: "2026-12-28",
    status: "in_progress",
    progressPct: 60,
  });
  const hargaSpesialPromo = makeItem({
    id: "33333333-3333-4333-8333-333333333333",
    outletKey: "sunset-grill",
    itemKind: "promo",
    campaignCategory: "harga_spesial",
    title: "Promo Grill Mulai Rp 199.000",
    startDate: "2026-12-24",
    endDate: "2026-12-30",
    status: "active",
    progressPct: 75,
  });
  const wellnessEvent = makeItem({
    id: "virtual:ig:SPA22:dspa:2026-12-22",
    outletKey: "dspa",
    itemKind: "event",
    campaignCategory: "wellness_relaksasi",
    title: "Sesi Relaksasi Hari Ibu D'Spa & Hot Spring",
    startDate: "2026-12-22",
    endDate: "2026-12-24",
    status: "completed",
    progressPct: 100,
    sourceType: "social_sync",
    sourcePlatform: "instagram",
    sourceRef: "ig:SPA22:dspa:2026-12-22",
    sourceUrl: "https://www.instagram.com/sanghyangresort/p/SPA22/",
    isVirtualSocial: true,
  });
  const educationEvent = makeItem({
    id: "44444444-4444-4444-8444-444444444444",
    outletKey: "dbistro",
    itemKind: "event",
    campaignCategory: "product_education",
    title: "Workshop Racikan Kopi D'Bistro",
    startDate: "2026-12-26",
    endDate: "2026-12-27",
    status: "planned",
    progressPct: 20,
  });
  return {
    items: [parent, child, hargaSpesialPromo, wellnessEvent, educationEvent],
    socialMeta: {
      trackedCount: 1,
      persistedSocialCount: 0,
      liveVirtualCount: 1,
      metaConnectedAccounts: ["sanghyangresort"],
      metaNote: null,
      checkedAt: "2026-12-27T05:00:00.000Z",
    },
    canEdit,
    defaultOutletKey: "sunset-grill",
    currentUsername: canEdit ? "rahadika" : "gm",
    currentDisplayName: canEdit ? "rahadika" : "GM",
    todayIso,
  };
}

describe("MarketingGanttBoard SSR render, grouping multi-level, kolom 4-tingkat 10 tahun & RBAC UI", () => {
  it("merender grouping baris 3-tingkat, tombol tunggal Tarik Data Sekarang, menyembunyikan item 100% selesai secara bawaan, serta menghapus summary, HolidayStrip, Kampanye Resort, dan Momen Marketing", () => {
    const html = renderToStaticMarkup(createElement(MarketingGanttBoard, { initialData: makePayload(true) }));

    expect(html).toContain("Jadwal Marketing");
    expect(html).toContain("2026 s.d. 2036");
    expect(html).toContain("Tambah Promo / Event");
    expect(html).toContain("Tarik Data Sekarang");
    expect(html).toContain("Promo/Event yang telah berlalu");
    expect(html).not.toContain("Sinkron Promo Sosmed");
    expect(html).not.toContain(">Muat Ulang<");
    expect(html).not.toContain("Mode Hanya Lihat");

    // Kartu summary & blok Kalender Libur & Momen Marketing Indonesia dihapus (hanya Gantt chart + strip VHP baca-saja)
    expect(html).not.toContain("Total Jadwal Terdaftar");
    expect(html).not.toContain("Berjalan &amp; Persiapan");
    expect(html).not.toContain("Terpantau dari Sosmed (2026+)");
    expect(html).not.toContain("Momen Libur &amp; Marketing (30 Hari)");
    expect(html).not.toContain("Kalender Libur &amp; Momen Marketing Indonesia");

    // Duplikasi outlet "Kampanye Resort" dihapus (hanya 8 outlet aktif + Semua Outlet)
    expect(html).not.toContain("Kampanye Resort");

    // Bagian Momen Marketing & tanggal kembar e-commerce dihapus total
    expect(html).not.toContain("Momen Marketing");
    expect(html).not.toContain("2.2 Sale");
    expect(html).not.toContain("11.11 Sale");
    expect(html).not.toContain("12.12 Sale");

    // Default menyembunyikan promo/event 100% selesai (wellnessEvent pada D'Spa) dan menyisakan yang belum 100% selesai
    expect(html).not.toContain("Sesi Relaksasi Hari Ibu");
    expect(html).not.toContain("D&#x27;Spa &amp; Hot Spring");

    // Level 0 Outlet, Level 1 Jenis (Promo & Event), Level 2 Kategori Kampanye, Level 3 Item & Level 4 Sub-tugas (aktif < 100%)
    expect(html).toContain("Kamar &amp; Resort");
    expect(html).toContain("Sunset Grill");
    expect(html).toContain("D&#x27;Bistro");
    expect(html).toContain("Promo");
    expect(html).toContain("Event");
    expect(html).toContain("Paket Bundling");
    expect(html).toContain("Harga Spesial");
    expect(html).toContain("Product Education");
    expect(html).toContain("Paket Bundling Libur Nataru 2026");
    expect(html).toContain("Desain Menu Malam Tahun Baru Sunset Grill");
    expect(html).toContain("1.1.1.1.1");

    // Kontrol buka/lipat 1-klik + filter Jenis & Kategori
    expect(html).toContain("Buka Semua");
    expect(html).toContain("Ke Kategori");
    expect(html).toContain("Ke Jenis");
    expect(html).toContain("Ke Outlet");
    expect(html).toContain("Semua Jenis");
    expect(html).toContain("Semua Kategori");

    // Isolasi CSS stacking context (panel kanan z-0 isolate shrink-0 overflow-x-clip, panel kiri z-20 sticky khusus >= md)
    expect(html).toContain("z-0 isolate shrink-0 overflow-x-clip");
    expect(html).toContain("z-20 shrink-0 border-r border-cream-300 bg-white");
    expect(html).toContain("md:sticky md:left-0");
    expect(html).toContain("sticky left-2.5 md:left-[calc(var(--gantt-left-pane)+10px)]");
    expect(html).toContain('placeholder="Cari judul, kategori, VHP..."');

    // Lebar WBS diperbesar (640px) & tinggi header 5 baris tersinkron (156px)
    expect(html).toContain("width:640px");
    expect(html).toContain("height:156px");

    // Kebersihan domain: bebas nama mesin AI dan bebas em dash di UI
    expect(html).not.toMatch(/\b(gemini|openai|chatgpt|claude)\b/i);
    expect(html).not.toContain("—");
  });

  it("merender header kolom 4-tingkat 10 tahun (2026..2036, Q1-Q4, Minggu, Hari) dengan Libur Nasional, Cuti Bersama, dan Musim Wisata tanpa Momen Marketing", () => {
    const html = renderToStaticMarkup(createElement(MarketingGanttBoard, { initialData: makePayload(true, "2026-12-27") }));

    // Preset kontrol kolom 10 tahun
    expect(html).toContain("Fokus Hari Ini");
    expect(html).toContain("Semua Tahun");
    expect(html).toContain("Buka Quarter");
    expect(html).toContain("Buka Minggu (2026)");

    // Seluruh 11 tahun horizon 2026..2036 hadir di header & chip lompat cepat
    for (let yr = 2026; yr <= 2036; yr++) {
      expect(html).toContain(`>${yr}<`);
    }

    // Header Quarter & placeholder kuartal/pekan
    expect(html).toContain("Q1 (Jan-Mar)");
    expect(html).toContain("Q4 (Okt-Des)");
    expect(html).toContain("4 Kuartal");
    expect(html).toContain("52 Pekan");

    // Tombol expand/collapse tahun dan kuartal
    expect(html).toContain("Lipat tahun 2026");
    expect(html).toContain("Buka kuartal tahun 2028");
    expect(html).toContain("Lipat Q4 (Okt-Des)");

    // Pita kalender hanya menampilkan Libur Nasional & Cuti serta Musim Wisata (tanpa Momen Marketing/e-commerce)
    expect(html).toContain("Libur Nasional &amp; Cuti");
    expect(html).toContain("Musim Wisata &amp; Ramadhan");
    expect(html).not.toContain("Momen Marketing");
    expect(html).toContain(">Cuti Natal<");
    expect(html).toContain(">Natal<");
    expect(html).toContain(">Tahun Baru<");
    expect(html).toContain(">Musim Nataru<");
    expect(html).toContain("Long Weekend");
  });

  it("menyembunyikan tombol mutasi, menampilkan Mode Hanya Lihat, dan tetap menyediakan tombol Tarik Data Sekarang untuk akun GM baca-saja", () => {
    const html = renderToStaticMarkup(createElement(MarketingGanttBoard, { initialData: makePayload(false) }));

    expect(html).toContain("Mode Hanya Lihat");
    expect(html).toContain("Tarik Data Sekarang");
    expect(html).toContain("Promo/Event yang telah berlalu");
    expect(html).not.toContain("Tambah Promo / Event");
    expect(html).not.toContain("Sinkron Promo Sosmed");
    expect(html).not.toContain("Tambah sub-tugas di bawah");
    expect(html).not.toContain("Tambah jadwal di ");
  });

  it("menampilkan keadaan kosong informatif dengan CTA riwayat saat seluruh promo/event sudah 100% selesai", () => {
    const base = makePayload(true);
    const onlyCompleted: MarketingSchedulePayload = {
      ...base,
      items: [
        makeItem({
          id: "99999999-9999-4999-8999-999999999999",
          outletKey: "all-outlets",
          title: "Promo Historis Selesai",
          status: "completed",
          progressPct: 100,
        }),
      ],
    };
    const html = renderToStaticMarkup(createElement(MarketingGanttBoard, { initialData: onlyCompleted }));

    expect(html).toContain("Semua promo dan event saat ini sudah 100% selesai");
    expect(html).toContain("Lihat Promo/Event yang telah berlalu (1)");
    expect(html).not.toContain("Kampanye Resort");
    expect(html).not.toContain("Buka Semua");
    expect(html).not.toContain("Ke Outlet");
    expect(html).not.toContain("—");
  });

  it("merender pemilih Kategori Kampanye dinamis di ScheduleItemModal (mode create Promo & mode edit Event)", () => {
    const promoCreateHtml = renderToStaticMarkup(
      createElement(ScheduleItemModal, {
        modalState: {
          mode: "create",
          prefill: {
            outletKey: "sunset-grill",
            itemKind: "promo",
            campaignCategory: "potongan_harga",
          },
        },
        allItems: [],
        canEdit: true,
        defaultOutletKey: "sunset-grill",
        currentDisplayName: "fadil",
        todayIso: "2026-12-27",
        onClose: () => {},
        onSaved: () => {},
        onAdoptedForEdit: () => {},
        onStartAddChild: () => {},
        onReloadRequested: async () => true,
      }),
    );

    expect(promoCreateHtml).toContain("Kategori Kampanye");
    expect(promoCreateHtml).toContain("Kelompok Promo");
    expect(promoCreateHtml).toContain("Harga Spesial");
    expect(promoCreateHtml).toContain("Potongan Harga");
    expect(promoCreateHtml).toContain("Paket Bundling");
    expect(promoCreateHtml).not.toContain("Wellness &amp; Relaksasi");
    expect(promoCreateHtml).not.toContain("Kampanye Resort");

    const eventItem = makeItem({
      id: "55555555-5555-4555-8555-555555555555",
      outletKey: "dspa",
      itemKind: "event",
      campaignCategory: "wellness_relaksasi",
      title: "Sunrise Yoga & Hot Spring",
    });
    const eventEditHtml = renderToStaticMarkup(
      createElement(ScheduleItemModal, {
        modalState: { mode: "detail", item: eventItem },
        allItems: [eventItem],
        canEdit: true,
        defaultOutletKey: "dspa",
        currentDisplayName: "fadil",
        todayIso: "2026-12-27",
        onClose: () => {},
        onSaved: () => {},
        onAdoptedForEdit: () => {},
        onStartAddChild: () => {},
        onReloadRequested: async () => true,
      }),
    );

    expect(eventEditHtml).toContain("Kategori Kampanye");
    expect(eventEditHtml).toContain("Kelompok Event");
    expect(eventEditHtml).toContain("Wellness &amp; Relaksasi");
    expect(eventEditHtml).toContain("Product Education");
    expect(eventEditHtml).toContain("Acara &amp; Live Music");
    expect(eventEditHtml).not.toContain("Potongan Harga");
  });

  it("merender ScheduleItemModal baca-saja GM dengan lencana Kategori Kampanye, tanpa duplikasi badge kanal, dan menolak tautan non-publik", () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const gmItem = makeItem({
        campaignCategory: "paket_bundling",
        channel: "Instagram, TikTok, Instagram",
        sourceUrl: "http://localhost:3001/rahasia",
      });
      const html = renderToStaticMarkup(
        createElement(ScheduleItemModal, {
          modalState: { mode: "detail", item: gmItem },
          allItems: [gmItem],
          canEdit: false,
          defaultOutletKey: "resort",
          currentDisplayName: "GM",
          todayIso: "2026-12-27",
          onClose: () => {},
          onSaved: () => {},
          onAdoptedForEdit: () => {},
          onStartAddChild: () => {},
          onReloadRequested: async () => true,
        }),
      );

      expect(html).toContain("Detail Jadwal Marketing");
      expect(html).toContain("Mode Hanya Lihat");
      expect(html).toContain("Kategori Kampanye");
      expect(html).toContain("Paket Bundling");
      expect((html.match(/>Instagram</g) ?? []).length).toBe(1);
      expect((html.match(/>TikTok</g) ?? []).length).toBe(1);
      expect(html).not.toContain("http://localhost:3001/rahasia");
      expect(html).not.toContain("Buka Postingan / Sumber Asli");
      expect(html).not.toContain("—");
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("merender label Sembunyikan dari Jadwal pada ScheduleItemModal untuk item social_sync tersimpan", () => {
    const persistedSocial = makeItem({
      id: "33333333-3333-4333-8333-333333333333",
      outletKey: "dspa",
      itemKind: "promo",
      campaignCategory: "harga_spesial",
      title: "Promo Valentine Couple Spa",
      sourceType: "social_sync",
      sourcePlatform: "instagram",
      sourceRef: "ig:ABC123:dspa:2026-02-14",
      sourceUrl: "https://www.instagram.com/sanghyangresort/p/ABC123/",
      isVirtualSocial: false,
    });
    const html = renderToStaticMarkup(
      createElement(ScheduleItemModal, {
        modalState: { mode: "detail", item: persistedSocial },
        allItems: [persistedSocial],
        canEdit: true,
        defaultOutletKey: "dspa",
        currentDisplayName: "fadil",
        todayIso: "2026-12-27",
        onClose: () => {},
        onSaved: () => {},
        onAdoptedForEdit: () => {},
        onStartAddChild: () => {},
        onReloadRequested: async () => true,
      }),
    );

    expect(html).toContain("Sunting Jadwal Marketing");
    expect(html).toContain("Sembunyikan dari Jadwal");
    expect(html).not.toContain(">Hapus<");
    expect(html).toContain("https://www.instagram.com/sanghyangresort/p/ABC123/");
  });

  it("merender VhpTargetPicker di ScheduleItemModal (create & edit) sesuai outlet tanpa dropdown Induk maupun Ketergantungan", () => {
    const vhpCatalog = makeVhpCatalog();
    const virtualOnlyItems: MarketingScheduleItem[] = [
      makeItem({
        id: "virtual:ig:NATARU01:resort:2026-12-20",
        outletKey: "resort",
        itemKind: "promo",
        campaignCategory: "paket_bundling",
        title: "Promo Menginap Akhir Tahun IG",
        startDate: "2026-12-20",
        endDate: "2026-12-31",
        sourceType: "social_sync",
        sourcePlatform: "instagram",
        sourceRef: "ig:NATARU01:resort:2026-12-20",
        isVirtualSocial: true,
      }),
      makeItem({
        id: "virtual:ig:GRILL02:sunset-grill:2026-12-24",
        outletKey: "sunset-grill",
        itemKind: "event",
        campaignCategory: "acara_live_music",
        title: "Sunset Acoustic Live Music",
        startDate: "2026-12-24",
        endDate: "2026-12-26",
        sourceType: "social_sync",
        sourcePlatform: "instagram",
        sourceRef: "ig:GRILL02:sunset-grill:2026-12-24",
        isVirtualSocial: true,
      }),
    ];

    // 1. Mode Create outlet Kamar & Resort: tampilkan kamar SRD & BS + opsi [Sosmed] pada kedua dropdown
    const resortCreateHtml = renderToStaticMarkup(
      createElement(ScheduleItemModal, {
        modalState: {
          mode: "create",
          prefill: {
            outletKey: "resort",
            itemKind: "promo",
          },
        },
        allItems: virtualOnlyItems,
        canEdit: true,
        defaultOutletKey: "resort",
        currentDisplayName: "fadil",
        todayIso: "2026-12-27",
        vhpCatalog,
        vhpCatalogLoading: false,
        vhpCatalogError: null,
        onReloadVhpCatalog: () => {},
        onClose: () => {},
        onSaved: () => {},
        onAdoptedForEdit: () => {},
        onStartAddChild: () => {},
        onReloadRequested: async () => true,
      }),
    );

    expect(resortCreateHtml).toContain("Target Menu / Jenis Kamar VHP");
    expect(resortCreateHtml).toContain("VHP Cloud · Baca-Saja");
    expect(resortCreateHtml).toContain("Data VHP per 27/12/2026 · tidak mengubah data VHP");
    expect(resortCreateHtml).toContain("Terpilih 0/30");
    expect(resortCreateHtml).toContain("SRD");
    expect(resortCreateHtml).toContain("Sanghyang Resort Deluxe");
    expect(resortCreateHtml).toContain("20 kamar aktif");
    expect(resortCreateHtml).toContain("2 OOO");
    expect(resortCreateHtml).toContain("BS");
    expect(resortCreateHtml).toContain("Baduy Suite");
    expect(resortCreateHtml).toContain("8 kamar aktif");
    expect(resortCreateHtml).toContain("Jenis Kamar");
    expect(resortCreateHtml).toContain("Paket &amp; Rate");
    expect(resortCreateHtml).toContain("Layanan &amp; RS");
    expect(resortCreateHtml).toContain("Semua Outlet VHP");
    // Menu Sunset Grill tidak bocor saat ruang lingkup bawaan "Outlet Ini (Kamar & Resort)"
    expect(resortCreateHtml).not.toContain("Grilled Snapper Platter");

    // Dropdown Induk / Program Utama dan Ketergantungan (Setelah Item) telah dihapus sesuai arahan pemilik
    expect(resortCreateHtml).not.toContain("Induk / Program Utama");
    expect(resortCreateHtml).not.toContain("Ketergantungan (Setelah Item)");
    expect(resortCreateHtml).not.toContain('id="sched-parent"');
    expect(resortCreateHtml).not.toContain('id="sched-depends"');
    expect(resortCreateHtml).not.toContain("—");
    expect(resortCreateHtml).not.toMatch(/\b(gemini|openai|chatgpt|claude)\b/i);

    // 2. Mode Edit outlet Sunset Grill dengan target VHP terpilih: tampilkan menu Sunset Grill, harga, badge Aktif terjual
    const selectedSnapper: ScheduleVhpTarget = {
      refKey: "pos:4:135",
      targetKind: "pos_menu",
      outletKey: "sunset-grill",
      code: "#135",
      name: "Grilled Snapper Platter",
      deptNo: 4,
      deptName: "Sunset Grill",
      subgroupName: "Seafood Signature",
      unitPrice: 185000,
    };
    const sgEditItem = makeItem({
      id: "66666666-6666-4666-8666-666666666666",
      outletKey: "sunset-grill",
      itemKind: "promo",
      campaignCategory: "harga_spesial",
      title: "Promo Seafood Sunset Grill",
      vhpTargets: [selectedSnapper],
    });
    const sgEditHtml = renderToStaticMarkup(
      createElement(ScheduleItemModal, {
        modalState: { mode: "detail", item: sgEditItem },
        allItems: [sgEditItem, ...virtualOnlyItems],
        canEdit: true,
        defaultOutletKey: "sunset-grill",
        currentDisplayName: "fadil",
        todayIso: "2026-12-27",
        vhpCatalog,
        vhpCatalogLoading: false,
        vhpCatalogError: null,
        onReloadVhpCatalog: () => {},
        onClose: () => {},
        onSaved: () => {},
        onAdoptedForEdit: () => {},
        onStartAddChild: () => {},
        onReloadRequested: async () => true,
      }),
    );

    expect(sgEditHtml).toContain("Terpilih 1/30");
    expect(sgEditHtml).toContain("#135");
    expect(sgEditHtml).toContain("Grilled Snapper Platter");
    expect(sgEditHtml).toContain("Sunset Tropical Mocktail");
    expect(sgEditHtml).toContain("Rp 185.000");
    expect(sgEditHtml).toContain("Aktif terjual");
    expect(sgEditHtml).not.toContain("Nasi Goreng Sanghyang");
    // Judul sudah terisi, jadi tombol "Isi judul dari pilihan VHP" tidak ditampilkan
    expect(sgEditHtml).not.toContain("Isi judul dari pilihan VHP");
    expect(sgEditHtml).not.toContain("Induk / Program Utama");
    expect(sgEditHtml).not.toContain("Ketergantungan (Setelah Item)");

    // 3. Mode Create outlet d'Bistro dengan judul kosong & pilihan VHP: tampilkan menu d'Bistro & tombol isi judul
    const bistroPrefillTarget: ScheduleVhpTarget = {
      refKey: "pos:1:201",
      targetKind: "pos_menu",
      outletKey: "dbistro",
      code: "#201",
      name: "Nasi Goreng Sanghyang",
      deptNo: 1,
      deptName: "d'Bistro",
      subgroupName: "Indonesian Main",
      unitPrice: 70000,
    };
    const bistroCreateHtml = renderToStaticMarkup(
      createElement(ScheduleItemModal, {
        modalState: {
          mode: "create",
          prefill: {
            outletKey: "dbistro",
            itemKind: "promo",
            vhpTargets: [bistroPrefillTarget],
          },
        },
        allItems: virtualOnlyItems,
        canEdit: true,
        defaultOutletKey: "dbistro",
        currentDisplayName: "fadil",
        todayIso: "2026-12-27",
        vhpCatalog,
        vhpCatalogLoading: false,
        vhpCatalogError: null,
        onReloadVhpCatalog: () => {},
        onClose: () => {},
        onSaved: () => {},
        onAdoptedForEdit: () => {},
        onStartAddChild: () => {},
        onReloadRequested: async () => true,
      }),
    );

    expect(bistroCreateHtml).toContain("Nasi Goreng Sanghyang");
    expect(bistroCreateHtml).toContain("#201");
    expect(bistroCreateHtml).toContain("Rp 70.000");
    expect(bistroCreateHtml).toContain("Isi judul dari pilihan VHP");

    // 4. Keadaan gagal muat katalog VHP (Zero Mock Data): tampilkan peringatan jujur & tombol muat ulang
    const errorStateHtml = renderToStaticMarkup(
      createElement(ScheduleItemModal, {
        modalState: { mode: "create", prefill: { outletKey: "resort" } },
        allItems: [],
        canEdit: true,
        defaultOutletKey: "resort",
        currentDisplayName: "fadil",
        todayIso: "2026-12-27",
        vhpCatalog: null,
        vhpCatalogLoading: false,
        vhpCatalogError: "Gagal menghubungi katalog VHP Cloud.",
        onReloadVhpCatalog: () => {},
        onClose: () => {},
        onSaved: () => {},
        onAdoptedForEdit: () => {},
        onStartAddChild: () => {},
        onReloadRequested: async () => true,
      }),
    );

    expect(errorStateHtml).toContain("Gagal menghubungi katalog VHP Cloud.");
    expect(errorStateHtml).toContain("Muat Ulang Katalog VHP");
    expect(errorStateHtml).not.toContain("Sanghyang Resort Deluxe");
  });

  it("merender target VHP tersimpan dan deteksi otomatis baca-saja pada ScheduleItemModal mode GM tanpa tombol mutasi", () => {
    const vhpCatalog = makeVhpCatalog();

    // A. Target VHP sudah tersimpan di item
    const itemWithTargets = makeItem({
      id: "77777777-7777-4777-8777-777777777777",
      outletKey: "sunset-grill",
      title: "Paket Makan Malam Seafood",
      vhpTargets: [
        {
          refKey: "pos:4:135",
          targetKind: "pos_menu",
          outletKey: "sunset-grill",
          code: "#135",
          name: "Grilled Snapper Platter",
          deptNo: 4,
          deptName: "Sunset Grill",
          subgroupName: "Seafood Signature",
          unitPrice: 185000,
        },
      ],
    });
    const gmSavedHtml = renderToStaticMarkup(
      createElement(ScheduleItemModal, {
        modalState: { mode: "detail", item: itemWithTargets },
        allItems: [itemWithTargets],
        canEdit: false,
        defaultOutletKey: "resort",
        currentDisplayName: "GM",
        todayIso: "2026-12-27",
        vhpCatalog,
        vhpCatalogLoading: false,
        vhpCatalogError: null,
        onClose: () => {},
        onSaved: () => {},
        onAdoptedForEdit: () => {},
        onStartAddChild: () => {},
        onReloadRequested: async () => true,
      }),
    );

    expect(gmSavedHtml).toContain("Target Menu / Jenis Kamar VHP");
    expect(gmSavedHtml).toContain("VHP Cloud · Baca-Saja");
    expect(gmSavedHtml).toContain("#135");
    expect(gmSavedHtml).toContain("Grilled Snapper Platter");
    expect(gmSavedHtml).toContain("Seafood Signature");
    expect(gmSavedHtml).toContain("Rp 185.000");
    expect(gmSavedHtml).toContain("Mode Hanya Lihat");
    expect(gmSavedHtml).not.toContain("Simpan Perubahan");
    expect(gmSavedHtml).not.toContain("Simpan ke Jadwal untuk Diedit");
    expect(gmSavedHtml).not.toContain("—");

    // B. Target VHP kosong -> tampilkan Deteksi Menu / Kamar VHP Terkait (Baca-Saja) otomatis
    const itemAutoDetect = makeItem({
      id: "88888888-8888-4888-8888-888888888888",
      outletKey: "resort",
      title: "Promo Menginap Sanghyang Resort Deluxe Akhir Tahun",
      description: "Nikmati tipe kamar Sanghyang Resort Deluxe dengan pemandangan laut",
      vhpTargets: [],
    });
    const gmDetectHtml = renderToStaticMarkup(
      createElement(ScheduleItemModal, {
        modalState: { mode: "detail", item: itemAutoDetect },
        allItems: [itemAutoDetect],
        canEdit: false,
        defaultOutletKey: "resort",
        currentDisplayName: "GM",
        todayIso: "2026-12-27",
        vhpCatalog,
        vhpCatalogLoading: false,
        vhpCatalogError: null,
        onClose: () => {},
        onSaved: () => {},
        onAdoptedForEdit: () => {},
        onStartAddChild: () => {},
        onReloadRequested: async () => true,
      }),
    );

    expect(gmDetectHtml).toContain("Deteksi Menu / Kamar VHP Terkait (Baca-Saja)");
    expect(gmDetectHtml).toContain("Pencocokan Otomatis");
    expect(gmDetectHtml).toContain("SRD");
    expect(gmDetectHtml).toContain("Sanghyang Resort Deluxe");
    expect(gmDetectHtml).not.toContain("Simpan Perubahan");
    expect(gmDetectHtml).not.toContain("Simpan Jadwal");
    expect(gmDetectHtml).not.toContain("—");
    expect(gmDetectHtml).not.toMatch(/\b(gemini|openai|chatgpt|claude)\b/i);
  });

  it("merender badge target VHP pada baris WBS dan status VHP Cloud (Baca-Saja) di MarketingGanttBoard tanpa nama mesin AI atau em dash", () => {
    const vhpCatalog = makeVhpCatalog();
    const basePayload = makePayload(true);
    const enrichedItems = basePayload.items.map((it, idx) =>
      idx === 0
        ? {
            ...it,
            vhpTargets: [
              {
                refKey: "room_cat:6:SRD",
                targetKind: "room_category" as const,
                outletKey: "resort" as const,
                code: "SRD",
                name: "Sanghyang Resort Deluxe",
                deptNo: 0,
                deptName: "Front Office",
                subgroupName: "Jenis Kamar VHP",
                unitPrice: null,
              },
              {
                refKey: "pos:4:135",
                targetKind: "pos_menu" as const,
                outletKey: "sunset-grill" as const,
                code: "#135",
                name: "Grilled Snapper Platter",
                deptNo: 4,
                deptName: "Sunset Grill",
                subgroupName: "Seafood Signature",
                unitPrice: 185000,
              },
            ],
          }
        : it,
    );

    const html = renderToStaticMarkup(
      createElement(MarketingGanttBoard, {
        initialData: { ...basePayload, items: enrichedItems },
        initialVhpCatalog: vhpCatalog,
      }),
    );

    expect(html).toContain("VHP Cloud (Baca-Saja): 2 tipe kamar · 3 menu aktif");
    expect(html).toContain('placeholder="Cari judul, kategori, VHP..."');
    expect(html).toContain('aria-label="Cari judul, kategori, menu atau kamar VHP, PIC, atau kanal"');
    expect(html).toContain("VHP: SRD +1");
    expect(html).toContain("Sanghyang Resort Deluxe");
    expect(html).toContain("Grilled Snapper Platter");
    expect(html).not.toMatch(/\b(gemini|openai|chatgpt|claude)\b/i);
    expect(html).not.toContain("—");
  });
});
