/**
 * Aturan "Ganti kata sandi" untuk akun yang sedang masuk. Modul biasa (bukan "use server") supaya bisa diuji langsung
 * dan dipakai oleh server action `changeOwnPassword`.
 */
export const MIN_NEW_PASSWORD_LENGTH = 6;
// GoTrue menolak kata sandi di atas 72 karakter (batas bcrypt); ditolak di sini dengan kalimat yang jelas.
export const MAX_NEW_PASSWORD_LENGTH = 72;

export type PasswordChangeState = { ok?: string; error?: string } | undefined;

export const PASSWORD_CHANGED_MESSAGE = "Kata sandi berhasil diganti. Pakai kata sandi baru saat login berikutnya.";
export const PASSWORD_SESSION_ENDED_MESSAGE = "Sesi login sudah berakhir. Silakan login ulang, lalu coba lagi.";

/** Mengembalikan kalimat galat untuk pemakai, atau null bila kata sandi baru boleh dipakai. */
export function validateNewPassword(password: string, confirmation: string): string | null {
  if (!password) return "Isi kata sandi baru.";
  if (password.length < MIN_NEW_PASSWORD_LENGTH) return `Kata sandi baru minimal ${MIN_NEW_PASSWORD_LENGTH} karakter.`;
  if (password.length > MAX_NEW_PASSWORD_LENGTH) return `Kata sandi baru paling panjang ${MAX_NEW_PASSWORD_LENGTH} karakter.`;
  if (password !== confirmation) return "Kedua kata sandi tidak sama. Ketik ulang dengan teliti.";
  return null;
}

/** Menerjemahkan kode galat Supabase Auth menjadi kalimat sehari-hari. */
export function passwordUpdateErrorMessage(code: string | undefined): string {
  switch (code) {
    case "same_password":
      return "Kata sandi baru harus berbeda dari kata sandi yang sekarang.";
    case "weak_password":
      return "Kata sandi baru terlalu mudah ditebak. Pakai gabungan huruf dan angka yang lebih panjang.";
    case "reauthentication_needed":
    case "reauth_nonce_missing":
      return "Demi keamanan, keluar lalu login ulang, kemudian ganti kata sandi lagi.";
    case "session_not_found":
    case "session_expired":
    case "refresh_token_not_found":
    case "bad_jwt":
    case "no_authorization":
      return PASSWORD_SESSION_ENDED_MESSAGE;
    case "over_request_rate_limit":
      return "Terlalu sering mencoba. Tunggu beberapa menit, lalu coba lagi.";
    default:
      return "Kata sandi belum bisa diganti. Coba lagi beberapa saat lagi.";
  }
}
