import { redirect } from "next/navigation";
import { isDashboardOnlyUser, isStrictDataSheetsOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { ENGINEERING_JOBS_HREF } from "@/lib/engineering/model";

// The WO/RAB list moved into Daily Inventory's Engineering tab (owner, 7 Dec 2026); old links and bookmarks land there.
export default async function EngineeringPage() {
  const me = await currentUser();
  if (isDashboardOnlyUser(me?.username)) redirect("/");
  if (isStrictDataSheetsOnlyUser(me?.username)) redirect("/data-sheets");
  redirect(ENGINEERING_JOBS_HREF);
}
