import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { EngJob } from "@/lib/engineering/queries";
import { BUCKET_TITLE, JobList } from "./job-list";

const job: EngJob = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "wo",
  number: "WO/2026/12/0001",
  job_date: "2026-12-11",
  department: "BISTRO",
  department_other: null,
  location: "Dapur Bistro",
  title: "Kompor bocor",
  details: null,
  classification: "normal",
  requested_by: "awi",
  drawing_code: null,
  dimension: null,
  status: "masuk",
  executor: null,
  due_date: "2026-12-14",
  completed_at: null,
  received_at: null,
  created_by: "awi",
  // 07.32 UTC = 14.32 WIB
  created_at: "2026-12-11T07:32:00.000Z",
  updated_at: "2026-12-11T07:32:00.000Z",
  version: 1,
};

describe("JobList: baris pekerjaan menyebut departemen peminta dan waktu masuk", () => {
  it("menampilkan 'Dari <departemen> · Masuk <tanggal, jam> WIB' di bawah lokasi", () => {
    const html = renderToStaticMarkup(createElement(JobList, { jobs: [job], today: "2026-12-11" }));
    expect(html).toContain("Dapur Bistro");
    expect(html).toMatch(/Dari <span[^>]*>Bistro<\/span> · Masuk 11 Des 2026, 14[.:]32 WIB/);
  });

  it("tetap menampilkan waktu masuk walau departemen kosong", () => {
    const html = renderToStaticMarkup(createElement(JobList, { jobs: [{ ...job, department: null }], today: "2026-12-11" }));
    expect(html).not.toContain("Dari ");
    expect(html).toMatch(/Masuk 11 Des 2026, 14[.:]32 WIB/);
  });
});

describe("JobList: judul kelompok jadwal dan tulisan langkah", () => {
  it("memakai 'Batas hari ini', 'Batas besok', dan kata tahap MR yang sama dengan status", () => {
    const jobs: EngJob[] = [
      { ...job, id: "11111111-1111-4111-8111-111111111112", status: "diterima", due_date: "2026-12-11" },
      { ...job, id: "11111111-1111-4111-8111-111111111113", status: "diterima", due_date: "2026-12-12" },
      { ...job, id: "11111111-1111-4111-8111-111111111114", status: "menunggu_barang", due_date: "2026-12-12" },
    ];
    const html = renderToStaticMarkup(createElement(JobList, { jobs, today: "2026-12-11" }));
    expect(html).toMatch(/<h2[^>]*>Batas hari ini <span/);
    expect(html).toMatch(/<h2[^>]*>Batas besok <span/);
    expect(html).toMatch(/<h2[^>]*>Menunggu ACC MR atau barang <span/);
    expect(html).not.toMatch(/<h2[^>]*>Hari ini </);
    expect(html).not.toMatch(/<h2[^>]*>Menunggu MR </);
    expect(BUCKET_TITLE.terlambat).toBe("Terlambat");
  });

  it("menulis posisi tahap sebagai 'Langkah X dari 6'", () => {
    const html = renderToStaticMarkup(createElement(JobList, { jobs: [{ ...job, status: "diterima" }], today: "2026-12-11" }));
    expect(html.replace(/<!-- -->/g, "")).toContain("Langkah 2 dari 6");
    expect(html).not.toMatch(/>2\/6</);
  });
});
