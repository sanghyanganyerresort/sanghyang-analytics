"use server";

import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { revalidatePath, revalidateTag } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { canAccessSettings, isReadOnlyUser } from "@/lib/auth/capabilities";
import { assertValidPasswordEscrowConfig, upsertUserPasswordEscrow } from "@/lib/auth/password-escrow";
import { currentUser } from "@/lib/auth/role";
import { emailToUsername, isAppAccount, isReservedUsername, usernameToEmail } from "@/lib/auth/username";
import { LOGIN_USERS_TAG } from "@/lib/auth/login-users";
import { CACHE_TAGS } from "@/lib/cache/tags";

export type UserActionState = { error?: string; ok?: string } | undefined;

/** GoTrue has no permanent ban, so "disabled" is a ban far past any useful date. */
const BAN_FOREVER = "876000h";
const MIN_PASSWORD = 6;

/**
 * Every action re-checks the role. Gating only the page would leave the actions
 * callable directly by any signed-in user, which is the whole attack.
 */
const READ_ONLY_FORBIDDEN_MESSAGE =
  "Akun ini hanya memiliki akses baca (read-only) dan tidak dapat melakukan perubahan.";

async function adminOnly() {
  const me = await currentUser();
  if (me && isReadOnlyUser(me.username)) return { me: null, denied: { error: READ_ONLY_FORBIDDEN_MESSAGE } };
  if (me?.role !== "admin" || !canAccessSettings(me.username)) return { me: null, denied: { error: "Hanya admin yang boleh mengelola user." } };
  return { me, denied: null };
}

function readPassword(formData: FormData): string | null {
  const password = String(formData.get("password") ?? "");
  return password.length >= MIN_PASSWORD ? password : null;
}

function validatePasswordEscrowBeforeMutation(): UserActionState | null {
  try {
    assertValidPasswordEscrowConfig();
    return null;
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Konfigurasi PASSWORD_ESCROW_KEY tidak valid." };
  }
}

