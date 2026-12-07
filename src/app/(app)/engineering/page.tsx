import { redirect } from "next/navigation";
import { ENGINEERING_JOBS_HREF } from "@/lib/engineering/model";

// The WO/RAB list moved into Daily Inventory's Engineering tab (owner, 7 Dec 2026); old links and bookmarks land there.
export default function EngineeringPage() {
  redirect(ENGINEERING_JOBS_HREF);
}
