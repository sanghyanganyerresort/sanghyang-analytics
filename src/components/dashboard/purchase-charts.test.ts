import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hookRuntime = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = hookRuntime.cursor++;
      if (!(idx in hookRuntime.slots)) {
        hookRuntime.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = hookRuntime.slots[idx] as T;
        hookRuntime.slots[idx] = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      };
      return [hookRuntime.slots[idx] as T, setState] as const;
    },
    useMemo: <T,>(factory: () => T) => factory(),
  };
});

import type { FullWeeklyMeetingData } from "@/lib/actions/weekly-meeting";
import { buildPurchaseCharts, type PurchaseCharts, type PurchaseLineInput } from "@/lib/dashboard/purchase-trend";
import {
  PurchaseDivisionDetail,
  PurchaseTrend,
  purchaseChangeColor,
  purchaseChangeText,
} from "./purchase-charts";
import { SkeuoDashboard, type SkeuoDashboardProps } from "./skeuo-dashboard";

function resetHooks() {
  hookRuntime.slots = [];
  hookRuntime.cursor = 0;
}

function expandTree(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expandTree);
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<Record<string, unknown>>;
  if (typeof el.type === "function") {
    return expandTree((el.type as (p: Record<string, unknown>) => ReactNode)(el.props));
  }
  const nextProps: Record<string, unknown> = { ...el.props };
  for (const [key, val] of Object.entries(el.props)) {
    if (key === "children" || isValidElement(val) || Array.isArray(val)) {
      nextProps[key] = expandTree(val as ReactNode);
    }
  }
  return { ...el, props: nextProps };
}

function renderExpanded<P>(Component: (props: P) => ReactNode, props: P): ReactNode {
  hookRuntime.cursor = 0;
  return expandTree(Component(props));
}

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: Array<ReactElement<Record<string, unknown>>> = [],
): Array<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) {
    for (const item of node) findElements(item, predicate, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) out.push(el);
  if (el.props.children !== undefined) findElements(el.props.children as ReactNode, predicate, out);
  return out;
}