export async function createUser(_prev: UserActionState, formData: FormData): Promise<UserActionState> {
  const { me, denied } = await adminOnly();
  if (denied || !me) return denied ?? { error: "Hanya admin yang boleh mengelola user." };

  const username = String(formData.get("username") ?? "").trim().toLowerCase();
  if (!username) return { error: "Username wajib diisi." };
  // The username becomes the local part of an email address, so anything that
  // would produce an invalid one has to be rejected here rather than by GoTrue.
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(username)) {
    return { error: "Username hanya boleh huruf, angka, titik, garis bawah, dan strip." };
  }
  if (isReservedUsername(username)) {
    return { error: `Username "${username}" sudah dipakai atau merupakan alias akun yang sudah terdaftar.` };
  }
  const password = readPassword(formData);
  if (!password) return { error: `Password minimal ${MIN_PASSWORD} karakter.` };

  const escrowErr = validatePasswordEscrowBeforeMutation();
  if (escrowErr) return escrowErr;

  const targetEmail = usernameToEmail(username);
  const admin = createAdminClient();

  const { data: listed, error: listErr } = await admin.auth.admin.listUsers({ perPage: 1000 });
  if (listErr) {
    console.error("List users before create failed", { username, error: listErr.message });
    return { error: `Gagal memeriksa daftar user: ${listErr.message}` };
  }
  const duplicateExists = (listed?.users ?? []).some((u) => {
    const existingEmail = u.email?.trim().toLowerCase();
    if (!existingEmail) return false;
    return existingEmail === targetEmail || (isAppAccount(existingEmail) && emailToUsername(existingEmail) === username);
  });
  if (duplicateExists) {
    return { error: `Username "${username}" sudah dipakai.` };
  }

  const { data: created, error } = await admin.auth.admin.createUser({
    email: targetEmail,
    password,
    email_confirm: true, // no mailbox exists behind sanghyang-analytics.local; never wait for a click
  });
  if (error) {
    console.error("Create user failed", { username, error: error.message });
    const taken = /already|registered|exists/i.test(error.message);
    return { error: taken ? `Username "${username}" sudah dipakai.` : `User tidak dapat dibuat: ${error.message}` };
  }

  if (created?.user?.id) {
    try {
      await upsertUserPasswordEscrow(admin, {
        userId: created.user.id,
        username,
        plaintext: password,
        updatedBy: me.username,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("Create user escrow save failed", { userId: created.user.id, username, error: msg });
      revalidatePath("/pengaturan");
      revalidateTag(LOGIN_USERS_TAG, { expire: 0 });
      if (me.propertyId) revalidateTag(CACHE_TAGS.userProfiles(me.propertyId), { expire: 0 });
      return { error: `User "${username}" dibuat, tetapi arsip sandi terenkripsi gagal disimpan: ${msg}` };
    }
  }

  revalidatePath("/pengaturan");
  revalidateTag(LOGIN_USERS_TAG, { expire: 0 });
  if (me.propertyId) revalidateTag(CACHE_TAGS.userProfiles(me.propertyId), { expire: 0 });
  return { ok: `User "${username}" dibuat. Profil dan property-nya menyusul otomatis.` };
}

export async function resetPassword(_prev: UserActionState, formData: FormData): Promise<UserActionState> {
  const { me, denied } = await adminOnly();
  if (denied || !me) return denied ?? { error: "Hanya admin yang boleh mengelola user." };

  const userId = String(formData.get("userId") ?? "").trim();
  const password = readPassword(formData);
  if (!userId) return { error: "User tidak dikenal." };
  if (!password) return { error: `Password minimal ${MIN_PASSWORD} karakter.` };

  const escrowErr = validatePasswordEscrowBeforeMutation();
  if (escrowErr) return escrowErr;

  const admin = createAdminClient();
  const { data: targetData, error: targetErr } = await admin.auth.admin.getUserById(userId);
  if (targetErr || !targetData?.user) {
    return { error: "User tidak ditemukan." };
  }
  const targetEmail = targetData.user.email?.trim().toLowerCase() ?? "";
  if (!targetEmail || !isAppAccount(targetEmail)) {
    return { error: "Akun ini bukan akun Sanghyang Analytics dan tidak dapat dikelola dari sini." };
  }

  const { error } = await admin.auth.admin.updateUserById(userId, { password });
  if (error) {
    console.error("Reset password failed", { userId, error: error.message });
    return { error: `Password tidak dapat diubah: ${error.message}` };
  }

  const targetUsername = emailToUsername(targetEmail);
  try {
    await upsertUserPasswordEscrow(admin, {
      userId,
      username: targetUsername,
      plaintext: password,
      updatedBy: me.username,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("Reset password escrow save failed", { userId, error: msg });
    return { error: `Password berhasil diubah, tetapi arsip sandi terenkripsi gagal disimpan: ${msg}` };
  }

  revalidatePath("/pengaturan");
  revalidateTag(LOGIN_USERS_TAG, { expire: 0 });
  return { ok: "Password berhasil diubah." };
}

/**
 * Mengubah password akun yang sedang login (terbuka untuk seluruh akun aktif, termasuk GM, Direksi, dan Devita).
 * Identitas diambil murni dari sesi aktif `currentUser()` (tidak pernah membaca `userId` dari formData)
 * untuk mencegah IDOR, memverifikasi password lama lewat klien stateless tanpa menyentuh cookie sesi,
 * lalu menyimpan sandi baru terenkripsi AES-256-GCM ke `public.user_password_escrow`.
 */
export async function changeOwnPassword(_prev: UserActionState, formData: FormData): Promise<UserActionState> {
  const me = await currentUser();
  if (!me?.id || !me.username?.trim()) {
    return { error: "Sesi login tidak valid. Silakan login ulang." };
  }

  const currentPassword = String(formData.get("currentPassword") ?? "");
  const newPassword = String(formData.get("newPassword") ?? "");
  const confirmPassword = String(formData.get("confirmPassword") ?? "");

  if (!currentPassword) return { error: "Password saat ini wajib diisi." };
  if (newPassword.length < MIN_PASSWORD) {
    return { error: `Password baru minimal ${MIN_PASSWORD} karakter.` };
  }
  if (newPassword !== confirmPassword) {
    return { error: "Konfirmasi password baru tidak cocok." };
  }
  if (newPassword === currentPassword) {
    return { error: "Password baru tidak boleh sama dengan password saat ini." };
  }

  const escrowErr = validatePasswordEscrowBeforeMutation();
  if (escrowErr) return escrowErr;

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const supabasePublishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!supabaseUrl || !supabasePublishableKey) {
    return { error: "Konfigurasi autentikasi belum lengkap." };
  }

  const canonicalEmail = usernameToEmail(me.username);
  if (!isAppAccount(canonicalEmail)) {
    return { error: "Akun ini bukan akun Sanghyang Analytics dan tidak dapat mengubah password di sini." };
  }
  const canonicalUsername = emailToUsername(canonicalEmail);

  const verifyClient = createSupabaseClient(supabaseUrl, supabasePublishableKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { error: verifyErr } = await verifyClient.auth.signInWithPassword({
    email: canonicalEmail,
    password: currentPassword,
  });
  if (verifyErr) {
    return { error: "Password saat ini tidak sesuai." };
  }

  const admin = createAdminClient();
  const { error: updateErr } = await admin.auth.admin.updateUserById(me.id, { password: newPassword });
  if (updateErr) {
    console.error("Change own password failed", { userId: me.id, error: updateErr.message });
    return { error: `Password tidak dapat diubah: ${updateErr.message}` };
  }

  try {
    await upsertUserPasswordEscrow(admin, {
      userId: me.id,
      username: canonicalUsername,
      plaintext: newPassword,
      updatedBy: canonicalUsername,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("Change own password escrow save failed", { userId: me.id, error: msg });
    return { error: `Password berhasil diubah, tetapi arsip sandi terenkripsi gagal disimpan: ${msg}` };
  }

  revalidatePath("/pengaturan");
  return { ok: "Password Anda berhasil diubah." };
}

export async function setUserActive(_prev: UserActionState, formData: FormData): Promise<UserActionState> {
  const { me, denied } = await adminOnly();
  if (denied || !me) return denied ?? { error: "Hanya admin yang boleh mengelola user." };

  const userId = String(formData.get("userId") ?? "").trim();
  const activate = formData.get("activate") === "1";
  if (!userId) return { error: "User tidak dikenal." };
  // Disabling yourself is how an admin locks the whole team out of Pengaturan.
  if (!activate && userId === me.id) return { error: "Tidak bisa menonaktifkan akun sendiri." };

  const admin = createAdminClient();
  const { data: targetData, error: targetErr } = await admin.auth.admin.getUserById(userId);
  if (targetErr || !targetData?.user) {
    return { error: "User tidak ditemukan." };
  }
  const targetEmail = targetData.user.email?.trim().toLowerCase() ?? "";
  if (!targetEmail || !isAppAccount(targetEmail)) {
    return { error: "Akun ini bukan akun Sanghyang Analytics dan tidak dapat dikelola dari sini." };
  }

  const { error } = await admin.auth.admin.updateUserById(userId, {
    ban_duration: activate ? "none" : BAN_FOREVER,
  });
  if (error) {
    console.error("Set user active failed", { userId, activate, error: error.message });
    return { error: `Status user tidak dapat diubah: ${error.message}` };
  }

  revalidatePath("/pengaturan");
  revalidateTag(LOGIN_USERS_TAG, { expire: 0 });
  if (me.propertyId) revalidateTag(CACHE_TAGS.userProfiles(me.propertyId), { expire: 0 });
  return { ok: activate ? "User diaktifkan kembali." : "User dinonaktifkan dan tidak bisa login lagi." };
}
