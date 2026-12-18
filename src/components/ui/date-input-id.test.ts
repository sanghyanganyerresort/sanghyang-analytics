import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  buildCalendarGrid,
  clampIsoDate,
  computePopoverPosition,
  DateInputID,
  isAnchorVisibleInViewport,
  isoToDisplayDateID,
  parseDisplayDateID,
} from "./date-input-id";

describe("DateInputID (DD/MM/YYYY)", () => {
  it("memformat YYYY-MM-DD ke DD/MM/YYYY tanpa bergantung locale browser", () => {
    expect(isoToDisplayDateID("2026-12-01")).toBe("01/12/2026");
    expect(isoToDisplayDateID("2026-12-11")).toBe("11/12/2026");
    expect(isoToDisplayDateID("")).toBe("");
    expect(isoToDisplayDateID(null)).toBe("");
  });

  it("mem-parsing ketikan DD/MM/YYYY valid dan menolak tanggal mustahil", () => {
    expect(parseDisplayDateID("01/12/2026")).toBe("2026-12-01");
    expect(parseDisplayDateID("5/1/2026")).toBe("2026-01-05");
    expect(parseDisplayDateID("11-12-2026")).toBe("2026-12-11");
    expect(parseDisplayDateID("2026-12-11")).toBe("2026-12-11");
    expect(parseDisplayDateID("31/02/2026")).toBeNull();
    expect(parseDisplayDateID("32/12/2026")).toBeNull();
    expect(parseDisplayDateID("abc")).toBeNull();
    expect(parseDisplayDateID("")).toBe("");
  });

  it("membatasi tanggal sesuai rentang min dan max", () => {
    expect(clampIsoDate("2026-11-30", "2026-12-01", "2026-12-13")).toBe("2026-12-01");
    expect(clampIsoDate("2026-12-20", "2026-12-01", "2026-12-13")).toBe("2026-12-13");
    expect(clampIsoDate("2026-12-05", "2026-12-01", "2026-12-13")).toBe("2026-12-05");
  });

  it("merender input teks menampilkan DD/MM/YYYY tanpa input type=date tersembunyi h-0 w-0 yang melompat ke kiri", () => {
    const html = renderToStaticMarkup(
      createElement(DateInputID, {
        value: "2026-12-01",
        onChange: () => {},
        "aria-label": "Tanggal mulai",
      }),
    );
    expect(html).toContain('value="01/12/2026"');
    expect(html).not.toContain('value="12/01/2026"');
    expect(html).toContain('placeholder="DD/MM/YYYY"');
    expect(html).not.toContain('type="date"');
    expect(html).not.toContain("h-0 w-0");
    expect(html).toContain('aria-haspopup="dialog"');
  });

  it("memposisikan popover kalender tepat di bawah input dan menjaganya tetap di dalam viewport (tidak melompat ke kiri 0,0)", () => {
    // Kasus normal di tengah layar (mis. bar periode Dashboard Direksi / /data-sheets)
    const mid = computePopoverPosition(
      { top: 210, bottom: 254, left: 480, right: 640 },
      { width: 1440, height: 900 },
    );
    expect(mid.placement).toBe("bottom");
    expect(mid.left).toBe(480);
    expect(mid.top).toBe(260);

    // Kasus dekat tepi kanan viewport: digeser secukupnya agar tidak terpotong, bukan ke kiri layar
    const rightEdge = computePopoverPosition(
      { top: 210, bottom: 254, left: 1280, right: 1420 },
      { width: 1440, height: 900 },
      { width: 296, height: 344 },
    );
    expect(rightEdge.placement).toBe("bottom");
    expect(rightEdge.left).toBe(1440 - 296 - 8);
    expect(rightEdge.left).toBeGreaterThan(1000);

    // Kasus dekat tepi bawah viewport: otomatis membalik ke atas input
    const bottomEdge = computePopoverPosition(
      { top: 760, bottom: 804, left: 320, right: 480 },
      { width: 1440, height: 900 },
      { width: 296, height: 344 },
    );
    expect(bottomEdge.placement).toBe("top");
    expect(bottomEdge.top).toBe(760 - 6 - 344);
    expect(bottomEdge.left).toBe(320);

    // Kasus layar ponsel sempit (360px): tetap rapi dengan margin 8px dari tepi
    const mobile = computePopoverPosition(
      { top: 180, bottom: 224, left: 20, right: 180 },
      { width: 360, height: 740 },
      { width: 296, height: 344 },
    );
    expect(mobile.left).toBe(20);
    expect(mobile.top).toBe(230);
  });

  it("membangun kisi kalender 42 sel (Senin–Minggu) dengan pembatasan min/max yang akurat termasuk tahun kabisat", () => {
    const dec2026 = buildCalendarGrid(2026, 12, "2026-12-05", "2026-12-17");
    expect(dec2026).toHaveLength(42);
    // 1 Desember 2026 adalah hari Selasa -> sel[0] adalah Senin 30/11/2026, sel[1] adalah Selasa 01/12/2026
    expect(dec2026[0]).toEqual({ iso: "2026-11-30", day: 30, inMonth: false, disabled: true });
    expect(dec2026[1]).toEqual({ iso: "2026-12-01", day: 1, inMonth: true, disabled: true });
    expect(dec2026[5]).toEqual({ iso: "2026-12-05", day: 5, inMonth: true, disabled: false });
    expect(dec2026[17]).toEqual({ iso: "2026-12-17", day: 17, inMonth: true, disabled: false });
    expect(dec2026[18]).toEqual({ iso: "2026-12-18", day: 18, inMonth: true, disabled: true });

    // Tahun kabisat Feb 2024 memiliki 29 Februari
    const feb2024 = buildCalendarGrid(2024, 2);
    expect(feb2024.some((c) => c.iso === "2024-02-29" && c.inMonth && !c.disabled)).toBe(true);
    // Tahun non-kabisat Feb 2026 tidak memiliki 29 Februari
    const feb2026 = buildCalendarGrid(2026, 2);
    expect(feb2026.some((c) => c.iso === "2026-02-29")).toBe(false);
  });

  it("mendeteksi kotak input yang tergulir keluar viewport agar popover ditutup alih-alih menempel di tepi layar", () => {
    const vp = { width: 1440, height: 900 };
    expect(isAnchorVisibleInViewport({ top: 100, bottom: 144, left: 300, right: 460 }, vp)).toBe(true);
    expect(isAnchorVisibleInViewport({ top: -120, bottom: -76, left: 300, right: 460 }, vp)).toBe(false);
    expect(isAnchorVisibleInViewport({ top: 920, bottom: 964, left: 300, right: 460 }, vp)).toBe(false);
    expect(isAnchorVisibleInViewport({ top: 100, bottom: 144, left: -200, right: -10 }, vp)).toBe(false);
    expect(isAnchorVisibleInViewport({ top: 100, bottom: 144, left: 1500, right: 1660 }, vp)).toBe(false);
  });
});
