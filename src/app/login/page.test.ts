import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const users = vi.hoisted(() => ({ list: [] as string[], fail: false }));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: () => {}, replace: () => {} }) }));
vi.mock("@/lib/actions/auth", () => ({ signIn: async () => undefined }));
vi.mock("@/lib/auth/login-users", () => ({
  getLoginUsernames: async () => {
    if (users.fail) throw new Error("offline");
    return users.list;
  },
}));
// next/font is compiled by Next at build time; outside Next the loader module is empty.
vi.mock("./fonts", () => ({ loginFontVariables: "" }));

import LoginPage, { metadata } from "./page";

const TAGLINE = "A comprehensive analytics workspace for resort operations, marketing and market intelligence.";

async function renderLogin() {
  return renderToStaticMarkup(await LoginPage());
}

describe("halaman login Sanghyang Analytics", () => {
  beforeEach(() => {
    users.list = ["andi", "budi"];
    users.fail = false;
  });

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

  it("menawarkan dropdown nama pengguna saat daftar terbaca", async () => {
    const html = await renderLogin();

    expect(html).toMatch(/<select[^>]*id="username"/);
    expect(html).toContain('<option value="andi">andi</option>');
    expect(html).toContain('<option value="budi">budi</option>');
  });

  it("menampilkan label GM dan Direksi pada dropdown dengan value asli lowercase", async () => {
    users.list = ["awi", "gm", "owner"];
    const html = await renderLogin();

    expect(html).toContain('<option value="awi">awi</option>');
    expect(html).toContain('<option value="gm">GM</option>');
    expect(html).toContain('<option value="owner">Direksi</option>');
  });

  it("tidak menduplikasi LOCAL_DEV_AUTH_USER saat beda kapitalisasi dengan daftar user dari Supabase", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDevUser = process.env.LOCAL_DEV_AUTH_USER;
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    process.env.LOCAL_DEV_AUTH_USER = "Demon";
    users.list = ["awi", "demon", "gm"];
    try {
      const html = await renderLogin();
      const demonMatches = html.match(/<option[^>]*value="demon"|<option[^>]*value="Demon"/g) ?? [];
      expect(demonMatches).toHaveLength(1);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
      if (prevDevUser === undefined) delete process.env.LOCAL_DEV_AUTH_USER;
      else process.env.LOCAL_DEV_AUTH_USER = prevDevUser;
    }
  });

  it("kembali ke kolom ketik username bila daftar gagal dimuat", async () => {
    users.fail = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const html = await renderLogin();

    expect(html).not.toContain("<select");
    expect(html).toMatch(/<input[^>]*id="username"[^>]*type="text"/);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
