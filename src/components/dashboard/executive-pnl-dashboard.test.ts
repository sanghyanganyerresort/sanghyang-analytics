import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildExecutivePnl } from "@/lib/dashboard/executive-pnl";
import { ExecutivePnlDashboard, PnlDivisionPieChart, formatRevenueOutletSubtitle } from "./executive-pnl-dashboard";

describe("ExecutivePnlDashboard (khusus GM & Direksi)", () => {
  it("menampilkan tepat 4 tab P&L (Ringkasan, Revenue, Profit, Cost) tanpa tab Purchase/Inventory atau peringatan RCV To GL", () => {
    const pnl = buildExecutivePnl({
      start: "2026-12-01",
      end: "2026-12-07",
      prevStart: "2026-11-01",
      prevEnd: "2026-11-07",
      pnlEntries: [
        {
          period_month: "2026-12",
          entry_date: "2026-12-05",
          source_kind: "gl_journal",
          jtype: 5,
          dept_no: 23,
          dept_name: "D'BAR & LOUNGE",
          fs_type: 9,
          fibukonto: "62423022",
          account_name: "BAR Music & Entertainment",
          outlet_hint: "dragon_beach_club",
          amount: 3_500_000,
        },
      ],
      monthStatuses: [
        {
          period_month: "2026-12",
          status: "live_provisional",
          has_close_month: false,
          has_out_to_gl: false,
          has_jv_inv: false,
          has_rcv_to_gl: false,
          has_payroll: false,
          accounting_close_date: "2026-10-31",
          inventory_gl_date: "2026-10-31",
          rcv_gl_date: "2026-11-30",
          data_through: "2026-12-07",
        },
      ],
      dailyRevenue: [
        { date: "2026-12-05", outletId: "room", nettRevenue: 100_000_000, grossRevenue: 121_000_000 },
        { date: "2026-12-05", outletId: "dbistro", nettRevenue: 20_000_000, grossRevenue: 24_200_000 },
        { date: "2026-12-05", outletId: "dragon_beach_club", nettRevenue: 45_000_000, grossRevenue: 54_450_000 },
        { date: "2026-12-05", outletId: "dbar_karaoke", nettRevenue: 35_000_000, grossRevenue: 42_350_000 },
        { date: "2026-12-05", outletId: "sunset_grill", nettRevenue: 22_000_000, grossRevenue: 26_620_000 },
        { date: "2026-12-05", outletId: "spa", nettRevenue: 5_000_000, grossRevenue: 6_050_000 },
        { date: "2026-12-05", outletId: "watersport", nettRevenue: 3_000_000, grossRevenue: 3_630_000 },
      ],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [{ date: "2026-12-05", division: "Beverage", amount: 30_000_000 }],
      hasPnlTableData: true,
    });

    const html = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl,
        subtitle: "Periode 1–7 Des 2026",
        headerActions: null,
        filter: null,
      }),
    );

    // 4 tab eksekutif wajib hadir
    expect(html).toContain(">Ringkasan<");
    expect(html).toContain(">Revenue<");
    expect(html).toContain(">Profit<");
    expect(html).toContain(">Cost<");
    // Tab Purchase / Inventory standar tidak muncul pada sidebar GM & Direksi
    expect(html).not.toContain(">Purchase<");
    expect(html).not.toContain(">Inventory<");
    // Tanpa peringatan RCV To GL dan tanpa artefak "Rp -0"
    expect(html).not.toContain("RCV To GL");
    expect(html).not.toContain("Rp -0");
    // Hirarki P&L papan tulis + outlet tambahan wajib hadir
    expect(html).toContain("Dragon Beach Club");
    expect(html).toContain("d&#x27;Bar &amp; Karaoke");
    expect(html).toContain("Sunset Grill");
    expect(html).toContain("Banquet");
    expect(html).toContain("Room Service");
    expect(html).toContain("Watersport");
    expect(html).toContain("Sport, Recreation &amp; Souvenir");
    expect(html).toContain("Laundry &amp; Lainnya");
    // Toggle 1-klik Operasional Live vs Buku Besar VHP (GL) & catatan rekonsiliasi provisi hadir pada bulan terbuka
    expect(html).toContain("Operasional Live");
    expect(html).toContain("Buku Besar VHP (GL)");
    expect(html).toContain("Rekonsiliasi ke Buku Besar VHP (GL Aktual Pra-Tutup Buku)");
    // Bagian Jembatan P&L Resor (Standar GL VHP) telah dihapus
    expect(html).not.toContain("Jembatan P&amp;L Resor (Standar GL VHP)");
    expect(html).not.toContain("Jembatan P&L Resor (Standar GL VHP)");
  });

  it("menampilkan lencana 'Jurnal GL VHP' (bukan 'Live harian') ketika periode berstatus gl_with_inv", () => {
    const pnl = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-30",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-31",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 270_653_720 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 0, dept_no: 23, dept_name: "BAR", fs_type: 8, fibukonto: "53023002", account_name: "BAR Bev COGS", outlet_hint: null, amount: 181_247_966.07 },
      ],
      monthStatuses: [
        {
          period_month: "2026-11",
          status: "gl_with_inv",
          has_close_month: false,
          has_out_to_gl: true,
          has_jv_inv: true,
          has_rcv_to_gl: true,
          has_payroll: true,
          accounting_close_date: "2026-10-31",
          inventory_gl_date: "2026-11-30",
          rcv_gl_date: "2026-11-30",
          data_through: "2026-11-30",
        },
      ],
      dailyRevenue: [{ date: "2026-11-30", outletId: "room", nettRevenue: 270_653_720, grossRevenue: 331_971_003 }],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    const html = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl,
        subtitle: "Periode 1–30 Nov 2026",
        headerActions: null,
        filter: null,
      }),
    );

    expect(html).toContain(">Jurnal GL VHP<");
    expect(html).not.toContain(">Live harian<");
    // Tanpa provisi live pada periode Nov 2026, toggle no-op 'Operasional Live' tidak boleh menyesatkan di sebelah 'Jurnal GL VHP'
    expect(html).not.toContain("Operasional Live");
  });

  it("menampilkan lencana hijau 'Jurnal GL VHP' (bukan 'Live harian') dan menyembunyikan toggle no-op pada rentang YTD gabungan closed_gl + gl_with_inv tanpa provisi", () => {
    const pnl = buildExecutivePnl({
      start: "2026-10-01",
      end: "2026-11-30",
      prevStart: "2026-08-01",
      prevEnd: "2026-09-30",
      pnlEntries: [
        { period_month: "2026-10", entry_date: "2026-10-31", source_kind: "closed_gl", jtype: -1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 250_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 270_000_000 },
      ],
      monthStatuses: [
        {
          period_month: "2026-10",
          status: "closed_gl",
          has_close_month: true,
          has_out_to_gl: true,
          has_jv_inv: true,
          has_rcv_to_gl: true,
          has_payroll: true,
          accounting_close_date: "2026-10-31",
          inventory_gl_date: "2026-11-30",
          rcv_gl_date: "2026-11-30",
          data_through: "2026-10-31",
        },
        {
          period_month: "2026-11",
          status: "gl_with_inv",
          has_close_month: false,
          has_out_to_gl: true,
          has_jv_inv: true,
          has_rcv_to_gl: true,
          has_payroll: true,
          accounting_close_date: "2026-10-31",
          inventory_gl_date: "2026-11-30",
          rcv_gl_date: "2026-11-30",
          data_through: "2026-11-30",
        },
        {
          period_month: "2026-12",
          status: "live_provisional",
          has_close_month: false,
          has_out_to_gl: false,
          has_jv_inv: false,
          has_rcv_to_gl: false,
          has_payroll: false,
          accounting_close_date: "2026-10-31",
          inventory_gl_date: "2026-11-30",
          rcv_gl_date: "2026-11-30",
          data_through: "2026-12-08",
        },
      ],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    expect(pnl.period.mode).toBe("mixed");
    expect(pnl.hasProvisionalAdjustments).toBe(false);
    const html = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl,
        subtitle: "Periode 1 Okt–30 Nov 2026",
        headerActions: null,
        filter: null,
      }),
    );

    expect(html).toContain(">Jurnal GL VHP<");
    expect(html).not.toContain(">Live harian<");
    expect(html).not.toContain("Operasional Live");
  });

  it("memperbarui subjudul tabel outlet sesuai filter divisi, responsif mobile, dan tombol PDF memakai token ember valid", () => {
    const pnl = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-30",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-31",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 270_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 21, dept_name: "REST", fs_type: 7, fibukonto: "41021001", account_name: "Food", outlet_hint: null, amount: 50_000_000 },
      ],
      monthStatuses: [],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    const subAll = formatRevenueOutletSubtitle(pnl, "all", 11);
    expect(subAll).toContain("Subtotal 11 outlet");
    expect(subAll).toContain("Other Income");
    expect(subAll).toContain("Total Operating Revenue");
    expect(subAll).toContain("grafik bulanan");
    const subFnb = formatRevenueOutletSubtitle(pnl, "fnb", 6);
    expect(subFnb).not.toContain("Subtotal 11 outlet");
    expect(subFnb).toContain("6 outlet");
    expect(subFnb).toContain("F&B");

    const html = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl,
        subtitle: "Periode 1–30 Nov 2026",
        headerActions: null,
        filter: null,
      }),
    );
    // PnlDivisionPieChart wajib responsif mobile (grid-cols-1 sm:grid-cols-3) dan menampilkan grafik pie SVG interaktif berbasis P&L Laba/Rugi Bersih
    const heroStart = html.indexOf("Ringkasan P&amp;L");
    const heroEnd = html.indexOf("</section>", heroStart);
    const heroCardHtml = html.slice(heroStart, heroEnd);
    expect(heroCardHtml).toContain("grid-cols-1");
    expect(heroCardHtml).toContain("sm:grid-cols-3");
    expect(heroCardHtml).toContain("Laba / Rugi Bersih (P&amp;L)");
    expect(heroCardHtml).not.toContain("Total Operating Revenue (GL fs=7)");
    expect(heroCardHtml).toContain("Pie chart Laba / Rugi per divisi");
    expect(heroCardHtml).toContain("Porsi Laba / Rugi");
    expect(heroCardHtml).toContain("Porsi Revenue");
    expect(heroCardHtml).toContain("Porsi Cost");

    // ExecutiveVhpPdfButton tidak boleh memakai token hilang border-ember-300, validasi PDF, dan nama unduhan tanpa 'Marked'
    const btnSrc = readFileSync(resolve(process.cwd(), "src/components/dashboard/executive-vhp-pdf-button.tsx"), "utf8");
    expect(btnSrc).not.toContain("border-ember-300");
    expect(btnSrc).toContain("border-ember-400");
    expect(btnSrc).toContain("application/pdf");
    expect(btnSrc).not.toContain("`Marked VHP Report");
    expect(btnSrc).not.toContain("Unduh Marked VHP Report");
    expect(btnSrc).toContain("`VHP Report ${startDate} sd ${endDate}.pdf`");
    expect(btnSrc).toContain("Unduh VHP Report PDF");
  });

  it("merender PnlDivisionPieChart dalam mode Revenue & Cost (termasuk kasus 100% satu irisan) serta navigasi klik di semua chart P&L", () => {
    const pnl = buildExecutivePnl({
      start: "2026-12-01",
      end: "2026-12-07",
      prevStart: "2026-11-01",
      prevEnd: "2026-11-07",
      pnlEntries: [
        {
          period_month: "2026-12",
          entry_date: "2026-12-05",
          source_kind: "gl_journal",
          jtype: 5,
          dept_no: 80,
          dept_name: "ADMINISTRATION & GENERAL",
          fs_type: 9,
          fibukonto: "61180001",
          account_name: "A&G Gaji",
          outlet_hint: null,
          amount: 25_000_000,
        },
      ],
      monthStatuses: [],
      dailyRevenue: [
        { date: "2026-12-05", outletId: "room", nettRevenue: 80_000_000, grossRevenue: 96_800_000 },
        { date: "2026-12-05", outletId: "dbistro", nettRevenue: 20_000_000, grossRevenue: 24_200_000 },
      ],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    const revHtml = renderToStaticMarkup(
      createElement(PnlDivisionPieChart, {
        divisions: pnl.divisions,
        undistributedCost: pnl.totals.undistributedCost,
        defaultMode: "revenue",
      }),
    );
    expect(revHtml).toContain("Pie chart Revenue per divisi");
    expect(revHtml).toContain('role="button"');
    expect(revHtml).toContain("Klik untuk buka rincian Revenue");

    const costHtml = renderToStaticMarkup(
      createElement(PnlDivisionPieChart, {
        divisions: pnl.divisions,
        undistributedCost: pnl.totals.undistributedCost,
        defaultMode: "cost",
      }),
    );
    expect(costHtml).toContain("Pie chart Cost per divisi");
    expect(costHtml).toContain("Overhead Resor");
    expect(costHtml).toContain("Buka tab Cost Overhead Resor");
    // Bila hanya 1 irisan > 0 pada cost mode, renderer fallback ke lingkaran penuh <circle> tanpa NaN
    expect(costHtml).not.toContain("NaN");

    // Pastikan chart bulanan/harian & waterfall menyertakan target navigasi dan sinkronisasi profitScope / costScope
    const dashSrc = readFileSync(
      resolve(process.cwd(), "src/components/dashboard/executive-pnl-dashboard.tsx"),
      "utf8",
    );
    expect(dashSrc).toContain("profitScope");
    expect(dashSrc).toContain("costScope");
    expect(dashSrc).toContain("onBarClick");
    expect(dashSrc).toContain("onJump={jumpToTab}");
    expect(dashSrc).not.toContain("DivisionGroupedChart");
    expect(dashSrc).not.toContain('<button type="button" role="listitem"');
  });

  it("menjaga aksesibilitas SVG group, anti-penimpaan irisan >=99,99%, HTML valid tanpa <dl> membungkus tombol, dan seluruh kartu/grafik dapat diklik", () => {
    const extremePnl = buildExecutivePnl({
      start: "2026-12-01",
      end: "2026-12-07",
      prevStart: "2026-11-01",
      prevEnd: "2026-11-07",
      pnlEntries: [],
      monthStatuses: [],
      dailyRevenue: [
        { date: "2026-12-05", outletId: "room", nettRevenue: 100_000_000, grossRevenue: 121_000_000 },
        { date: "2026-12-05", outletId: "dbistro", nettRevenue: 5_000, grossRevenue: 6_050 },
      ],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    // Multi-irisan dengan rasio >= 0.9999 + irisan kecil positif: wajib tetap memakai <path> tanpa <circle> penuh
    const extremePieHtml = renderToStaticMarkup(
      createElement(PnlDivisionPieChart, {
        divisions: extremePnl.divisions,
        undistributedCost: extremePnl.totals.undistributedCost,
        defaultMode: "revenue",
      }),
    );
    expect(extremePieHtml).toContain('role="group"');
    expect(extremePieHtml).not.toContain('role="img"');
    expect(extremePieHtml).toContain("<path ");
    expect(extremePieHtml).not.toContain("<circle ");

    // Ringkasan P&L harus bebas dari <dl> membungkus <button>/<dt>/<dd> dan memakai grafik mini outlet yang dapat diklik
    const overviewHtml = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl: extremePnl,
        subtitle: "Periode 1–7 Des 2026",
        headerActions: null,
        filter: null,
      }),
    );
    expect(overviewHtml).not.toContain("<dl");
    expect(overviewHtml).toContain("Buka rincian grafik Room (Front Office &amp; HK)");

    // Kasus tunggal 100% (hanya 1 irisan > 0): tetap memakai lingkaran penuh <circle>
    const singleSliceHtml = renderToStaticMarkup(
      createElement(PnlDivisionPieChart, {
        divisions: extremePnl.divisions,
        undistributedCost: 15_000_000,
        defaultMode: "cost",
      }),
    );
    expect(singleSliceHtml).toContain("<circle ");
    expect(singleSliceHtml).not.toContain("NaN");

    // Verifikasi penyelarasan level Operasional Resor, penghapusan GOP & COGS/Ops Dept ganda, serta aksi klik KPI Profit & Cost yang MECE
    const dashSrc = readFileSync(
      resolve(process.cwd(), "src/components/dashboard/executive-pnl-dashboard.tsx"),
      "utf8",
    );
    expect(dashSrc).not.toContain("PnlWaterfallCard");
    expect(dashSrc).not.toContain("Jembatan P&L Resor (Standar GL VHP)");
    expect(dashSrc).toContain('useState<ProfitScopeId>("net_profit")');
    expect(dashSrc).not.toContain("GOP Resor");
    expect(dashSrc).not.toContain("Margin GOP");
    expect(dashSrc).not.toContain('label: "COGS / HPP"');
    expect(dashSrc).not.toContain('label: "Ops Dept"');
    expect(dashSrc).toMatch(/onClick=\{\(\)\s*=>\s*onScopeChange\("net_profit"\)\}[\s\S]{0,450}Laba \/ Rugi Bersih/);
    expect(dashSrc).toMatch(/onClick=\{\(\)\s*=>\s*onScopeChange\("net_profit"\)\}[\s\S]{0,450}Margin Bersih/);
    expect(dashSrc).toMatch(/onClick=\{\(\)\s*=>\s*onScopeChange\("dept_profit"\)\}[\s\S]{0,450}Profit 3 Divisi/);
    expect(dashSrc).toMatch(/onClick=\{\(\)\s*=>\s*onCostScopeChange\("room"\)\}[\s\S]{0,450}Cost Room/);
    expect(dashSrc).toMatch(/onClick=\{\(\)\s*=>\s*onCostScopeChange\("fnb"\)\}[\s\S]{0,450}Cost F&amp;B/);
    expect(dashSrc).toMatch(/onClick=\{\(\)\s*=>\s*onCostScopeChange\("others"\)\}[\s\S]{0,450}Cost Others/);
    expect(dashSrc).toMatch(/onClick=\{\(\)\s*=>\s*onCostScopeChange\("undistributed"\)\}[\s\S]{0,450}Overhead Resor/);
    // Filter Overhead Resor pada Tab Cost wajib menyaring kategori "Overhead Resor" saja (tidak menyertakan other_unallocated_cogs)
    expect(dashSrc).toContain('if (costScope === "undistributed") return r.category === "Overhead Resor";');
  });

  it("menghapus GOP & COGS/Ops Dept ganda, memastikan breakdown MECE tepat Rp 0 di Revenue/Profit/Cost, dan format tanggal DD/MM/YYYY", () => {
    // Reproduksi kasus nyata Nov 2026: Revenue 954,6 jt vs Cost Ops 988,2 jt -> GOP -33,6 jt (merah), padahal Profit 3 Divisi +287,6 jt!
    const novDeficitPnl = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-30",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-31",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 270_653_720 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 21, dept_name: "REST", fs_type: 7, fibukonto: "41021001", account_name: "F&B", outlet_hint: null, amount: 521_792_933 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 26, dept_name: "SPA", fs_type: 7, fibukonto: "41726502", account_name: "Spa", outlet_hint: null, amount: 39_269_753 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 80, dept_name: "OTHER", fs_type: 7, fibukonto: "46090099", account_name: "Other Income", outlet_hint: null, amount: 122_855_352 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 0, dept_no: 21, dept_name: "REST", fs_type: 8, fibukonto: "51021001", account_name: "COGS", outlet_hint: null, amount: 213_259_967 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 40, dept_name: "HK", fs_type: 9, fibukonto: "61140001", account_name: "Dept Opex", outlet_hint: null, amount: 330_856_439 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 65, dept_name: "A&G", fs_type: 9, fibukonto: "70165001", account_name: "Overhead", outlet_hint: null, amount: 444_100_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 80, dept_name: "OTHER", fs_type: 10, fibukonto: "80080005", account_name: "Interest", outlet_hint: null, amount: 55_286_800 },
      ],
      monthStatuses: [
        {
          period_month: "2026-11",
          status: "gl_with_inv",
          has_close_month: false,
          has_out_to_gl: true,
          has_jv_inv: true,
          has_rcv_to_gl: true,
          has_payroll: true,
          accounting_close_date: "2026-10-31",
          inventory_gl_date: "2026-11-30",
          rcv_gl_date: "2026-11-30",
          data_through: "2026-11-30",
        },
      ],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });

    expect(novDeficitPnl.totals.departmentalProfit).toBeGreaterThan(0);
    expect(novDeficitPnl.totals.gop).toBeLessThan(0);

    const html = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl: novDeficitPnl,
        subtitle: "Periode 1–30 Nov 2026",
        headerActions: null,
        filter: null,
      }),
    );

    // Daftar vertikal Hero Ringkasan harus urut top-to-bottom tanpa GOP:
    // Revenue Departemen − Cost Departemen = Profit 3 Divisi + Other Income − Overhead Resor − Non-Op = Laba / Rugi Bersih
    const heroBreakdownStart = html.indexOf("<ul");
    const heroBreakdownEnd = html.indexOf("</ul>", heroBreakdownStart);
    const heroListHtml = html.slice(heroBreakdownStart, heroBreakdownEnd);
    const expectedOrder = [
      "Revenue Departemen",
      "(-) Cost Departemen",
      "Profit 3 Divisi",
      "(+) Other Income",
      "(-) Overhead Resor",
      "(-) Non-Op &amp; Penyusutan",
      "Laba / Rugi Bersih",
    ];
    let prevIdx = -1;
    for (const label of expectedOrder) {
      const idx = heroListHtml.indexOf(label);
      expect(idx, `label "${label}" wajib ada di daftar Hero Ringkasan`).toBeGreaterThan(-1);
      expect(idx, `urutan "${label}" harus setelah baris sebelumnya`).toBeGreaterThan(prevIdx);
      prevIdx = idx;
    }
    expect(html).not.toContain("GOP");
    // Format tanggal DD/MM/YYYY di banner & ringkasan
    expect(html).toContain("31/10/2026");
    expect(html).toContain("01/11/2026 s.d. 30/11/2026");
    // 3 Kartu KPI cepat: Total Operating Revenue / Laba / Rugi Bersih / Total Cost Operasional
    expect(html).toContain("Total Operating Revenue");
    expect(html).toContain("Laba / Rugi Bersih");
    expect(html).toContain("Total Cost Operasional");
    expect(html).toContain("Other Inc");
    // Pie chart mode Revenue memuat irisan ke-4 Other Income
    const pieRevHtml = renderToStaticMarkup(
      createElement(PnlDivisionPieChart, {
        divisions: novDeficitPnl.divisions,
        otherIncome: novDeficitPnl.totals.otherIncome,
        undistributedCost: novDeficitPnl.totals.undistributedCost,
        defaultMode: "revenue",
      }),
    );
    expect(pieRevHtml).toContain("Other Income");
    expect(pieRevHtml).toContain("Buka tab Revenue Other Income");
    expect(pieRevHtml).not.toContain("NaN");

    // Verifikasi render nyata Tab Revenue (termasuk pill Other Income agar MECE = Semua), Tab Profit (tanpa GOP), dan Tab Cost (tanpa COGS/Ops Dept)
    const revenueTabHtml = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl: novDeficitPnl,
        subtitle: "Periode 01/11/2026 s.d. 30/11/2026",
        headerActions: null,
        filter: null,
        initialTab: "revenue",
      }),
    );
    expect(revenueTabHtml).toContain("Other Income (");
    expect(revenueTabHtml).toContain("Subtotal 11 Outlet (Rev Dept)");
    expect(revenueTabHtml).toContain("(+) Other Income (Akun 46090099)");
    expect(revenueTabHtml).toContain("Total Operating Revenue (Cocok Grafik Bulanan)");
    // Verifikasi MECE bulanan Revenue: Room + F&B + Others + Other Income === operatingRevenue (selisih Rp 0)
    for (const m of novDeficitPnl.monthlySeries) {
      expect(
        Math.round((m.byDivision.room.revenue + m.byDivision.fnb.revenue + m.byDivision.others.revenue + m.otherIncome) * 100),
      ).toBe(Math.round(m.operatingRevenue * 100));
    }

    const profitTabHtml = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl: novDeficitPnl,
        subtitle: "Periode 01/11/2026 s.d. 30/11/2026",
        headerActions: null,
        filter: null,
        initialTab: "profit",
      }),
    );
    expect(profitTabHtml).not.toContain("Jembatan P&amp;L Resor");
    expect(profitTabHtml).not.toContain("GOP");
    expect(profitTabHtml).toContain("Laba / Rugi Bersih");
    expect(profitTabHtml).toContain("Margin Bersih");
    expect(profitTabHtml).toContain("Profit 3 Divisi (Sebelum Overhead)");
    expect(profitTabHtml.indexOf("Laba / Rugi Bersih")).toBeLessThan(profitTabHtml.indexOf("Margin Bersih"));
    expect(profitTabHtml.indexOf("Margin Bersih")).toBeLessThan(profitTabHtml.indexOf("Profit 3 Divisi (Sebelum Overhead)"));
    expect(profitTabHtml).toContain("Cost Ops");
    // Verifikasi MECE Profit bulanan: Profit 3 Divisi + Other Income - Overhead - Non-Op === netProfit (selisih Rp 0)
    for (const m of novDeficitPnl.monthlySeries) {
      expect(Math.round((m.departmentalProfit + m.otherIncome - m.undistributedCost - m.nonOperatingCost) * 100)).toBe(
        Math.round(m.netProfit * 100),
      );
    }

    const costTabHtml = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl: novDeficitPnl,
        subtitle: "Periode 01/11/2026 s.d. 30/11/2026",
        headerActions: null,
        filter: null,
        initialTab: "cost",
      }),
    );
    expect(costTabHtml).toContain("+ Non-Op &amp; Depr");
    expect(costTabHtml).toContain("Total biaya GL:");
    // COGS / HPP dan Ops Dept dihapus dari filter Tren Cost Bulanan & kartu KPI (tidak tumpang tindih dengan F&B/Room/Others)
    expect(costTabHtml).not.toContain(">COGS / HPP</button>");
    expect(costTabHtml).not.toContain(">COGS / HPP</p>");
    expect(costTabHtml).not.toContain(">Ops Dept</button>");
    expect(costTabHtml).not.toContain("Biaya Operasional Dept");
    expect(costTabHtml).toContain("Cost Room");
    expect(costTabHtml).toContain("Cost F&amp;B");
    expect(costTabHtml).toContain("Cost Others");
    expect(costTabHtml).toContain("Overhead Resor");
    // Verifikasi MECE Cost bulanan: Room + F&B + Others + Overhead + unallocatedCogs === Semua Operasional (selisih Rp 0)
    for (const m of novDeficitPnl.monthlySeries) {
      const sumParts =
        m.byDivision.room.cost + m.byDivision.fnb.cost + m.byDivision.others.cost + m.undistributedCost + m.unallocatedCogs;
      expect(Math.round(sumParts * 100)).toBe(Math.round((m.totalDeptCost + m.undistributedCost) * 100));
    }

    // Kasus batas adversarial: periode kosong (revenue=0) & Other Income negatif tidak menghasilkan NaN atau Rp -0
    const emptyPnl = buildExecutivePnl({
      start: "2026-12-01",
      end: "2026-12-01",
      prevStart: "2026-11-01",
      prevEnd: "2026-11-01",
      pnlEntries: [
        { period_month: "2026-12", entry_date: "2026-12-01", source_kind: "gl_journal", jtype: 5, dept_no: 80, dept_name: "OTHER", fs_type: 7, fibukonto: "46090099", account_name: "Reversal", outlet_hint: null, amount: -2_000_000 },
      ],
      monthStatuses: [],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });
    expect(emptyPnl.totals.otherIncomeSharePct).toBeNull();
    expect(emptyPnl.totals.netMarginPct).toBeNull();
    const edgeHtml = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl: emptyPnl,
        subtitle: "Periode 1 Des 2026",
        headerActions: null,
        filter: null,
      }),
    );
    expect(edgeHtml).not.toContain("NaN");
    expect(edgeHtml).not.toContain("Rp -0");

    // Saat ada HPP Umum (unallocatedCogs > 0), tab Cost menampilkan kartu & filter HPP Umum dan tab Profit mencantumkan − HPP Umum
    const unallocCogsPnl = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-30",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-31",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 21, dept_name: "REST", fs_type: 7, fibukonto: "41021001", account_name: "F&B", outlet_hint: null, amount: 100_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 0, dept_no: 80, dept_name: "OTHER", fs_type: 8, fibukonto: "59999001", account_name: "COGS Umum", outlet_hint: null, amount: 5_000_000 },
      ],
      monthStatuses: [],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });
    expect(unallocCogsPnl.totals.unallocatedCogs).toBe(5_000_000);
    const unallocCostHtml = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl: unallocCogsPnl,
        subtitle: "Periode 01/11/2026 s.d. 30/11/2026",
        headerActions: null,
        filter: null,
        initialTab: "cost",
      }),
    );
    expect(unallocCostHtml).toContain("HPP Umum");
    expect(unallocCostHtml).toContain("COGS non-divisi");
    const unallocProfitHtml = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl: unallocCogsPnl,
        subtitle: "Periode 01/11/2026 s.d. 30/11/2026",
        headerActions: null,
        filter: null,
        initialTab: "profit",
      }),
    );
    expect(unallocProfitHtml).toContain("− HPP Umum");

    // Pie chart mode Porsi Laba / Rugi pada kasus rugi sebagian maupun rugi penuh tidak menghasilkan NaN dan tetap menampilkan tombol navigasi Profit
    const lossDivPnl = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-30",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-31",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 100_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 21, dept_name: "REST", fs_type: 7, fibukonto: "41021001", account_name: "F&B", outlet_hint: null, amount: 20_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 0, dept_no: 21, dept_name: "REST", fs_type: 8, fibukonto: "51021001", account_name: "F&B COGS", outlet_hint: null, amount: 45_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 65, dept_name: "A&G", fs_type: 9, fibukonto: "70165001", account_name: "Overhead", outlet_hint: null, amount: 30_000_000 },
      ],
      monthStatuses: [],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });
    const profitPieHtml = renderToStaticMarkup(
      createElement(PnlDivisionPieChart, {
        divisions: lossDivPnl.divisions,
        otherIncome: lossDivPnl.totals.otherIncome,
        undistributedCost: lossDivPnl.totals.undistributedCost,
        nonOperatingCost: lossDivPnl.totals.nonOperatingCost,
        netProfit: lossDivPnl.totals.netProfit,
        defaultMode: "profit",
      }),
    );
    expect(profitPieHtml).toContain("Pie chart Laba / Rugi per divisi");
    expect(profitPieHtml).toContain("Buka tab Profit divisi Room");
    expect(profitPieHtml).toContain("Rugi");
    expect(profitPieHtml).toContain("F&amp;B: Rugi");
    expect(profitPieHtml).not.toContain("F&amp;B: 0,0%");
    expect(profitPieHtml).toContain("Pengurang Resor:");
    expect(profitPieHtml).toContain("= Laba/Rugi Bersih");
    expect(profitPieHtml).not.toContain("NaN");
    expect(profitPieHtml).not.toContain("Rp -0");

    // Kasus seluruh divisi rugi + non-op income negatif + overhead nol: tidak boleh ada double-negatif atau "−Overhead Rp 0"
    const allLossPnl = buildExecutivePnl({
      start: "2026-11-01",
      end: "2026-11-30",
      prevStart: "2026-10-01",
      prevEnd: "2026-10-31",
      pnlEntries: [
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 11, dept_name: "FO", fs_type: 7, fibukonto: "40011001", account_name: "Room", outlet_hint: null, amount: 10_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 0, dept_no: 11, dept_name: "FO", fs_type: 9, fibukonto: "60011001", account_name: "Room Opex", outlet_hint: null, amount: 30_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 1, dept_no: 21, dept_name: "REST", fs_type: 7, fibukonto: "41021001", account_name: "F&B", outlet_hint: null, amount: 20_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 0, dept_no: 21, dept_name: "REST", fs_type: 8, fibukonto: "51021001", account_name: "F&B COGS", outlet_hint: null, amount: 100_000_000 },
        { period_month: "2026-11", entry_date: "2026-11-30", source_kind: "gl_journal", jtype: 5, dept_no: 80, dept_name: "NONOP", fs_type: 10, fibukonto: "90080001", account_name: "Bunga Bank", outlet_hint: null, amount: -5_000_000 },
      ],
      monthStatuses: [],
      dailyRevenue: [],
      monthlyOutletRevenue: [],
      dailyFnbPurchases: [],
      hasPnlTableData: true,
    });
    const allLossPieHtml = renderToStaticMarkup(
      createElement(PnlDivisionPieChart, {
        divisions: allLossPnl.divisions,
        otherIncome: allLossPnl.totals.otherIncome,
        undistributedCost: allLossPnl.totals.undistributedCost,
        nonOperatingCost: allLossPnl.totals.nonOperatingCost,
        netProfit: allLossPnl.totals.netProfit,
        defaultMode: "profit",
      }),
    );
    expect(allLossPieHtml).toContain("80,0% porsi rugi");
    expect(allLossPieHtml).toContain("Room: 20,0% rugi");
    expect(allLossPieHtml).toContain("+Non-Op 5 jt");
    expect(allLossPieHtml).not.toContain("−Non-Op -");
    expect(allLossPieHtml).not.toContain("−Overhead Rp 0");

    // Ringkasan P&L kiri menyertakan baris (-) HPP Umum / Lainnya saat unallocatedCogs >= 1 agar cocok tepat Rp 0
    const unallocOverviewHtml = renderToStaticMarkup(
      createElement(ExecutivePnlDashboard, {
        pnl: unallocCogsPnl,
        subtitle: "Periode 01/11/2026 - 30/11/2026",
        headerActions: null,
        filter: null,
        initialTab: "overview",
      }),
    );
    expect(unallocOverviewHtml).toContain("(-) HPP Umum / Lainnya");
  });
});
