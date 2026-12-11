import Link from "next/link";
import { ArrowLeft, Check } from "lucide-react";
import { requesterStepsFor, stepsFor, type JobKind, type JobStatus } from "@/lib/engineering/model";
import { cn } from "@/lib/utils";

/** Tanda jenis dokumen; WO dan RAB dibedakan warna supaya daftar campuran tetap terbaca sekilas. */
export function KindTag({ kind }: { kind: JobKind }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center rounded-md px-2 text-xs font-bold tracking-wide",
        kind === "wo" ? "bg-navy-900 text-white" : "bg-amber-100 text-amber-900",
      )}
    >
      {kind === "wo" ? "WO" : "RAB"}
    </span>
  );
}

export function UrgentTag() {
  return <span className="inline-flex h-6 items-center rounded-md bg-ember-50 px-2 text-xs font-bold text-ember-700">URGENT</span>;
}

/** Tahap progres lengkap: lingkaran bernomor, tahap selesai bercentang, tahap sekarang ditebalkan. */
export function ProgressStepper({ kind, status, requester = false }: { kind: JobKind; status: JobStatus; requester?: boolean }) {
  const steps = requester ? requesterStepsFor(kind) : stepsFor(kind);
  const current = Math.max(0, steps.findIndex((s) => s.status === status));
  const stateOf = (i: number) => ({ done: i < current || status === "selesai", active: i === current && status !== "selesai" });
  return (
    <>
      {/* Ponsel: daftar tegak supaya nama tahap tidak terpotong. */}
      <ol className="space-y-2 sm:hidden" aria-label="Tahap progres">
        {steps.map((step, i) => {
          const { done, active } = stateOf(i);
          return (
            <li key={step.status} className="flex items-center gap-3" aria-current={active ? "step" : undefined}>
              <span
                className={cn(
                  "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold",
                  done && "border-navy-800 bg-navy-800 text-white",
                  active && "border-navy-800 bg-white text-navy-900 ring-4 ring-navy-100",
                  !done && !active && "border-cream-300 bg-white text-navy-400",
                )}
              >
                {done ? <Check className="h-3.5 w-3.5" aria-hidden /> : i + 1}
              </span>
              <span className={cn("text-base", active ? "font-bold text-navy-900" : done ? "text-navy-700" : "text-navy-400")}>{step.label}</span>
            </li>
          );
        })}
      </ol>
      <ProgressStepperRow steps={steps} stateOf={stateOf} current={current} status={status} />
    </>
  );
}

function ProgressStepperRow({
  steps,
  stateOf,
  current,
  status,
}: {
  steps: ReturnType<typeof stepsFor>;
  stateOf: (i: number) => { done: boolean; active: boolean };
  current: number;
  status: JobStatus;
}) {
  return (
    <ol className="hidden sm:grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }} aria-label="Tahap progres">
      {steps.map((step, i) => {
        const { done, active } = stateOf(i);
        return (
          <li key={step.status} className="relative flex flex-col items-center text-center" aria-current={active ? "step" : undefined}>
            {i > 0 && (
              <span
                aria-hidden
                className={cn("absolute right-1/2 top-4 h-0.5 w-full -translate-y-1/2", i <= current || status === "selesai" ? "bg-navy-800" : "bg-cream-300")}
              />
            )}
            <span
              className={cn(
                "relative z-10 flex h-8 w-8 items-center justify-center rounded-full border-2 text-sm font-bold",
                done && "border-navy-800 bg-navy-800 text-white",
                active && "border-navy-800 bg-white text-navy-900 ring-4 ring-navy-100",
                !done && !active && "border-cream-300 bg-white text-navy-400",
              )}
            >
              {done ? <Check className="h-4 w-4" aria-hidden /> : i + 1}
            </span>
            <span className={cn("mt-2 px-1 text-xs leading-tight sm:text-sm", active ? "font-bold text-navy-900" : done ? "text-navy-700" : "text-navy-400")}>
              {step.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Batang kecil tahap untuk daftar: "Langkah 3 dari 6". */
export function MiniProgress({ index, total, label, late }: { index: number; total: number; label: string; late?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="truncate font-semibold text-navy-900">{label}</span>
        <span className="shrink-0 tabular-nums text-navy-500">
          Langkah {index} dari {total}
        </span>
      </div>
      <div className="mt-1.5 flex gap-1" aria-hidden>
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className={cn("h-1.5 flex-1 rounded-full", i < index ? (late ? "bg-ember-500" : "bg-navy-800") : "bg-cream-300")} />
        ))}
      </div>
    </div>
  );
}

/** Tombol kembali berbentuk pil (44px, cincin fokus) di atas halaman WO. */
export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-11 items-center gap-2 rounded-full border border-cream-300 bg-white px-4 text-sm font-semibold text-navy-700 hover:bg-cream-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300 focus-visible:ring-offset-2"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden />
      {children}
    </Link>
  );
}

/** Top link on WO pages; the target depends on the account (see dailyInventoryBackHref). */
export function BackToDailyInventory({ href }: { href: string }) {
  return <BackLink href={href}>Kembali ke Daily Inventory</BackLink>;
}

export const FIELD_LABEL = "text-sm font-semibold text-navy-700";
export const INPUT =
  "min-h-11 w-full rounded-xl border border-cream-300 bg-white px-3 text-base text-navy-900 outline-none placeholder:text-navy-400 focus:border-navy-700 focus:ring-2 focus:ring-navy-100 disabled:bg-cream-100";
export const TEXTAREA =
  "w-full rounded-xl border border-cream-300 bg-white px-3 py-2.5 text-base text-navy-900 outline-none placeholder:text-navy-400 focus:border-navy-700 focus:ring-2 focus:ring-navy-100";
export const BTN_DARK =
  "skeuo-pill-dark inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60";
export const BTN_LIGHT =
  "skeuo-pill-light inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold hover:brightness-[1.02] disabled:cursor-not-allowed disabled:opacity-60";
