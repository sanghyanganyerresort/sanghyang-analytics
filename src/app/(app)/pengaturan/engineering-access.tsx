"use client";

import { useState, useTransition } from "react";
import { setEngUserAccess, type EngActionResult } from "@/lib/actions/engineering";
import {
  formatDisplayUsername,
  isDashboardOnlyUser,
  isReadOnlyUser,
  isStrictDataSheetsOnlyUser,
} from "@/lib/auth/capabilities";
import type { EngAccessRow } from "@/lib/engineering/queries";

type Flags = { canCreateWo: boolean; canEngineer: boolean; canView: boolean };

const COLUMNS: { key: keyof Flags; label: string; hint: string }[] = [
  // Sejak 10 Des 2026 semua akun kecuali GM dan Direksi bisa membuat WO, jadi centang can_create_wo hanya membuka
  // daftar semua WO (hak lihat), bukan hak membuat WO.
  { key: "canCreateWo", label: "Lihat semua WO", hint: "Semua akun kecuali GM, Direksi, akun khusus Marketing, dan akun khusus Daily Inventory sudah bisa membuat WO" },
  { key: "canEngineer", label: "Engineering", hint: "Terima WO, pakai stok, MR, RAB, SPK, BAPP" },
  { key: "canView", label: "Lihat progres", hint: "Misalnya GM" },
];

function AccessRow({ username, initial, isAdmin }: { username: string; initial: Flags; isAdmin: boolean }) {
  const displayName = formatDisplayUsername(username);
  const isDashboardOnly = isDashboardOnlyUser(username);
  const isStrictDataSheetsOnly = isStrictDataSheetsOnlyUser(username);
  const noEngineeringAccess = isDashboardOnly || isStrictDataSheetsOnly;
  const isReadOnly = isReadOnlyUser(username);
  const effectiveAdmin = isAdmin && !isReadOnly && !noEngineeringAccess;
  const effective = (f: Flags): Flags => ({ ...f, canView: effectiveAdmin || f.canView || f.canCreateWo || f.canEngineer });
  // Simpan pilihan eksplisit canView terpisah dari implied agar batal mencentang Lihat semua WO/Engineering tidak meninggalkan Lihat progres menyala.
  const [flags, setFlags] = useState<Flags>(() => ({
    canCreateWo: initial.canCreateWo,
    canEngineer: initial.canEngineer,
    canView: initial.canView && !initial.canCreateWo && !initial.canEngineer,
  }));
  const [saved, setSaved] = useState<Flags>(() => effective(initial));
  const [result, setResult] = useState<EngActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const viewImplied = flags.canCreateWo || flags.canEngineer;
  const currentEffective = effective(flags);
  const dirty = COLUMNS.some((c) => currentEffective[c.key] !== saved[c.key]);

  return (
    <tr className="border-b border-slate-100 last:border-0">
      <td className="px-3 py-2.5 font-medium text-slate-900">
        {displayName}
        {isDashboardOnly ? (
          <span className="ml-2 text-sm font-normal text-slate-500">Khusus Dashboard</span>
        ) : isStrictDataSheetsOnly ? (
          <span className="ml-2 text-sm font-normal text-slate-500">Khusus Daily Inventory</span>
        ) : isReadOnly ? (
          <span className="ml-2 text-sm font-normal text-slate-500">Read-only (Lihat progres)</span>
        ) : effectiveAdmin ? (
          <span className="ml-2 text-sm font-normal text-slate-500">(admin, selalu bisa melihat)</span>
        ) : null}
      </td>
      {COLUMNS.map((c) => {
        const implied = !isReadOnly && c.key === "canView" && viewImplied;
        const lockedWrite = isReadOnly && (c.key === "canCreateWo" || c.key === "canEngineer");
        const lockedReadOnlyView = isReadOnly && !noEngineeringAccess && c.key === "canView";
        // Admins always see progress, but Engineering steps follow these boxes like any account (owner, 7 Dec 2026).
        const adminView = effectiveAdmin && c.key === "canView";
        const checked = noEngineeringAccess
          ? false
          : isReadOnly
            ? c.key === "canView"
            : adminView || currentEffective[c.key];
        const disabled = noEngineeringAccess || isReadOnly || adminView || pending || implied;
        const title = isDashboardOnly
          ? "Akun khusus Dashboard tidak memiliki akses Engineering"
          : isStrictDataSheetsOnly
            ? "Akun khusus Daily Inventory tidak memiliki akses Engineering"
            : lockedWrite
            ? "Akun read-only tidak dapat diberi hak tulis"
            : lockedReadOnlyView
              ? "Otomatis aktif untuk akun read-only"
              : implied
                ? "Otomatis aktif karena akun bisa melihat semua WO atau punya hak Engineering"
                : undefined;
        return (
          <td key={c.key} className="px-3 py-2.5 text-center">
            <input
              type="checkbox"
              aria-label={`${c.label} untuk ${displayName}`}
              title={title}
              checked={checked}
              disabled={disabled}
              onChange={(e) => {
                setResult(null);
                setFlags((f) => ({ ...f, [c.key]: e.target.checked }));
              }}
              className="h-5 w-5 accent-navy-800"
            />
          </td>
        );
      })}
      <td className="px-3 py-2.5">
        {!isReadOnly && !noEngineeringAccess && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!dirty || pending}
              onClick={() =>
                startTransition(async () => {
                  const payload = effective(flags);
                  const res = await setEngUserAccess({ username, ...payload });
                  setResult(res);
                  if (res.ok) {
                    setSaved(payload);
                  }
                })
              }
              className="h-9 rounded-lg border border-slate-300 px-3 text-base font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
            >
              {pending ? "Menyimpan..." : "Simpan"}
            </button>
            {result && <span className={result.ok ? "text-sm text-emerald-700" : "text-sm text-red-700"}>{result.ok ? "Tersimpan" : result.error}</span>}
          </div>
        )}
      </td>
    </tr>
  );
}

export function EngineeringAccessSettings({
  users,
  rows,
}: {
  users: { username: string; role: string }[];
  rows: EngAccessRow[];
}) {
  const byName = new Map(rows.map((r) => [r.username, r]));
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-xl font-semibold text-slate-900">Hak akses Engineering</h2>
      <p className="mt-1 text-base text-slate-600">Semua akun kecuali GM, Direksi, akun khusus Marketing, dan akun khusus Daily Inventory sudah bisa membuat WO dan melihat WO buatannya sendiri. Di sini Anda mengatur siapa yang boleh melihat semua WO, mengerjakan langkah Engineering, atau hanya melihat progres.</p>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-base">
          <thead>
            <tr className="border-b border-slate-200 text-sm text-slate-600">
              <th className="px-3 py-2 font-semibold">Pengguna</th>
              {COLUMNS.map((c) => (
                <th key={c.key} className="px-3 py-2 text-center font-semibold">
                  {c.label}
                  <span className="block text-xs font-normal text-slate-500">{c.hint}</span>
                </th>
              ))}
              <th className="px-3 py-2">
                <span className="sr-only">Simpan</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const r = byName.get(u.username);
              return (
                <AccessRow
                  key={u.username}
                  username={u.username}
                  isAdmin={u.role === "admin"}
                  initial={{ canCreateWo: r?.can_create_wo ?? false, canEngineer: r?.can_engineer ?? false, canView: r?.can_view ?? false }}
                />
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
