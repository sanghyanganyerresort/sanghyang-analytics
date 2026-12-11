import { redirect } from "next/navigation";
import { SetupNeeded } from "@/components/setup-needed";
import { formatDisplayUsername } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { PasswordForm } from "./password-form";

export const metadata = { title: "Ganti kata sandi" };

/** Pengaturan untuk semua akun: hanya ganti kata sandi akun yang sedang masuk (pemilik, 11 Des 2026). */
export default async function ChangePasswordPage() {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (!me) redirect("/login");

  return (
    <div className="w-full max-w-xl space-y-5">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900 md:text-4xl">Ganti kata sandi</h1>
        <p className="mt-2 text-lg text-slate-600">
          Akun: <span className="font-semibold text-slate-900">{formatDisplayUsername(me.username)}</span>
        </p>
      </div>
      <PasswordForm />
    </div>
  );
}
