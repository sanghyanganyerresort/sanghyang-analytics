"use client";

import { ClipboardList, Plus } from "lucide-react";
import { PillLink } from "@/components/skeuo/ui";
import type { EngJob } from "@/lib/engineering/queries";
import { JobList } from "../engineering/job-list";

/** What the Engineering tab needs to show WO and RAB beside the stock (owner, 7 Dec 2026). */
export type EngineeringJobsData =
  | { state: "missing" }
  | { state: "error"; message: string }
  | { state: "ready"; jobs: EngJob[]; today: string; canCreateWo: boolean; canEngineer: boolean };

export function EngineeringJobs({ data }: { data: EngineeringJobsData }) {
  if (data.state !== "ready") {
    return (
      <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-base text-amber-950">
        {data.state === "missing"
          ? "Tabel Engineering belum terpasang di database. Pasang migrasi 0098_engineering_work_orders.sql terlebih dahulu."
          : `Daftar pekerjaan belum bisa dibaca: ${data.message}`}
      </p>
    );
  }
  return (
    <div className="space-y-4">
      {(data.canCreateWo || data.canEngineer) && (
        <div className="flex flex-wrap justify-end gap-2.5">
          {data.canCreateWo && (
            <PillLink href="/engineering/baru?jenis=wo" icon={Plus}>
              Buat WO
            </PillLink>
          )}
          {data.canEngineer && (
            <PillLink href="/engineering/baru?jenis=rab" tone="light" icon={ClipboardList}>
              Buat RAB
            </PillLink>
          )}
        </div>
      )}
      <JobList jobs={data.jobs} today={data.today} />
    </div>
  );
}
