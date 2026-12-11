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
      ],
      rows: [{ username: "awi", can_create_wo: true, can_engineer: false, can_view: false }],
    } as Parameters<typeof EngineeringAccessSettings>[0]),
  );

describe("EngineeringAccessSettings: centang can_create_wo kini berarti Lihat semua WO (pemilik, 10 Des 2026)", () => {
  it("memberi label Lihat semua WO dengan penjelasan bahwa semua akun kecuali GM dan Direksi sudah bisa membuat WO", () => {
    const html = render();
    expect(html).toContain("Lihat semua WO");
    expect(html).toContain("Semua akun kecuali GM, Direksi, dan akun khusus Marketing sudah bisa membuat WO");
    expect(html).toContain(`aria-label="Lihat semua WO untuk ${formatDisplayUsername("awi")}"`);
    expect(html).not.toMatch(/>Buat WO</);
    expect(html).not.toContain("Petugas input WO");
  });

  it("tetap mengunci kotak itu untuk akun read-only", () => {
    const html = render();
    const gmLabel = `Lihat semua WO untuk ${formatDisplayUsername("gm")}`;
    const gmBox = html.match(new RegExp(`<input[^>]*aria-label="${gmLabel}"[^>]*>`))?.[0] ?? "";
    expect(gmBox).not.toBe("");
    expect(gmBox).toContain("disabled");
    expect(gmBox).not.toContain("checked");
  });
});
