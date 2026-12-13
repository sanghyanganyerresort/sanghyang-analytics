import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { clampIsoDate, DateInputID, isoToDisplayDateID, parseDisplayDateID } from "./date-input-id";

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

  it("merender input teks menampilkan DD/MM/YYYY bukan MM/DD/YYYY", () => {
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
  });
});
