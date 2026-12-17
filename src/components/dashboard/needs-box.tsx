import { cache } from "react";
import { canAccessRestrictedMarketing, isReadOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import type { DataReminders } from "@/lib/dashboard/data-status";
import { needs } from "@/lib/dashboard/needs";
import { todayISO } from "@/lib/format-date";
import { adsBalanceData, marketingAccess } from "@/lib/marketing/web";
import { NotificationBell } from "./notification-bell";

/** Marketing figures only for accounts allowed to open Google Ads; never leaked to other staff. */
const marketing = cache(async (username: string | null | undefined) => {
  if (!canAccessRestrictedMarketing(username)) return { balance: null };
  // marketingAccess() returns a refusal (Response) or null when allowed: any refusal shows no marketing figures.
  if (await marketingAccess()) return { balance: null };
  const money = await adsBalanceData();
  return { balance: "error" in money ? null : money.balance };
});

/** The bell with what someone has to do next, most urgent first (needs.ts). */
export async function NeedsBell({ reminders, readOnly }: { reminders: DataReminders | null; readOnly?: boolean }) {
  const me = await currentUser();
  const isReadOnly = readOnly ?? isReadOnlyUser(me?.username);
  const n = needs({ today: todayISO(), reminders, ...(await marketing(me?.username)), readOnly: isReadOnly });
  return <NotificationBell items={n.items} note={n.note} />;
}

/** Shown while Google Ads is read; the list follows. */
export function NeedsBellLoading() {
  return <NotificationBell items={null} note={null} />;
}
