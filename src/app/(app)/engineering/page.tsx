import { redirect } from "next/navigation";
import { isDashboardOnlyUser } from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { ENGINEERING_JOBS_HREF } from "@/lib/engineering/model";

// The WO/RAB list moved into Daily Inventory's Engineering tab (owner, 7 Dec 2026); old links and bookmarks land there.
export default async function EngineeringPage() {
  const me = await currentUser();
  if (isDashboardOnlyUser(me?.username)) redirect("/");
  redirect(ENGINEERING_JOBS_HREF);
}