function textContent(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (isValidElement(node)) return textContent((node as ReactElement<{ children?: ReactNode }>).props.children);
  return "";
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Membangun data PurchaseCharts multi-bulan (Jan s.d. 29 Nov 2026) yang mendekati skala nyata VHP. */
function makePurchaseCharts(lastDay = "2026-11-29"): PurchaseCharts {
  const lines: PurchaseLineInput[] = [];
  // 20 minggu penuh sebelum November + data mingguan Jan..Nov
  const monthBases: [string, number, number, number, number][] = [
    ["2026-01", 80_000_000, 50_000_000, 40_000_000, 16_706_851],
    ["2026-02", 50_000_000, 35_000_000, 25_000_000, 11_826_219],
    ["2026-03", 95_000_000, 65_000_000, 48_000_000, 20_262_200],
    ["2026-04", 120_000_000, 90_000_000, 70_000_000, 48_089_195],
    ["2026-05", 130_000_000, 110_000_000, 80_000_000, 54_280_050],
    ["2026-06", 135_000_000, 115_000_000, 75_000_000, 50_197_845],
    ["2026-07", 125_000_000, 110_000_000, 79_000_000, 50_657_263],
    ["2026-08", 120_000_000, 108_000_000, 82_000_000, 51_752_461],
    ["2026-09", 90_000_000, 72_000_000, 48_000_000, 30_993_639],
    ["2026-10", 115_000_000, 95_000_000, 68_000_000, 43_672_821],
  ];

  for (const [ym, food, bev, eng, ops] of monthBases) {
    // 4 tanggal berbeda per bulan agar menghasilkan > 16 pekan penuh
    const dates = [`${ym}-03`, `${ym}-10`, `${ym}-17`, `${ym}-24`];
    for (let i = 0; i < dates.length; i += 1) {
      const share = i === 3 ? 0.25 : 0.25;
      lines.push(
        { receive_date: dates[i], art_no: "001100001", supplier_name: "CV Pangan Segar", amount: Math.round(food * share) },
        { receive_date: dates[i], art_no: "002200004", supplier_name: "PT Minuman Nusantara", amount: Math.round(bev * share) },
        { receive_date: dates[i], art_no: "004456001", supplier_name: "TB Karya Teknik", amount: Math.round(eng * share) },
        { receive_date: dates[i], art_no: "003304002", supplier_name: "UD Perlengkapan Hotel", amount: Math.round(ops * share) },
      );
    }
  }

  // November 2026: total Rp 266.758.880 (Engineering 86.834.066, Food 84.275.924, Beverage 64.190.324, Operating Supplies 31.458.566)
  lines.push(
    { receive_date: "2026-11-05", art_no: "004456001", supplier_name: "TB Karya Teknik", amount: 50_000_000 },
    { receive_date: "2026-11-12", art_no: "004453002", supplier_name: "CV Sinar Elektrik", amount: 22_834_066 },
    { receive_date: "2026-11-25", art_no: "004454001", supplier_name: "TB Karya Teknik", amount: 14_000_000 },
    { receive_date: "2026-11-08", art_no: "001100001", supplier_name: "CV Pangan Segar", amount: 48_000_000 },
    { receive_date: "2026-11-26", art_no: "001104001", supplier_name: "Pasar Induk Anyer", amount: 36_275_924 },
    { receive_date: "2026-11-15", art_no: "002200004", supplier_name: "PT Minuman Nusantara", amount: 64_190_324 },
    { receive_date: lastDay, art_no: "003304002", supplier_name: "UD Perlengkapan Hotel", amount: 31_458_566 },
  );

  return buildPurchaseCharts({
    lines,
    year: "2026",
    periodStart: "2026-11-01",
    periodEnd: "2026-11-29",
  });
}

function makeMeetingData(overrides?: Partial<FullWeeklyMeetingData>): FullWeeklyMeetingData {
  return {
    meeting: {
      id: "m1",
      meeting_date: "2026-11-29",
      period_start: "2026-11-01",
      period_end: "2026-11-29",
      title: "Meeting 29 Nov 2026",
      notes: null,
      revenue_filename: "turnover-nov.xlsx",
      purchase_filename: "purchase-nov.xlsx",
      inventory_filename: "(Belum diunggah)",
      total_revenue: 1_001_561_520,
      total_purchase: 266_758_880,
      total_inventory: 0,
      purchase_to_revenue_pct: 26.6,
      inventory_to_revenue_ratio: 0,
      has_outlet_inventory: false,
      version: 1,
      created_at: "2026-11-29T18:00:00.000Z",
    },
    outlets: [
      {
        outlet_name: "Front Office",
        revenue_amount: 375_214_360,
        revenue_qty: 120,
        revenue_share_pct: 37.5,
        inventory_amount: null,
        prev_revenue_amount: null,
        revenue_available: true,
      },
      {
        outlet_name: "d'Bistro",
        revenue_amount: 326_347_160,
        revenue_qty: 420,
        revenue_share_pct: 32.6,
        inventory_amount: null,
        prev_revenue_amount: null,
        revenue_available: true,
      },
    ],
    suppliers: [
      { supplier_name: "TB Karya Teknik", purchase_amount: 64_000_000, line_count: 2 },
      { supplier_name: "PT Minuman Nusantara", purchase_amount: 64_190_324, line_count: 1 },
    ],
    purchaseItems: [],
    inventoryItems: [],
    purchaseGroups: [
      {
        main: "Engineering",
        total: 86_834_066,
        subs: [
          {
            name: "Plumbing",
            total: 50_000_000,
            items: [
              { ingredient_code: "004456001", description: "Pipa PVC 2 Inch", unit: "BTG", total_qty: 100, total_amount: 50_000_000 },
            ],
          },
          {
            name: "Light Bulb",
            total: 22_834_066,
            items: [
              { ingredient_code: "004453002", description: "Lampu LED 15W", unit: "PCS", total_qty: 200, total_amount: 22_834_066 },
            ],
          },
          {
            name: "AC / Refrigerator",
            total: 14_000_000,
            items: [
              { ingredient_code: "004454001", description: "Freon R32", unit: "TBG", total_qty: 10, total_amount: 14_000_000 },
            ],
          },
        ],
      },
      {
        main: "Food",
        total: 84_275_924,
        subs: [
          {
            name: "Poultry Product",
            total: 48_000_000,
            items: [
              { ingredient_code: "001100001", description: "Ayam Fillet Dada", unit: "KG", total_qty: 800, total_amount: 48_000_000 },
            ],
          },
          {
            name: "Fresh Vegetables",
            total: 36_275_924,
            items: [
              { ingredient_code: "001104001", description: "Sayur Segar Campur", unit: "KG", total_qty: 600, total_amount: 36_275_924 },
            ],
          },
        ],
      },
      {
        main: "Beverage",
        total: 64_190_324,
        subs: [
          {
            name: "Non Alcoholic Beverage",
            total: 64_190_324,
            items: [
              { ingredient_code: "002200004", description: "Air Mineral Botol", unit: "DUS", total_qty: 900, total_amount: 64_190_324 },
            ],
          },
        ],
      },
      {
        main: "Operating Supplies",
        total: 31_458_566,
        subs: [
          {
            name: "Guest Supplies",
            total: 31_458_566,
            items: [
              { ingredient_code: "003304002", description: "Amenities Kamar Set", unit: "SET", total_qty: 1200, total_amount: 31_458_566 },
            ],
          },
        ],
      },
    ],
    outletItems: [],
    previous: null,
    ...overrides,
  };
}

describe("Semantik warna dan teks perubahan belanja", () => {
  it("memetakan warna belanja secara jujur: turun hijau gelap, naik merah, tanpa pembanding tinta, belum lengkap abu-abu", () => {
    expect(purchaseChangeColor(null, true)).toBe("#3a4047");
    expect(purchaseChangeColor(-12.5, true)).toBe("#14532d");
    expect(purchaseChangeColor(8.4, true)).toBe("#c62f1d");
    expect(purchaseChangeColor(0, true)).toBe("#3a4047");
    expect(purchaseChangeColor(-12.5, false)).toBe("#a9afb6");
    expect(purchaseChangeColor(25, false)).toBe("#a9afb6");
  });

  it("memformat keterangan naik, turun, sama, dan kosong tanpa tanda pisah panjang", () => {
    expect(purchaseChangeText(null, "bulan")).toBe("");
    expect(purchaseChangeText(12.34, "bulan")).toBe(" · naik 12,3% dari bulan sebelumnya");
    expect(purchaseChangeText(-6.62, "minggu")).toBe(" · turun 6,6% dari minggu sebelumnya");
    expect(purchaseChangeText(0, "minggu")).toBe(" · sama dengan minggu sebelumnya");
  });
});

describe("PurchaseTrend: tren bulanan, mingguan, filter divisi, dan mode padat", () => {
  beforeEach(resetHooks);

  it("merender judul Tren purchase, pill Semua + divisi, batang bulanan Nov 26 belum lengkap, dan legenda warna belanja", () => {
    const charts = makePurchaseCharts("2026-11-29");
    const tree = renderExpanded(PurchaseTrend, { charts });
    const txt = textContent(tree);

    expect(txt).toContain("Tren purchase");
    expect(txt).toContain("Pembelian seperti di laporan pembelian VHP. Arahkan kursor ke batang untuk melihat angkanya.");
    expect(txt).toContain("Semua");
    expect(txt).toContain("Food");
    expect(txt).toContain("Beverage");
    expect(txt).toContain("Engineering");
    expect(txt).toContain("Operating Supplies");
    expect(txt).toContain("Per bulan");
    expect(txt).toContain("Per minggu (Senin–Minggu)");
    expect(txt).toContain("bulan pertama (tanpa pembanding)");
    expect(txt).toContain("minggu pertama (tanpa pembanding)");
    expect(txt).toContain("turun (hemat)");
    expect(txt).toContain("naik dari sebelumnya");
    expect(txt).toContain("belum lengkap");
    expect(txt).toContain("Nov 26 (s.d. 29 Nov, belum lengkap): Rp 266.758.880");
    expect(txt).not.toContain("—");
    expect(txt).not.toMatch(/\b(gemini|chatgpt|openai|claude|gpt-4|llm)\b/i);

    // Batang Nov 26 harus berwarna abu-abu belum lengkap (#a9afb6)
    const novBarBtn = findElements(
      tree,
      (el) => el.type === "button" && String(el.props["aria-label"] ?? "").startsWith("Nov 26"),
    )[0];
    expect(novBarBtn).toBeDefined();
    const novColorSpan = findElements(
      novBarBtn,
      (el) => el.type === "span" && typeof (el.props.style as { background?: string } | undefined)?.background === "string",
    )[0];
    expect((novColorSpan.props.style as { background: string }).background).toBe("#a9afb6");

    // Feb 26 turun dari Jan 26 -> hijau gelap (#14532d); Mar 26 naik dari Feb 26 -> merah (#c62f1d)
    const febBtn = findElements(tree, (el) => el.type === "button" && String(el.props["aria-label"] ?? "").startsWith("Feb 26:"))[0];
    const marBtn = findElements(tree, (el) => el.type === "button" && String(el.props["aria-label"] ?? "").startsWith("Mar 26:"))[0];
    const febColor = (findElements(febBtn, (el) => el.type === "span" && Boolean((el.props.style as { background?: string } | undefined)?.background))[0].props.style as { background: string }).background;
    const marColor = (findElements(marBtn, (el) => el.type === "span" && Boolean((el.props.style as { background?: string } | undefined)?.background))[0].props.style as { background: string }).background;
    expect(febColor).toBe("#14532d");
    expect(marColor).toBe("#c62f1d");
  });

  it("mengubah angka saat klik pill divisi dan mendukung toggle Semua minggu <-> 13 minggu terakhir serta hover batang", () => {
    const charts = makePurchaseCharts("2026-11-29");
    let tree = renderExpanded(PurchaseTrend, { charts });

    // Default mingguan: maksimal 13 batang, slot label terakhir rata kanan flex agar "23 Nov" tidak terpotong di 390px
    const weekFigure = findElements(tree, (el) => el.type === "figure" && el.props["aria-label"] === "Purchase per minggu")[0];
    expect(findElements(weekFigure, (el) => el.type === "button" && el.props.role === "listitem")).toHaveLength(13);
    const weekAxisRow = findElements(
      weekFigure,
      (el) => el.type === "div" && String(el.props.className ?? "").includes("overflow-hidden"),
    )[0];
    const weekAxisSlots = findElements(
      weekAxisRow,
      (el) => el.type === "span" && String(el.props.className ?? "").includes("flex-1"),
    );
    expect(weekAxisSlots).toHaveLength(13);
    expect(String(weekAxisSlots[0].props.className)).toContain("flex");
    expect(String(weekAxisSlots[0].props.className)).toContain("justify-start");
    expect(String(weekAxisSlots[6].props.className)).toContain("justify-center");
    expect(String(weekAxisSlots[12].props.className)).toContain("flex");
    expect(String(weekAxisSlots[12].props.className)).toContain("justify-end");

    // Toggle ke Semua minggu (> 16 batang -> mode padat tanpa angka di atas batang)
    const toggleBtn = findElements(tree, (el) => el.type === "button" && textContent(el) === "Semua minggu")[0];
    expect(toggleBtn).toBeDefined();
    (toggleBtn.props.onClick as () => void)();
    tree = renderExpanded(PurchaseTrend, { charts });
    expect(textContent(tree)).toContain("13 minggu terakhir");
    const denseWeekFig = findElements(tree, (el) => el.type === "figure" && el.props["aria-label"] === "Purchase per minggu")[0];
    const allWeekBtns = findElements(denseWeekFig, (el) => el.type === "button" && el.props.role === "listitem");
    expect(allWeekBtns.length).toBeGreaterThan(16);
    expect(textContent(denseWeekFig)).toContain("Arahkan kursor ke batang untuk melihat tanggal dan angkanya.");

    // Klik pill Engineering: headline Nov 26 berubah ke Rp 86.834.066
    const engPill = findElements(tree, (el) => el.type === "button" && textContent(el) === "Engineering")[0];
    expect(engPill).toBeDefined();
    (engPill.props.onClick as () => void)();
    tree = renderExpanded(PurchaseTrend, { charts });
    expect(textContent(tree)).toContain("Nov 26 (s.d. 29 Nov, belum lengkap): Rp 86.834.066");

    // Hover batang Jan 26 memperbarui headline bulanan
    const janBtn = findElements(tree, (el) => el.type === "button" && String(el.props["aria-label"] ?? "").startsWith("Jan 26:"))[0];
    (janBtn.props.onMouseEnter as () => void)();
    tree = renderExpanded(PurchaseTrend, { charts });
    const liveTexts = findElements(tree, (el) => el.props["aria-live"] === "polite").map(textContent);
    expect(liveTexts[0]).toContain("Jan 26: Rp 40.000.000");
  });

  it("menampilkan status kosong jujur dan hari belum lengkap pada pekan terbuka", () => {
    const emptyTree = renderExpanded(PurchaseTrend, {
      charts: { months: [], days: [], divisions: [], suppliersByDivision: {}, lastDay: null },
    });
    expect(textContent(emptyTree)).toContain("Belum ada data.");

    resetHooks();
    const openCharts = buildPurchaseCharts({
      lines: [
        { receive_date: "2026-11-09", art_no: "001100001", supplier_name: "CV Pangan", amount: 10_000_000 },
        { receive_date: "2026-11-17", art_no: "001100001", supplier_name: "CV Pangan", amount: 4_000_000 },
      ],
      year: "2026",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-17",
    });
    const openTree = renderExpanded(PurchaseTrend, { charts: openCharts });
    expect(textContent(openTree)).toContain("baru 2 dari 7 hari ada data (s.d. 17 Nov), belum bisa dibandingkan");
  });
});

describe("PurchaseDivisionDetail: Ringkasan per kelompok, Barang dibeli, dan Supplier per divisi", () => {
  beforeEach(resetHooks);

  it("merender divisi terbesar dulu (Engineering), 3 kartu statistik, batang horizontal Purchase per kelompok, lalu pindah sub-tab dan divisi", () => {
    const data = makeMeetingData();
    const charts = makePurchaseCharts("2026-11-29");
    let tree = renderExpanded(PurchaseDivisionDetail, { data, purchaseCharts: charts });
    const txt = textContent(tree);

    expect(txt).toContain("Detail per divisi");
    expect(txt).toContain("Pilih divisi belanja, lalu pilih bagian yang ingin dilihat.");
    expect(txt).toContain("Purchase Engineering");
    expect(txt).toContain("01/11/2026 – 29/11/2026");
    expect(txt).toContain("Rp 86.834.066");
    expect(txt).toContain("Nilai pembelian");
    expect(txt).toContain("32,6%");
    expect(txt).toContain("Bagian dari total belanja");
    expect(txt).toContain("8,7%");
    expect(txt).toContain("Rasio terhadap revenue");
    expect(txt).toContain("Purchase per kelompok");
    expect(txt).toContain("Plumbing");
    expect(txt).toContain("Rp 50.000.000");
    expect(txt).toContain("57,6%");
    expect(txt).toContain("Light Bulb");
    expect(txt).toContain("AC / Refrigerator");
    expect(txt).not.toContain("NaN");
    expect(txt).not.toContain("—");

    // Pindah ke sub-tab Barang dibeli: hanya barang Engineering yang muncul
    const barangTab = findElements(tree, (el) => el.type === "button" && el.props.role === "tab" && textContent(el) === "Barang dibeli")[0];
    (barangTab.props.onClick as () => void)();
    tree = renderExpanded(PurchaseDivisionDetail, { data, purchaseCharts: charts });
    const barangTxt = textContent(tree);
    expect(barangTxt).toContain("Pipa PVC 2 Inch");
    expect(barangTxt).toContain("Lampu LED 15W");
    expect(barangTxt).toContain("% dari divisi");
    expect(barangTxt).not.toContain("Ayam Fillet Dada");

    // Pindah ke sub-tab Supplier: supplier Engineering dari purchaseCharts.suppliersByDivision
    const supTab = findElements(tree, (el) => el.type === "button" && el.props.role === "tab" && textContent(el) === "Supplier")[0];
    (supTab.props.onClick as () => void)();
    tree = renderExpanded(PurchaseDivisionDetail, { data, purchaseCharts: charts });
    const supTxt = textContent(tree);
    expect(supTxt).toContain("TB Karya Teknik");
    expect(supTxt).toContain("CV Sinar Elektrik");
    expect(supTxt).toContain("Rp 64.000.000");
    expect(supTxt).toContain("73,7%");
    expect(supTxt).not.toContain("CV Pangan Segar");

    // Ganti divisi ke Food (sambil di sub-tab Supplier): supplier berubah ke supplier Food
    const foodPill = findElements(tree, (el) => el.type === "button" && textContent(el) === "Food")[0];
    (foodPill.props.onClick as () => void)();
    tree = renderExpanded(PurchaseDivisionDetail, { data, purchaseCharts: charts });
    const foodSupTxt = textContent(tree);
    expect(foodSupTxt).toContain("CV Pangan Segar");
    expect(foodSupTxt).toContain("Pasar Induk Anyer");
    expect(foodSupTxt).not.toContain("TB Karya Teknik");

    // Kembali ke Ringkasan pada Food
    const ringkasanTab = findElements(tree, (el) => el.type === "button" && el.props.role === "tab" && textContent(el) === "Ringkasan")[0];
    (ringkasanTab.props.onClick as () => void)();
    tree = renderExpanded(PurchaseDivisionDetail, { data, purchaseCharts: charts });
    const foodRingTxt = textContent(tree);
    expect(foodRingTxt).toContain("Purchase Food");
    expect(foodRingTxt).toContain("Rp 84.275.924");
    expect(foodRingTxt).toContain("Poultry Product");
    expect(foodRingTxt).toContain("Fresh Vegetables");
  });

  it("menangani data kosong dan revenue 0 secara jujur tanpa NaN", () => {
    const emptyData = makeMeetingData({ purchaseGroups: [], purchaseItems: [] });
    const emptyTree = renderExpanded(PurchaseDivisionDetail, { data: emptyData, purchaseCharts: null });
    expect(textContent(emptyTree)).toContain("Belum ada data pembelian pada periode ini.");

    resetHooks();
    const noRevData = makeMeetingData({
      meeting: { ...makeMeetingData().meeting, total_revenue: 0 },
    });
    const noRevTree = renderExpanded(PurchaseDivisionDetail, { data: noRevData, purchaseCharts: null });
    const txt = textContent(noRevTree);
    expect(txt).toContain("Nilai pembelian");
    expect(txt).not.toContain("Rasio terhadap revenue");
    expect(txt).not.toContain("NaN");
  });

  it("membungkus bar paginasi DataTable dengan flex-wrap pada Barang dibeli saat baris lebih dari 10 agar bebas overflow 390px", () => {
    const manyItems = Array.from({ length: 12 }, (_, idx) => ({
      ingredient_code: `004456${String(idx + 1).padStart(3, "0")}`,
      description: `Komponen Teknik ${idx + 1}`,
      unit: "PCS",
      total_qty: idx + 1,
      total_amount: (idx + 1) * 1_000_000,
    }));
    const data = makeMeetingData({
      purchaseGroups: [
        {
          main: "Engineering",
          total: manyItems.reduce((s, it) => s + it.total_amount, 0),
          subs: [{ name: "Plumbing", total: manyItems.reduce((s, it) => s + it.total_amount, 0), items: manyItems }],
        },
      ],
    });
    let tree = renderExpanded(PurchaseDivisionDetail, { data, purchaseCharts: null });
    const barangTab = findElements(tree, (el) => el.type === "button" && el.props.role === "tab" && textContent(el) === "Barang dibeli")[0];
    (barangTab.props.onClick as () => void)();
    tree = renderExpanded(PurchaseDivisionDetail, { data, purchaseCharts: null });

    const pager = findElements(
      tree,
      (el) =>
        el.type === "div" &&
        String(el.props.className ?? "").includes("justify-between") &&
        textContent(el).includes("Sebelumnya") &&
        textContent(el).includes("1–10 dari 12"),
    )[0];
    expect(pager).toBeDefined();
    expect(String(pager.props.className)).toContain("flex-wrap");
  });

  it("menyembunyikan kuantitas fisik palsu ('1 Pcs') untuk arsip lama tanpa qty fisik dan menampilkan kuantitas asli untuk data VHP live", () => {
    const legacyArchiveData = makeMeetingData({
      meeting: { ...makeMeetingData().meeting, purchase_filename: "vhp_cloud_readonly:receiving:2026-11-01_2026-11-30" },
      purchaseGroups: [
        {
          main: "Operating Supplies",
          total: 7_992_000,
          subs: [
            {
              name: "Linen",
              total: 7_992_000,
              items: [
                {
                  ingredient_code: "003316012",
                  description: "Bath Mat",
                  unit: "Pcs",
                  total_qty: 1,
                  total_amount: 7_992_000,
                  qty_is_doc_count: true,
                },
              ],
            },
          ],
        },
      ],
    });
    let tree = renderExpanded(PurchaseDivisionDetail, { data: legacyArchiveData, purchaseCharts: null });
    const barangTab = findElements(tree, (el) => el.type === "button" && el.props.role === "tab" && textContent(el) === "Barang dibeli")[0];
    (barangTab.props.onClick as () => void)();
    tree = renderExpanded(PurchaseDivisionDetail, { data: legacyArchiveData, purchaseCharts: null });
    const txt = textContent(tree);
    expect(txt).toContain("Bath Mat");
    expect(txt).toContain("Rp 7.992.000");
    expect(txt).not.toContain("1 Pcs");
    expect(txt).toContain("Arsip pembelian VHP Cloud lama tidak memuat kuantitas fisik");
    expect(txt).not.toContain("RCV To GL");

    // Data live/enriched memiliki kuantitas fisik asli (qty_is_doc_count tidak diset): tampilkan "12 Kg" tanpa catatan arsip lama.
    resetHooks();
    const liveData = makeMeetingData({
      meeting: { ...makeMeetingData().meeting, purchase_filename: "vhp_cloud_readonly:receiving-live:2026-12-01_2026-12-07" },
      purchaseGroups: [
        {
          main: "Food",
          total: 600_000,
          subs: [
            {
              name: "Meat",
              total: 600_000,
              items: [
                {
                  ingredient_code: "001100005",
                  description: "Ayam Fillet",
                  unit: "Kg",
                  total_qty: 12,
                  total_amount: 600_000,
                },
              ],
            },
          ],
        },
      ],
    });
    let liveTree = renderExpanded(PurchaseDivisionDetail, { data: liveData, purchaseCharts: null });
    const liveBarangTab = findElements(liveTree, (el) => el.type === "button" && el.props.role === "tab" && textContent(el) === "Barang dibeli")[0];
    (liveBarangTab.props.onClick as () => void)();
    liveTree = renderExpanded(PurchaseDivisionDetail, { data: liveData, purchaseCharts: null });
    const liveTxt = textContent(liveTree);
    expect(liveTxt).toContain("Ayam Fillet");
    expect(liveTxt).toContain("12 Kg");
    expect(liveTxt).not.toContain("Arsip pembelian VHP Cloud lama");
    expect(liveTxt).not.toContain("RCV To GL");
  });
});

describe("Integrasi SkeuoDashboard: hapus Gross Operating Margin dari Ringkasan dan urutan tab Purchase", () => {
  beforeEach(resetHooks);

  it("menghapus Gross Operating Margin dari Ringkasan dengan prediksi 30 hari utuh, dan merender Tren purchase -> Detail per divisi -> Budget belanja -> Purchase di tab Purchase", () => {
    const purchaseCharts = makePurchaseCharts("2026-11-29");
    const revenueDays = Array.from({ length: 29 }, (_, i) => ({
      date: addDays("2026-11-01", i),
      outlets: { "Front Office": 13_000_000, "d'Bistro": 11_000_000 },
    }));
    const props: SkeuoDashboardProps = {
      data: makeMeetingData(),
      hkLedger: null,
      hkLocations: [],
      hkUnpricedEntries: 0,
      hkSyncedAt: null,
      dmlPurchases: [],
      dmlTotalAmount: 0,
      dmlSheetsUsed: [],
      revenueMerged: [],
      monthToDate: {
        month: "2026-11",
        through: "2026-11-29",
        meetingCount: 1,
        source: "fo",
        missingOutlets: [],
        outlets: [{ outlet_name: "Front Office", revenue: 375_214_360 }],
        purchases: [{ division: "Engineering", total: 86_834_066 }],
      },
      inventory: { departments: [], stockTotal: null, usageTotal: null, notConnected: [] },
      divisionBudgets: [{ division: "Engineering", monthlyBudget: 100_000_000, version: 1 }],
      revenueCharts: { months: [], days: revenueDays, categories: [], lastDay: "2026-11-29" },
      revenueForecast: {
        version: 2,
        propertyId: "prop-1",
        dataUntil: "2026-11-29",
        horizonDays: 30,
        forecastFrom: "2026-11-30",
        forecastTo: "2026-12-29",
        trainedAt: "2026-11-29T18:05:00.000Z",
        winnerModelId: "log_ridge",
        winnerModel: "Regresi Ridge Multi-Faktor",
        overallWapePct: 35.4,
        overallMae: 13_600_000,
        leaderboard: [],
        totalByDay: {},
        outletsByDay: {},
        outletMeta: {},
      },
      purchaseCharts,
      subtitle: "Periode 1–29 Nov 2026",
      headerActions: null,
      banner: null,
      filter: null,
      notices: null,
    };

    // 1. Tab Ringkasan: tidak ada Gross Operating Margin; prediksi 30 hari & Target bulanan utuh
    let tree = renderExpanded(SkeuoDashboard, props);
    const overviewTxt = textContent(tree);
    expect(overviewTxt).not.toContain("Gross Operating Margin");
    expect(overviewTxt).toContain("Total revenue");
    expect(overviewTxt).toContain("garis ungu = prediksi (maks 30 hr)");
    expect(overviewTxt).toContain("Pemakaian inventory");
    expect(overviewTxt).toContain("Target bulanan");
    expect(overviewTxt).not.toContain("Tren purchase");

    // 2. Pindah ke tab Purchase: urutan DOM tepat Tren purchase -> Detail per divisi -> Budget belanja -> Purchase
    const purchaseTabBtn = findElements(tree, (el) => el.type === "button" && textContent(el) === "Purchase")[0];
    expect(purchaseTabBtn).toBeDefined();
    (purchaseTabBtn.props.onClick as () => void)();
    tree = renderExpanded(SkeuoDashboard, props);
    const purchaseTxt = textContent(tree);
    expect(purchaseTxt).not.toContain("Gross Operating Margin");
    const idxTrend = purchaseTxt.indexOf("Tren purchase");
    const idxDetail = purchaseTxt.indexOf("Detail per divisi");
    const idxBudget = purchaseTxt.indexOf("Budget belanja");
    const idxMain = purchaseTxt.lastIndexOf("Periode 01/11/2026 s.d. 29/11/2026");
    expect(idxTrend).toBeGreaterThan(-1);
    expect(idxDetail).toBeGreaterThan(idxTrend);
    expect(idxBudget).toBeGreaterThan(idxDetail);
    expect(idxMain).toBeGreaterThan(idxBudget);

    // 3. Kartu Purchase bawah (PurchaseItemsFeed) menggunakan grid responsif 2 kolom di ponsel (Nilai pembelian col-span-2) agar nominal tidak bertabrakan pada 390px
    const statsGrid = findElements(
      tree,
      (el) => el.type === "div" && String(el.props.className ?? "").includes("sm:grid-cols-3") && textContent(el).includes("Jenis barang"),
    )[0];
    expect(statsGrid).toBeDefined();
    expect(String(statsGrid.props.className)).toContain("grid-cols-2");
    const nilaiTile = findElements(
      statsGrid,
      (el) => el.type === "div" && String(el.props.className ?? "").includes("skeuo-inset") && textContent(el).includes("Nilai pembelian"),
    )[0];
    expect(nilaiTile).toBeDefined();
    expect(String(nilaiTile.props.className)).toContain("col-span-2");
    expect(String(nilaiTile.props.className)).toContain("min-w-0");
  });

  it("tidak pernah memunculkan peringatan RCV To GL di Ringkasan maupun tab Purchase serta menyembunyikan qty palsu arsip lama", () => {
    const data = makeMeetingData({
      meeting: { ...makeMeetingData().meeting, period_start: "2026-12-01", period_end: "2026-12-05", total_purchase: 29_141_414 },
      purchaseGroups: [
        {
          main: "Operating Supplies",
          total: 7_992_000,
          subs: [
            {
              name: "Linen",
              total: 7_992_000,
              items: [
                {
                  ingredient_code: "003316012",
                  description: "Bath Mat",
                  unit: "Pcs",
                  total_qty: 1,
                  total_amount: 7_992_000,
                  qty_is_doc_count: true,
                },
              ],
            },
          ],
        },
      ],
      range: {
        revenueSource: "fo",
        revenueNotes: [],
        missingOutlets: [],
        purchaseNotes: ["Pembelian VHP belum tersedia untuk tanggal 03/12/2026 dst."],
        salesCoverage: [{ start: "2026-12-01", end: "2026-12-05" }],
        purchaseCoverage: [{ start: "2026-12-01", end: "2026-12-02" }],
        journalFilename: "vhp_cloud_readonly:pos-journal:2026-12-01_2026-12-05",
      },
    });
    const props: SkeuoDashboardProps = {
      data,
      hkLedger: null,
      hkLocations: [],
      hkUnpricedEntries: 0,
      hkSyncedAt: null,
      dmlPurchases: [],
      dmlTotalAmount: 0,
      dmlSheetsUsed: [],
      revenueMerged: [],
      monthToDate: {
        month: "2026-12",
        through: "2026-12-05",
        meetingCount: 1,
        outlets: [],
        purchases: [{ division: "Housekeeping", total: 7_992_000 }],
        purchaseNotes: ["Pembelian VHP belum tersedia untuk tanggal 03/12/2026 dst."],
      },
      divisionBudgets: [{ division: "Housekeeping", monthlyBudget: 30_000_000, version: 1 }],
      inventory: { departments: [], stockTotal: null, usageTotal: null, notConnected: [] },
      subtitle: "Periode 1–5 Des 2026",
      headerActions: null,
      banner: null,
      filter: null,
      notices: null,
    };

    let tree = renderExpanded(SkeuoDashboard, props);
    expect(textContent(tree)).toContain("Pembelian VHP belum tersedia untuk tanggal 03/12/2026 dst.");
    expect(textContent(tree)).not.toContain("RCV To GL");

    const purchaseTabBtn = findElements(tree, (el) => el.type === "button" && textContent(el) === "Purchase")[0];
    (purchaseTabBtn.props.onClick as () => void)();
    tree = renderExpanded(SkeuoDashboard, props);
    const pTxt = textContent(tree);
    expect(pTxt).not.toContain("1 Pcs");
    expect(pTxt).not.toContain("Unggah manual");
    expect(pTxt).not.toContain("Transfer Receiving to GL");
    expect(pTxt).not.toContain("RCV To GL");
    expect(findElements(tree, (el) => el.props.href === "/upload-mingguan")).toHaveLength(0);

    // Tidak ada kotak peringatan RCV To GL di atas tab Purchase.
    expect(findElements(tree, (el) => el.props.role === "status")).toHaveLength(0);

    // Kartu Budget belanja tetap menampilkan catatan cakupan netral bila ada celah, tanpa menyebut RCV To GL.
    const budgetCard = findElements(
      tree,
      (el) => el.type === "section" && textContent(el).includes("Budget belanja Des 2026"),
    )[0];
    expect(budgetCard).toBeDefined();
    expect(textContent(budgetCard)).toContain("Pembelian VHP belum tersedia untuk tanggal 03/12/2026 dst.");
    expect(textContent(budgetCard)).not.toContain("RCV To GL");
  });

  it("menampilkan '—' di Ringkasan dan tabel kosong bersih tanpa peringatan RCV To GL saat periode belum memiliki data pembelian", () => {
    const data = makeMeetingData({
      meeting: {
        ...makeMeetingData().meeting,
        period_start: "2026-12-01",
        period_end: "2026-12-06",
        purchase_filename: "(Belum diunggah)",
        total_purchase: 0,
      },
      purchaseGroups: [],
      purchaseItems: [],
      suppliers: [],
      range: {
        revenueSource: "fo",
        revenueNotes: [],
        missingOutlets: [],
        purchaseNotes: ["Pembelian VHP belum tersedia untuk tanggal 01/12/2026 dst."],
        salesCoverage: [{ start: "2026-12-01", end: "2026-12-06" }],
        purchaseCoverage: [{ start: "2026-11-01", end: "2026-11-30" }],
        journalFilename: "vhp_cloud_readonly:pos-journal:2026-12-01_2026-12-06",
      },
    });
    const props: SkeuoDashboardProps = {
      data,
      hkLedger: null,
      hkLocations: [],
      hkUnpricedEntries: 0,
      hkSyncedAt: null,
      dmlPurchases: [],
      dmlTotalAmount: 0,
      dmlSheetsUsed: [],
      revenueMerged: [],
      monthToDate: null,
      inventory: { departments: [], stockTotal: null, usageTotal: null, notConnected: [] },
      subtitle: "Periode 1–6 Des 2026",
      headerActions: null,
      banner: null,
      filter: null,
      notices: null,
    };

    // Di Ringkasan: kartu Purchase menampilkan "—" (bukan Rp 0) dengan catatan cakupan netral tanpa RCV To GL.
    let tree = renderExpanded(SkeuoDashboard, props);
    const purchaseCard = findElements(
      tree,
      (el) => el.type === "section" && textContent(el).includes("Purchase") && textContent(el).includes("01/12/2026"),
    )[0];
    expect(purchaseCard).toBeDefined();
    expect(textContent(purchaseCard)).toContain("—");
    expect(textContent(purchaseCard)).not.toContain("Rp 0");
    expect(textContent(purchaseCard)).not.toContain("RCV To GL");

    // Di tab Purchase: tidak ada kotak peringatan RCV To GL di mana pun.
    const purchaseTabBtn = findElements(tree, (el) => el.type === "button" && textContent(el) === "Purchase")[0];
    (purchaseTabBtn.props.onClick as () => void)();
    tree = renderExpanded(SkeuoDashboard, props);
    const pTxt = textContent(tree);
    expect(findElements(tree, (el) => el.props.role === "status")).toHaveLength(0);
    expect(pTxt).not.toContain("RCV To GL");
    expect(pTxt).not.toContain("Transfer Receiving to GL");
    expect(pTxt).toContain("Belum ada data pembelian pada periode ini.");
    expect(pTxt).toContain("Tidak ada pembelian pada periode ini.");

    // Tab Supplier juga bersih tanpa menyebut RCV To GL.
    const supplierBtn = findElements(tree, (el) => el.type === "button" && textContent(el) === "Supplier")[0];
    expect(supplierBtn).toBeDefined();
    (supplierBtn.props.onClick as () => void)();
    tree = renderExpanded(SkeuoDashboard, props);
    const supTxt = textContent(tree);
    expect(supTxt).not.toContain("RCV To GL");
    expect(supTxt).toContain("Tidak ada pembelian pada periode ini.");
  });

  it("tetap menampilkan 'Tidak ada pembelian pada periode ini.' bila periode sudah tercakup RCV To GL (tanpa purchaseNotes) namun memang 0 transaksi", () => {
    const coveredEmpty = makeMeetingData({
      meeting: {
        ...makeMeetingData().meeting,
        period_start: "2026-11-15",
        period_end: "2026-11-15",
        total_purchase: 0,
      },
      purchaseGroups: [],
      purchaseItems: [],
      suppliers: [],
      range: {
        revenueSource: "fo",
        revenueNotes: [],
        missingOutlets: [],
        purchaseNotes: [],
        salesCoverage: [{ start: "2026-11-01", end: "2026-11-30" }],
        purchaseCoverage: [{ start: "2026-11-01", end: "2026-11-30" }],
        journalFilename: "vhp_cloud_readonly:pos-journal:2026-11-01_2026-11-30",
      },
    });
    const props: SkeuoDashboardProps = {
      data: coveredEmpty,
      hkLedger: null,
      hkLocations: [],
      hkUnpricedEntries: 0,
      hkSyncedAt: null,
      dmlPurchases: [],
      dmlTotalAmount: 0,
      dmlSheetsUsed: [],
      revenueMerged: [],
      monthToDate: null,
      inventory: { departments: [], stockTotal: null, usageTotal: null, notConnected: [] },
      subtitle: "Periode 15 Nov 2026",
      headerActions: null,
      banner: null,
      filter: null,
      notices: null,
    };

    let tree = renderExpanded(SkeuoDashboard, props);
    const purchaseTabBtn = findElements(tree, (el) => el.type === "button" && textContent(el) === "Purchase")[0];
    (purchaseTabBtn.props.onClick as () => void)();
    tree = renderExpanded(SkeuoDashboard, props);
    const pTxt = textContent(tree);
    expect(findElements(tree, (el) => el.props.role === "status")).toHaveLength(0);
    expect(pTxt).toContain("Tidak ada pembelian pada periode ini.");
    expect(pTxt).not.toContain("Belum ada baris RCV To GL");
  });

  it("PurchaseTrend menampilkan 's.d. 8 Des' saat coveredUntil maju di hari 0 pengiriman dan aman tanpa NaN di bulan baru kosong", () => {
    const chartsWithZeroDay = buildPurchaseCharts({
      lines: [
        { receive_date: "2026-11-30", art_no: "001100005", supplier_name: "CASH", amount: 50_000_000 },
        { receive_date: "2026-12-06", art_no: "001100005", supplier_name: "CASH", amount: 38_509_880 },
      ],
      year: "2026",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-08",
      coveredUntil: "2026-12-08",
    });
    const tree = renderExpanded(PurchaseTrend, { charts: chartsWithZeroDay });
    const txt = textContent(tree);
    expect(txt).toContain("Des 26 (s.d. 8 Des, belum lengkap)");
    expect(txt).not.toContain("NaN");
    expect(txt).not.toContain("RCV To GL");

    // Awal tahun baru tanpa pengiriman sama sekali (items: [], full_period_covered: true)
    const emptyNewYear = buildPurchaseCharts({
      lines: [],
      year: "2027",
      periodStart: "2027-01-01",
      periodEnd: "2027-01-01",
      coveredUntil: "2027-01-01",
    });
    const emptyTree = renderExpanded(PurchaseTrend, { charts: emptyNewYear });
    const emptyTxt = textContent(emptyTree);
    expect(emptyTxt).not.toContain("NaN");
    expect(emptyTxt).not.toContain("RCV To GL");
  });
});
