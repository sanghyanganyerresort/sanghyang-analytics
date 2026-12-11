"use server";

import { currentUser } from "@/lib/auth/role";
import {
  PASSWORD_CHANGED_MESSAGE,
  PASSWORD_SESSION_ENDED_MESSAGE,
  passwordUpdateErrorMessage,
  validateNewPassword,
  type PasswordChangeState,
} from "@/lib/auth/password-change";
import { createClient } from "@/lib/supabase/server";

/**
 * Ganti kata sandi akun yang sedang masuk. Hanya memakai klien sesi pemakai (`auth.updateUser`), tidak pernah klien admin,
 * jadi tidak ada jalan mengubah kata sandi akun lain lewat aksi ini. Terbuka untuk semua akun termasuk GM dan Direksi
 * (pemilik, 11 Des 2026): mengganti kata sandi sendiri tidak mengubah data hotel.
 */
export async function changeOwnPassword(_prev: PasswordChangeState, formData: FormData): Promise<PasswordChangeState> {
  const me = await currentUser();
  if (!me) return { error: PASSWORD_SESSION_ENDED_MESSAGE };

  const password = String(formData.get("password") ?? "");
  const confirmation = String(formData.get("confirmPassword") ?? "");
  const invalid = validateNewPassword(password, confirmation);
  if (invalid) return { error: invalid };

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    // Kode saja, tanpa kata sandi atau token, supaya kegagalan tetap bisa dilacak di log.
    console.warn(`[auth] ganti kata sandi gagal: status=${error.status ?? "?"} code=${error.code ?? "unknown"}`);
    return { error: passwordUpdateErrorMessage(error.code) };
  }
  return { ok: PASSWORD_CHANGED_MESSAGE };
}
