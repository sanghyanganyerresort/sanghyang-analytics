"use client";

import { useActionState } from "react";
import { changeOwnPassword } from "@/lib/actions/password";
import { MIN_NEW_PASSWORD_LENGTH } from "@/lib/auth/password-change";

const INPUT =
  "h-11 w-full rounded-lg border border-slate-300 px-3 text-base outline-none focus:border-navy-600 focus:ring-2 focus:ring-navy-100";

export function PasswordForm() {
  const [state, action, saving] = useActionState(changeOwnPassword, undefined);
  return (
    <form action={action} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="space-y-1.5">
        <label htmlFor="password" className="block text-base font-semibold text-slate-800">
          Kata sandi baru
        </label>
        <input id="password" name="password" type="password" autoComplete="new-password" required minLength={MIN_NEW_PASSWORD_LENGTH} className={INPUT} />
        <p className="text-sm text-slate-600">Minimal {MIN_NEW_PASSWORD_LENGTH} karakter.</p>
      </div>
      <div className="space-y-1.5">
        <label htmlFor="confirmPassword" className="block text-base font-semibold text-slate-800">
          Ulangi kata sandi baru
        </label>
        <input
          id="confirmPassword"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={MIN_NEW_PASSWORD_LENGTH}
          className={INPUT}
        />
      </div>
      {state?.error && (
        <p role="alert" className="text-base font-medium text-red-700">
          {state.error}
        </p>
      )}
      {state?.ok && (
        <p role="status" className="text-base font-medium text-emerald-700">
          {state.ok}
        </p>
      )}
      <button
        type="submit"
        disabled={saving}
        className="inline-flex min-h-11 items-center rounded-lg bg-navy-800 px-5 text-base font-semibold text-white hover:bg-navy-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300 disabled:opacity-50"
      >
        {saving ? "Menyimpan..." : "Simpan"}
      </button>
    </form>
  );
}
