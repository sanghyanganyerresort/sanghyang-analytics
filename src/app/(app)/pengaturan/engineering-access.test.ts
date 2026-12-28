import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/actions/engineering", () => ({ setEngUserAccess: async () => ({ ok: true }) }));

import { formatDisplayUsername } from "@/lib/auth/capabilities";
import { EngineeringAccessSettings } from "./engineering-access";

const render = () =>
  renderToStaticMarkup(
    createElement(EngineeringAccessSettings, {
      users: [
        { username: "awi", role: "staff" },
        { username: "gm", role: "admin" },
        { username: "direksi", role: "admin" },
        { username: "amy", role: "admin" },
      ],
      rows: [
        { username: "awi", can_create_wo: true, can_engineer: false, can_view: false },
        { username: "direksi", can_create_wo: true, can_engineer: true, can_view: true },
        { username: "amy", can_create_wo: true, can_engineer: true, can_view: true },
      ],
    } as Parameters<typeof EngineeringAccessSettings>[0]),
  );

describe("EngineeringAccessSettings: centang can_create_wo kini berarti Lihat semua WO (pemilik, 10 Des 2026)", () => {
  it("memberi label Lihat semua WO dengan penjelasan bahwa semua akun kecuali GM, Direksi, Marketing, dan khusus Daily Inventory sudah bisa membuat WO", () => {
    const html = render();
    expect(html).toContain("Lihat semua WO");
    expect(html).toContain(
      "Semua akun kecuali GM, Direksi, akun khusus Marketing, dan akun khusus Daily Inventory sudah bisa membuat WO",
    );
    expect(html).toContain(`aria-label="Lihat semua WO untuk ${formatDisplayUsername("awi")}"`);
    expect(html).not.toMatch(/>Buat WO</);
    expect(html).not.toContain("Petugas input WO");
  });

  it("tetap mengunci GM sebagai Read-only (Lihat progres tercentang), Direksi sebagai Khusus Dashboard, dan amy sebagai Khusus Daily Inventory (semua kotak tidak tercentang)", () => {
    const html = render();
    const gmWriteLabel = `Lihat semua WO untuk ${formatDisplayUsername("gm")}`;
    const gmWriteBox = html.match(new RegExp(`<input[^>]*aria-label="${gmWriteLabel}"[^>]*>`))?.[0] ?? "";
    expect(gmWriteBox).not.toBe("");
    expect(gmWriteBox).toContain("disabled");
    expect(gmWriteBox).not.toContain("checked");

    const gmViewLabel = `Lihat progres untuk ${formatDisplayUsername("gm")}`;
    const gmViewBox = html.match(new RegExp(`<input[^>]*aria-label="${gmViewLabel}"[^>]*>`))?.[0] ?? "";
    expect(gmViewBox).toContain("disabled");
    expect(gmViewBox).toContain("checked");

    // Direksi (direksi): label "Khusus Dashboard" dan seluruh 3 kotak tidak tercentang serta terkunci
    expect(html).toContain("Khusus Dashboard");
    for (const col of ["Lihat semua WO", "Engineering", "Lihat progres"]) {
      const direksiLabel = `${col} untuk ${formatDisplayUsername("direksi")}`;
      const direksiBox = html.match(new RegExp(`<input[^>]*aria-label="${direksiLabel}"[^>]*>`))?.[0] ?? "";
      expect(direksiBox, direksiLabel).not.toBe("");
      expect(direksiBox, direksiLabel).toContain("disabled");
      expect(direksiBox, direksiLabel).not.toContain("checked");
    }

    // amy: label "Khusus Daily Inventory" dan seluruh 3 kotak tidak tercentang serta terkunci (meski role admin)
    expect(html).toContain("Khusus Daily Inventory");
    for (const col of ["Lihat semua WO", "Engineering", "Lihat progres"]) {
      const amyLabel = `${col} untuk ${formatDisplayUsername("amy")}`;
      const amyBox = html.match(new RegExp(`<input[^>]*aria-label="${amyLabel}"[^>]*>`))?.[0] ?? "";
      expect(amyBox, amyLabel).not.toBe("");
      expect(amyBox, amyLabel).toContain("disabled");
      expect(amyBox, amyLabel).not.toContain("checked");
    }
  });
});
