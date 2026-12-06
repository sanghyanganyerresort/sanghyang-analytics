import { cache } from "react";
import { isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import type { DataReminders } from "@/lib/dashboard/data-status";
import { needs } from "@/lib/dashboard/needs";
import { todayISO } from "@/lib/format-date";
import { adsBalanceData, lastWaImport, marketingAccess } from "@/lib/marketing/web";
import { NotificationBell } from "./notification-bell";

/** Marketing figures only for the property they belong to; anything unreadable is left out, never guessed. */
const marketing = cache(async (readOnly: boolean) => {
  // marketingAccess() returns a refusal (Response) or null when allowed: any refusal shows no marketing figures.
  if (await marketingAccess()) return { balance: null, waImport: undefined };
  const [money, waImport] = await Promise.all([
    adsBalanceData(),
    readOnly ? Promise.resolve(undefined) : lastWaImport().catch(() => undefined),
  ]);
  return { balance: "error" in money ? null : money.balance, waImport };
});

/** The bell with what someone has to do next, most urgent first (needs.ts). */
export async function NeedsBell({ reminders, readOnly }: { reminders: DataReminders | null; readOnly?: boolean }) {
  const isReadOnly = readOnly ?? isReadOnlyUser((await currentUser())?.username);
  const n = needs({ today: todayISO(), reminders, ...(await marketing(isReadOnly)), readOnly: isReadOnly });
  return <NotificationBell items={n.items} note={n.note} />;
}

/** Shown while Google Ads is read; the list follows. */
export function NeedsBellLoading() {
  return <NotificationBell items={null} note={null} />;
}
