"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { Eye, EyeOff, KeyRound } from "lucide-react";
import { changeOwnPassword } from "@/lib/actions/users";
import { formatDisplayUsername } from "@/lib/auth/capabilities";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-slate-300 bg-white pl-3.5 pr-11 text-base text-slate-900 outline-none focus:border-navy-600 focus:ring-2 focus:ring-navy-100";

function PasswordInput({
  id,
  name,
  label,
  autoComplete,
  minLength,
  hint,
}: {
  id: string;
  name: string;
  label: string;
  autoComplete: string;
  minLength?: number;
  hint?: string;
}) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-base font-semibold text-slate-800">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          name={name}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          minLength={minLength}
          required
          className={INPUT_CLASS}
        />
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          aria-label={visible ? `Sembunyikan ${label.toLowerCase()}` : `Tampilkan ${label.toLowerCase()}`}
          className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300"
        >
          {visible ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
        </button>
      </div>
      {hint && <p className="text-sm text-slate-500">{hint}</p>}
    </div>
  );
}

export function ChangeOwnPassword({ username }: { username: string }) {
  const displayName = formatDisplayUsername(username);
  const [state, action, pending] = useActionState(changeOwnPassword, undefined);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) {
      formRef.current?.reset();
    }
  }, [state]);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-navy-900/5 text-navy-800">
          <KeyRound className="h-5 w-5" aria-hidden />
        </div>
        <div>
          <h2 className="text-xl font-bold text-slate-900">Ubah Password Akun</h2>
          <p className="mt-1 text-base text-slate-600">
            Perbarui password login untuk akun <span className="font-semibold text-slate-900">{displayName}</span>.
          </p>
        </div>
      </div>

      <form ref={formRef} action={action} className="mt-5 max-w-md space-y-4">
        <PasswordInput
          id="own-current-password"
          name="currentPassword"
          label="Password Saat Ini"
          autoComplete="current-password"
        />
        <PasswordInput
          id="own-new-password"
          name="newPassword"
          label="Password Baru"
          autoComplete="new-password"
          minLength={6}
          hint="Minimal 6 karakter dan berbeda dari password saat ini."
        />
        <PasswordInput
          id="own-confirm-password"
          name="confirmPassword"
          label="Konfirmasi Password Baru"
          autoComplete="new-password"
          minLength={6}
        />

        <p className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-sm leading-relaxed text-amber-950">
          Gunakan password khusus untuk aplikasi Sanghyang Analytics. Jangan gunakan password yang sama dengan email pribadi, perbankan, atau layanan penting lainnya.
        </p>

        {state?.error && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-base font-medium text-red-700">
            {state.error}
          </p>
        )}
        {state?.ok && (
          <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-base font-medium text-emerald-800">
            {state.ok}
          </p>
        )}

        <button
          type="submit"
          disabled={pending}
          className="inline-flex min-h-11 items-center justify-center rounded-lg bg-navy-800 px-5 text-base font-semibold text-white hover:bg-navy-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300 disabled:opacity-50"
        >
          {pending ? "Menyimpan..." : "Simpan Password Baru"}
        </button>
      </form>
    </section>
  );
}
