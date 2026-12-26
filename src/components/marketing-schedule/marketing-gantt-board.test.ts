import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { getIndonesiaCalendarEvents } from "@/lib/marketing-schedule/indonesia-calendar";
import type { MarketingScheduleItem, MarketingSchedulePayload } from "@/lib/marketing-schedule/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
}));

import { HolidayStrip } from "./holiday-strip";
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
  it("merender grouping baris 3-tingkat (Outlet -> Promo/Event -> Kategori -> Item & Sub-tugas), kontrol lipat 1-klik, dan isolasi stacking context", () => {
    const html = renderToStaticMarkup(createElement(MarketingGanttBoard, { initialData: makePayload(true) }));

    expect(html).toContain("Jadwal Marketing");
    expect(html).toContain("2026 s.d. 2036");
    expect(html).toContain("Tambah Promo / Event");
    expect(html).toContain("Sinkron Promo Sosmed");
    expect(html).not.toContain("Mode Hanya Lihat");

    // Level 0 Outlet, Level 1 Jenis (Promo & Event), Level 2 Kategori Kampanye, Level 3 Item & Level 4 Sub-tugas
    expect(html).toContain("Kamar &amp; Resort");
    expect(html).toContain("Sunset Grill");
    expect(html).toContain("D&#x27;Bistro");
    expect(html).toContain("D&#x27;Spa &amp; Hot Spring");
    expect(html).toContain("Promo");
    expect(html).toContain("Event");
    expect(html).toContain("Paket Bundling");
    expect(html).toContain("Harga Spesial");
    expect(html).toContain("Wellness &amp; Relaksasi");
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

    // Lebar WBS diperbesar (640px) & tinggi header 5 baris tersinkron (156px)
    expect(html).toContain("width:640px");
    expect(html).toContain("height:156px");

    // Kebersihan domain: bebas nama mesin AI dan bebas em dash di UI
    expect(html).not.toMatch(/\b(gemini|openai|chatgpt|claude)\b/i);
    expect(html).not.toContain("—");
  });

  it("merender header kolom 4-tingkat 10 tahun (2026..2036, Q1-Q4, Minggu, Hari) dan pita kalender 2 lajur menampilkan Hari Ibu tanpa tertelan klaster", () => {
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

    // Pita kalender 2 lajur saat Desember 2026 terbuka harian: Hari Ibu, Cuti Natal, Natal, Pasca Natal, Malam Tahun Baru, Tahun Baru semua tampil utuh!
    expect(html).toContain(">Hari Ibu<");
    expect(html).toContain(">Cuti Natal<");
    expect(html).toContain(">Natal<");
    expect(html).toContain(">Pasca Natal<");
    expect(html).toContain(">Malam Tahun Baru<");
    expect(html).toContain(">Tahun Baru<");
    expect(html).toContain("Long Weekend");
  });

  it("menyembunyikan tombol mutasi dan menampilkan Mode Hanya Lihat untuk akun GM baca-saja", () => {
    const html = renderToStaticMarkup(createElement(MarketingGanttBoard, { initialData: makePayload(false) }));

    expect(html).toContain("Mode Hanya Lihat");
    expect(html).not.toContain("Tambah Promo / Event");
    expect(html).not.toContain("Sinkron Promo Sosmed");
    expect(html).not.toContain("Tambah sub-tugas di bawah");
    expect(html).not.toContain("Tambah jadwal di ");
  });

  it("merender HolidayStrip 10 tahun (2026..2036) dengan filter tahun, Hari Ibu 2026, Valentine, Idul Fitri, dan lencana Long Weekend", () => {
    const html = renderToStaticMarkup(
      createElement(HolidayStrip, {
        events: getIndonesiaCalendarEvents("2026-01-01", "2036-12-31"),
        todayIso: "2026-12-27",
        rangeLabel: "2026 s.d. 2036",
        canEdit: true,
        onPlanPromoFromMoment: () => {},
        onJumpToDate: () => {},
      }),
    );

    expect(html).toContain("Kalender Libur &amp; Momen Marketing Indonesia");
    expect(html).toContain("Semua Tahun");
    expect(html).toContain("Tahun 2026");
    expect(html).toContain(">2026<");
    expect(html).toContain(">2036<");
    expect(html).toContain("Hari Ibu Nasional");
    expect(html).toContain("Hari Valentine");
    expect(html).toContain("Idul Fitri");
    expect(html).toContain("Long Weekend");
    expect(html).toContain("Rencanakan Promo");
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
});
