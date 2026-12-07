import { cn } from "@/lib/utils";
import { dataBanner, type DataReminders } from "@/lib/dashboard/data-status";

/**
 * The one data banner: red when VHP Cloud sync fails or data is 8+ days behind, amber when a daily
 * VHP Cloud stream lags or receiving sync fails/is unreconciled/stale, nothing when daily sync is
 * healthy (monthly RCV To GL status is shown neutrally inside the Purchase tab).
 */
export function DataBanner({ reminders }: { reminders: DataReminders | null }) {
  const b = dataBanner(reminders);
  if (!b) return null;
  const red = b.tone === "red";
  return (
    <div
      role={red ? "alert" : "status"}
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border px-4 py-3 text-base print:hidden",
        red ? "border-red-300 bg-red-50 text-red-900" : "border-amber-300 bg-amber-50 text-amber-950",
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{b.title}</p>
        {b.items.length > 0 && (
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {b.items.map((it) => (
              <li key={it.label}>
                <span className="font-semibold">{it.label}</span> ({it.missing})
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
