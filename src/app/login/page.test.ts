import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: () => {}, replace: () => {} }) }));
vi.mock("@/lib/actions/auth", () => ({ signIn: async () => undefined }));
// next/font is compiled by Next at build time; outside Next the loader module is empty.
vi.mock("./fonts", () => ({ loginFontVariables: "" }));

import LoginPage, { metadata } from "./page";

const TAGLINE = "Ruang kerja analitik untuk operasional resort, pemasaran, dan riset pasar Sanghyang.";

async function renderLogin() {
  return renderToStaticMarkup(await LoginPage());
}

describe("halaman login Sanghyang Analytics", () => {
  it("menampilkan nama aplikasi dan tagline baru, tanpa teks tampilan lama", async () => {
    const html = await renderLogin();

    expect(html).toContain(TAGLINE);
    expect(html).toContain("Sanghyang</span> <span");
    expect(html).toContain("Masuk");
    expect(html).not.toContain("Berita, kompetitor, harga");
    expect(html).not.toContain("Revenue, Pembelian, Inventory");
    expect(html).not.toContain("—");
  });

  it("memakai nama aplikasi dan tagline di metadata halaman", () => {
    expect(metadata.title).toBe("Sanghyang Analytics");
    expect(metadata.description).toBe(TAGLINE);
  });

  it("memakai kolom ketik username tanpa dropdown daftar akun", async () => {
    const html = await renderLogin();

    expect(html).not.toContain("<select");
    expect(html).not.toContain("<option");
    expect(html).toMatch(/<input[^>]*id="username"[^>]*type="text"[^>]*name="username"/);
    expect(html).toContain(">Username<");
    expect(html).toContain("Masukkan username dan password Anda.");
  });
});
