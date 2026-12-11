import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  user: null as null | { id: string; role: string; propertyId: string | null; propertyName: string | null; username: string },
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/auth/role", () => ({ currentUser: async () => auth.user }));
vi.mock("@/lib/actions/password", () => ({ changeOwnPassword: async () => undefined }));

import ChangePasswordPage from "./page";
import { PasswordForm } from "./password-form";

function find(node: ReactNode, match: (el: ReactElement) => boolean): ReactElement | null {
  if (!isValidElement(node)) return null;
  if (match(node)) return node;
  const children = (node.props as { children?: ReactNode }).children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const hit = find(child, match);
    if (hit) return hit;
  }
  return null;
}

describe("Ganti kata sandi", () => {
  beforeEach(() => {
    auth.user = null;
  });

  it("mengirim tamu ke halaman login", async () => {
    await expect(ChangePasswordPage()).rejects.toThrow("NEXT_REDIRECT:/login");
  });

  it("menampilkan formulir untuk akun mana pun, dengan nama tampilan akun itu", async () => {
    for (const [username, label] of [
      ["meli", "Meli Indriani"],
      ["gm", "GM"],
      ["fadil", "fadil"],
    ] as const) {
      auth.user = { id: `u-${username}`, role: "staff", propertyId: "prop-1", propertyName: null, username };
      const tree = await ChangePasswordPage();
      expect(find(tree, (el) => el.type === PasswordForm), username).not.toBeNull();
      expect(find(tree, (el) => el.type === "span" && (el.props as { children?: unknown }).children === label), username).not.toBeNull();
    }
  });

  it("hanya berisi dua kolom kata sandi baru dan tombol Simpan", () => {
    const html = renderToStaticMarkup(createElement(PasswordForm));
    expect(html).toContain("Kata sandi baru");
    expect(html).toContain("Ulangi kata sandi baru");
    expect(html).toContain(">Simpan<");
    expect(html.match(/<input/g)).toHaveLength(2);
    expect(html.match(/type="password"/g)).toHaveLength(2);
    expect(html.match(/autoComplete="new-password"|autocomplete="new-password"/g)).toHaveLength(2);
    expect(html).not.toMatch(/name="(userId|username|email)"/);
  });
});
