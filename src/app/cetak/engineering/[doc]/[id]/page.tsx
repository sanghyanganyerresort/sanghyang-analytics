import { notFound } from "next/navigation";
import {
  canRequestWorkOrder,
  canViewAllMaterialRequests,
  canViewRequesterWorkOrder,
  formatDisplayUsername,
  isDashboardOnlyUser,
  isStrictDataSheetsOnlyUser,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { formatDateID } from "@/lib/format-date";
import {
  bappPayment,
  departmentLabel,
  formatTanggal,
  isJobPrintable,
  isoDateWib,
  lineTotal,
  MY_MATERIAL_REQUESTS_HREF,
  terbilang,
  type Department,
  type JobKind,
} from "@/lib/engineering/model";
import { getEngAccess, getJobDetail, type EngJobDetail, type EngSpk } from "@/lib/engineering/queries";
import { PrintToolbar } from "./print-toolbar";

export const metadata = { title: "Cetak dokumen Engineering" };

type Doc = "wo" | "mr" | "rab" | "spk" | "bapp";
const DOCS: readonly Doc[] = ["wo", "mr", "rab", "spk", "bapp"];

// Bentuk lembar meniru formulir kertas yang dipakai sekarang (foto dari pemilik 5 Des 2026).
const SHEET = "mx-auto box-border w-full max-w-[210mm] bg-white p-[12mm] text-[12.5px] leading-snug text-black shadow-sm print:w-full print:max-w-none print:p-0 print:shadow-none";

/*
 * Semua lembar Engineering (WO, MR, RAB, SPK, BAPP) harus muat di A4 tegak (pemilik, 11 Des 2026): RAB sempat keluar
 * dari kertas karena teks panjang di tabel tidak bisa dipatahkan dan gaya tabel layar (huruf kapital, tanpa
 * patah baris, jarak sel lebar) ikut terbawa; lembar cetak memakai gaya tabel kertasnya sendiri. `overflow-wrap: anywhere` memperkecil lebar minimum
 * sel sehingga tabel menyusut ke lebar kertas; baris tabel dan foto tidak dipotong di antara dua halaman.
 */
const PRINT_CSS = `@page { size: A4 portrait; margin: 10mm; }
[data-print-sheet] table thead th {
  background: transparent !important; color: inherit !important; font-size: inherit !important;
  letter-spacing: normal !important; text-transform: none !important; white-space: normal !important;
  padding: 4px 6px !important; border-bottom: 1px solid #000 !important; vertical-align: bottom;
}
[data-print-sheet] table tbody td { padding: 3px 6px !important; border-bottom: 1px solid #000 !important; }
[data-print-sheet] table tbody tr:hover { background: transparent !important; }
@media print {
  html, body { width: auto !important; min-width: 0 !important; }
  [data-print-sheet] { width: 100%; overflow: visible; }
  [data-print-sheet] table { width: 100% !important; max-width: 100%; }
  [data-print-sheet] th, [data-print-sheet] td { overflow-wrap: anywhere; word-break: normal; }
  [data-print-sheet] tr, [data-print-sheet] figure, [data-print-sheet] .print-avoid-break { break-inside: avoid; page-break-inside: avoid; }
  [data-print-sheet] img { max-width: 100%; height: auto; }
  [data-print-sheet] * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;
const LINE = "border-b border-dotted border-black";

const timeOf = (iso: string) => new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

export default async function PrintEngineeringDoc({
  params,
  searchParams,
}: {
  params: Promise<{ doc: string; id: string }>;
  searchParams: Promise<{ mr?: string; spk?: string }>;
}) {
  const { doc, id } = await params;
  const { mr: mrId, spk: spkId } = await searchParams;
  if (!DOCS.includes(doc as Doc)) notFound();
  const me = await currentUser();
  if (!me?.propertyId || isDashboardOnlyUser(me.username) || isStrictDataSheetsOnlyUser(me.username)) notFound();
  const access = await getEngAccess(me);
  if (!access.schemaReady) notFound();

  let body: React.ReactNode;
  let title: string;
  let backHref: string;

  if (doc === "mr") {
    const canSeeAllMr = access.canView || canViewAllMaterialRequests(me.username);
    if (!canSeeAllMr && !canRequestWorkOrder(me.username)) notFound();

    const { getStandaloneMrForPrint } = await import("@/lib/engineering/queries");
    const directMr = await getStandaloneMrForPrint(me.propertyId, id);
    if (directMr) {
      if (!canSeeAllMr && !canViewRequesterWorkOrder(me.username, directMr.created_by)) notFound();
      title = `Material Request ${directMr.number}`;
      backHref = directMr.job_id && access.canView ? `/engineering/${directMr.job_id}` : MY_MATERIAL_REQUESTS_HREF;
      body = <MrSheet mr={directMr} />;
    } else if (access.canView) {
      const detail = await getJobDetail(me.propertyId, id);
      if (!detail) notFound();
      const mr = mrId ? detail.mrs.find((m) => m.id === mrId) : detail.mrs.at(-1);
      if (!mr) notFound();
      title = `Material Request ${mr.number}`;
      backHref = `/engineering/${detail.job.id}`;
      body = (
        <MrSheet
          mr={{
            number: mr.number,
            mr_date: mr.mr_date,
            created_at: mr.created_at,
            requested_by: mr.requested_by,
            checked_by: mr.checked_by,
            department: detail.job.department,
            department_other: detail.job.department_other,
            location: detail.job.location,
            purpose: null,
            job_kind: detail.job.kind,
            job_number: detail.job.number,
            job_title: detail.job.title,
            lines: mr.lines,
          }}
        />
      );
    } else {
      notFound();
    }
  } else {
    if (!access.canView) notFound();
    const detail = await getJobDetail(me.propertyId, id);
    if (!detail) notFound();
    backHref = `/engineering/${detail.job.id}`;

    switch (doc as Exclude<Doc, "mr">) {
      case "wo":
        if (detail.job.kind !== "wo" || !isJobPrintable(detail.job)) notFound();
        title = `Work Order ${detail.job.number}`;
        body = <WoSheet d={detail} />;
        break;
      case "rab":
        if (detail.job.kind !== "rab") notFound();
        title = `RAB ${detail.job.number}`;
        body = <RabSheet d={detail} />;
        break;
      case "spk": {
        const spk = spkId ? detail.spks.find((s) => s.id === spkId) : detail.spks.at(-1);
        if (!spk) notFound();
        title = `SPK ${spk.number}`;
        body = <SpkSheet spk={spk} />;
        break;
      }
      case "bapp":
        if (!detail.bapp) notFound();
        title = `BAPP ${detail.bapp.number}`;
        body = <BappSheet d={detail} />;
        break;
    }
  }

  return (
    <div data-print-sheet className="min-h-screen bg-cream-200 px-3 py-6 print:bg-white print:p-0">
      <style>{PRINT_CSS}</style>
      <PrintToolbar backHref={backHref} title={title} />
      {body}
    </div>
  );
}

function Row({ label, value, wide }: { label: string; value: React.ReactNode; wide?: boolean }) {
  return (
    <div className="flex items-end gap-2">
      <span className={wide ? "w-40 shrink-0" : "w-28 shrink-0"}>{label}</span>
      <span>:</span>
      <span className={`${LINE} min-h-5 flex-1 px-1`}>{value}</span>
    </div>
  );
}

function Signatures({ cols }: { cols: { label: string; name?: string | null }[] }) {
  const compact = cols.length >= 4;
  return (
    <div className="print-avoid-break mt-10 overflow-x-auto print:overflow-visible">
      <div
        className={compact ? "grid min-w-[460px] gap-3 sm:min-w-0 print:min-w-0" : "grid min-w-[360px] gap-6 sm:min-w-0 print:min-w-0"}
        style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }}
      >
        {cols.map((c) => (
          <div key={c.label} className="text-center">
            <p className={compact ? "text-[11px] font-semibold uppercase" : "font-semibold uppercase"}>{c.label}</p>
            <div className="h-16" />
            <p>
              ( <span className={`${LINE} inline-block ${compact ? "min-w-24" : "min-w-32"} px-2`}>{c.name ?? ""}</span> )
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

function WoSheet({ d }: { d: EngJobDetail }) {
  const { job, woLines, stockUsage } = d;
  const problems = [job.title, ...(job.details ?? "").split("\n").map((s) => s.replace(/^[-•\s]+/, "").trim()).filter(Boolean)];
  const woTotal = woLines.reduce((sum, l) => sum + lineTotal({ quantity: l.quantity, unitPrice: l.unit_price }), 0);
  return (
    <article className={SHEET}>
      <div className="flex items-end justify-between">
        <h1 className="text-2xl font-bold tracking-wide underline underline-offset-4">WORK ORDER</h1>
        <p>
          NO : <span className={`${LINE} px-2 font-semibold`}>{job.number}</span>
        </p>
      </div>
      <div className="mt-6 grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2 print:grid-cols-2">
        <Row label="DATE" value={formatTanggal(job.job_date, "long")} />
        <Row label="TIME" value={timeOf(job.created_at)} />
        <Row label="DEPARTMENT" value={departmentLabel(job.department, job.department_other)} />
        <Row label="LOCATION" value={job.location} />
      </div>
      <div className="mt-3 flex gap-2">
        <span className="w-28 shrink-0">PROBLEMS</span>
        <span>:</span>
        <div className="flex-1 space-y-2">
          {[...problems, ...Array.from({ length: Math.max(0, 5 - problems.length) }, () => "")].map((p, i) => (
            <p key={i} className={`${LINE} min-h-5 px-1`}>
              {p ? `- ${p}` : ""}
            </p>
          ))}
        </div>
      </div>
      {woLines.length > 0 && (
        <div className="mt-5 overflow-x-auto print:overflow-visible">
          <table className="w-full border-collapse text-[11.5px]">
          <thead>
            <tr className="font-bold">
              <th className="w-10 border border-black px-1.5 py-1 text-center">No</th>
              <th className="border border-black px-1.5 py-1 text-left">Nama barang</th>
              <th className="w-20 border border-black px-1.5 py-1 text-right">Qty</th>
              <th className="w-20 border border-black px-1.5 py-1 text-center">Satuan</th>
              <th className="w-28 border border-black px-1.5 py-1 text-right">Unit price (Rp)</th>
              <th className="w-28 border border-black px-1.5 py-1 text-right">Total (Rp)</th>
            </tr>
          </thead>
          <tbody>
            {woLines.map((l) => (
              <tr key={l.line_no}>
                <td className="border border-black px-1.5 py-0.5 text-center">{l.line_no}</td>
                <td className="border border-black px-1.5 py-0.5">{l.description}</td>
                <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">{l.quantity.toLocaleString("id-ID")}</td>
                <td className="border border-black px-1.5 py-0.5 text-center">{l.unit}</td>
                <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">{l.unit_price.toLocaleString("id-ID")}</td>
                <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">
                  {lineTotal({ quantity: l.quantity, unitPrice: l.unit_price }).toLocaleString("id-ID")}
                </td>
              </tr>
            ))}
            <tr className="font-bold">
              <td colSpan={5} className="border border-black px-1.5 py-1 text-right">
                Total keseluruhan
              </td>
              <td className="border border-black px-1.5 py-1 text-right tabular-nums">{woTotal.toLocaleString("id-ID")}</td>
            </tr>
          </tbody>
        </table>
        </div>
      )}
      {stockUsage.length > 0 && (
        <div className="mt-5">
          <p className="mb-1.5 text-[11.5px] font-bold uppercase">Material dari Inventory Gudang Engineering</p>
          <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full border-collapse text-[11.5px]">
            <thead>
              <tr className="font-bold">
                <th className="w-10 border border-black px-1.5 py-1 text-center">No</th>
                <th className="w-24 border border-black px-1.5 py-1 text-center">Tanggal</th>
                <th className="w-24 border border-black px-1.5 py-1 text-left">Kode</th>
                <th className="border border-black px-1.5 py-1 text-left">Nama Material</th>
                <th className="w-20 border border-black px-1.5 py-1 text-right">Qty</th>
                <th className="w-20 border border-black px-1.5 py-1 text-center">Satuan</th>
              </tr>
            </thead>
            <tbody>
              {stockUsage.map((u, idx) => (
                <tr key={`${u.item_code}-${u.movement_date}-${idx}`}>
                  <td className="border border-black px-1.5 py-0.5 text-center">{idx + 1}</td>
                  <td className="border border-black px-1.5 py-0.5 text-center tabular-nums">{formatDateID(u.movement_date)}</td>
                  <td className="border border-black px-1.5 py-0.5 font-mono text-[10.5px]">{u.item_code}</td>
                  <td className="border border-black px-1.5 py-0.5">{u.item_name}</td>
                  <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">
                    {u.quantity.toLocaleString("id-ID", { maximumFractionDigits: 3 })}
                  </td>
                  <td className="border border-black px-1.5 py-0.5 text-center">{u.unit ?? "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}
      <div className="mt-5 space-y-3">
        <Row label="TIME COMPLETION" wide value={d.bapp ? formatTanggal(d.bapp.completed_date, "long") : `Batas: ${formatTanggal(job.due_date, "long")}`} />
        <div className="flex items-end gap-2">
          <span className="w-40 shrink-0">CLASSIFICATION</span>
          <span>:</span>
          <span className={job.classification === "urgent" ? "rounded-full border-2 border-black px-2 font-bold" : "line-through"}>URGENT</span>
          <span>/</span>
          <span className={job.classification === "normal" ? "rounded-full border-2 border-black px-2 font-bold" : "line-through"}>NORMAL</span>
        </div>
      </div>
      {/* Diisi Engineering, bukan peminta: tanggal WO diterima, sedangkan kebutuhan barang dicatat lewat MR. */}
      <section className="print-avoid-break mt-6 border-t-2 border-black pt-3" aria-label="Bagian Engineering">
        <p className="font-bold uppercase">Bagian Engineering</p>
        <div className="mt-3 space-y-3">
          <Row
            label="TGL TERIMA"
            wide
            value={job.received_at ? `${formatTanggal(isoDateWib(job.received_at), "long")}, ${timeOf(job.received_at)} WIB` : ""}
          />
          <p className="text-[11px]">
            {stockUsage.length > 0
              ? "Material inventory tercatat di atas; kebutuhan pembelian barang tambahan diisi Engineering lewat Material Request (MR)."
              : "Kebutuhan barang diisi Engineering lewat Material Request (MR)."}
          </p>
        </div>
      </section>
      <Signatures
        cols={[
          { label: "Requested by,", name: job.requested_by },
          { label: "Checked by," },
          { label: "Approved by (GM)," },
          { label: "Approved by (Direksi)," },
        ]}
      />
    </article>
  );
}

interface PrintableMr {
  number: string;
  mr_date: string;
  created_at: string;
  requested_by: string;
  checked_by: string | null;
  department: Department | null;
  department_other: string | null;
  location: string | null;
  purpose: string | null;
  job_kind?: JobKind | null;
  job_number?: string | null;
  job_title?: string | null;
  lines: { line_no: number; description: string; art_no: string | null; quantity: number; unit: string }[];
}

function MrSheet({ mr }: { mr: PrintableMr }) {
  const rows = [...mr.lines, ...Array.from({ length: Math.max(0, 6 - mr.lines.length) }, () => null)];
  return (
    <article className={SHEET}>
      <div className="flex flex-wrap items-end justify-center gap-6">
        <h1 className="text-3xl font-bold tracking-wide underline underline-offset-4">MATERIAL REQUEST</h1>
        <p>
          NO : <span className={`${LINE} px-2 font-semibold`}>{mr.number}</span>
        </p>
      </div>
      <div className="mt-6 grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2 print:grid-cols-2">
        <Row label="DATE" value={formatTanggal(mr.mr_date, "long")} />
        <Row label="TIME" value={timeOf(mr.created_at)} />
        <Row label="DEPARTMENT" value={departmentLabel(mr.department, mr.department_other)} />
        <Row label="LOCATION" value={mr.location?.trim() || "-"} />
      </div>
      {mr.job_number && (
        <div className="mt-3">
          <Row
            label={mr.job_kind === "rab" ? "RAB NO" : "WORK ORDER NO"}
            wide
            value={`${mr.job_number}${mr.job_title ? ` · ${mr.job_title}` : ""}`}
          />
        </div>
      )}
      {mr.purpose?.trim() && (
        <div className="mt-3">
          <Row label="PURPOSE / REMARKS" wide value={mr.purpose.trim()} />
        </div>
      )}
      <div className="mt-5 overflow-x-auto print:overflow-visible">
        <table className="mr-open-rows w-full border-collapse border-2 border-black">
          <thead>
            <tr className="font-bold">
              <th className="w-12 border-2 border-black py-2">NO</th>
              <th className="border-2 border-black py-2">DESCRIPTION</th>
              <th className="w-32 border-2 border-black py-2">No. Art</th>
              <th className="w-32 border-2 border-black py-2">QUANTITY</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((l, i) => (
              <tr key={i} className="h-9 align-top">
                <td className="border-x-2 border-black px-2 py-1.5 text-center">{l ? `${i + 1}.` : ""}</td>
                <td className="border-x-2 border-black px-2 py-1.5">{l?.description ?? ""}</td>
                <td className="border-x-2 border-black px-2 py-1.5 text-center">{l?.art_no ?? ""}</td>
                <td className="border-x-2 border-black px-2 py-1.5 text-center">
                  {l ? `${l.quantity.toLocaleString("id-ID")} ${l.unit}` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Signatures
        cols={[
          { label: "Requested by,", name: mr.requested_by },
          { label: "Checked by,", name: mr.checked_by },
          { label: "Approved by (GM)," },
          { label: "Approved by (Direksi)," },
        ]}
      />
    </article>
  );
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function RabSheet({ d }: { d: EngJobDetail }) {
  const { job, rabLines } = d;
  const sections = [...new Set(rabLines.map((l) => l.section))];
  const subtotals = sections.map((s) => rabLines.filter((l) => l.section === s).reduce((sum, l) => sum + lineTotal({ quantity: l.volume, unitPrice: l.unit_price }), 0));
  const total = subtotals.reduce((a, b) => a + b, 0);
  let no = 0;
  return (
    <article className={SHEET}>
      <header className="text-center">
        <h1 className="text-lg font-bold">RENCANA ANGGARAN BIAYA (RAB) MATERIAL</h1>
        <p className="font-semibold">
          Proyek: {job.title}
          {job.drawing_code ? ` - Kode Gambar ${job.drawing_code}` : ""}
        </p>
        {job.dimension && <p className="italic">Dimensi: {job.dimension}</p>}
        <p className="mt-1 text-[11px]">
          {job.number} · {formatTanggal(job.job_date, "long")}
          {job.department ? ` · Dept: ${departmentLabel(job.department, job.department_other)}` : ""} · Lokasi: {job.location}
        </p>
      </header>
      <div className="mt-4 overflow-x-auto print:overflow-visible">
        <table className="w-full table-fixed border-collapse text-[11.5px]">
        <colgroup>
          <col className="w-[7%]" />
          <col className="w-[25%]" />
          <col className="w-[20%]" />
          <col className="w-[9%]" />
          <col className="w-[9%]" />
          <col className="w-[15%]" />
          <col className="w-[15%]" />
        </colgroup>
        <thead>
          <tr className="bg-neutral-700 text-white">
            <th className="border border-black px-1.5 py-1">No</th>
            <th className="border border-black px-1.5 py-1 text-left">Uraian Material</th>
            <th className="border border-black px-1.5 py-1 text-left">Spesifikasi</th>
            <th className="border border-black px-1.5 py-1">Volume</th>
            <th className="border border-black px-1.5 py-1">Satuan</th>
            <th className="border border-black px-1.5 py-1 text-right">Harga Satuan (Rp)</th>
            <th className="border border-black px-1.5 py-1 text-right">Jumlah (Rp)</th>
          </tr>
        </thead>
        <tbody>
          {sections.map((s, si) => (
            <SectionRows key={s} letter={LETTERS[si] ?? String(si + 1)} name={s} subtotal={subtotals[si]}>
              {rabLines
                .filter((l) => l.section === s)
                .map((l) => {
                  no += 1;
                  return (
                    <tr key={l.line_no}>
                      <td className="border border-black px-1.5 py-0.5 text-center">{no}</td>
                      <td className="border border-black px-1.5 py-0.5">{l.description}</td>
                      <td className="border border-black px-1.5 py-0.5">{l.specification ?? "-"}</td>
                      <td className="border border-black px-1.5 py-0.5 text-center">{l.volume.toLocaleString("id-ID")}</td>
                      <td className="border border-black px-1.5 py-0.5 text-center">{l.unit}</td>
                      <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">{l.unit_price.toLocaleString("id-ID")}</td>
                      <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">{lineTotal({ quantity: l.volume, unitPrice: l.unit_price }).toLocaleString("id-ID")}</td>
                    </tr>
                  );
                })}
            </SectionRows>
          ))}
        </tbody>
      </table>
      </div>
      <div className="mt-4 overflow-x-auto print:overflow-visible">
      <table className="w-full border-collapse text-[11.5px]">
        <thead>
          <tr className="bg-neutral-700 text-white">
            <th colSpan={2} className="border border-black py-1">
              REKAPITULASI
            </th>
          </tr>
        </thead>
        <tbody>
          {sections.map((s, si) => (
            <tr key={s}>
              <td className="border border-black px-1.5 py-0.5">Subtotal {LETTERS[si] ?? String(si + 1)}</td>
              <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">{subtotals[si].toLocaleString("id-ID")}</td>
            </tr>
          ))}
          <tr className="font-bold">
            <td className="border border-black px-1.5 py-1">TOTAL MATERIAL</td>
            <td className="border border-black px-1.5 py-1 text-right tabular-nums">{total.toLocaleString("id-ID")}</td>
          </tr>
        </tbody>
      </table>
      </div>
      {job.details && (
        <div className="mt-4 text-[11.5px]">
          <p className="font-bold">Catatan:</p>
          <p className="whitespace-pre-line italic">{job.details}</p>
        </div>
      )}
      <Signatures
        cols={[
          { label: "Disusun oleh,", name: formatDisplayUsername(job.created_by) },
          { label: "Diperiksa oleh," },
          { label: "Disetujui oleh (GM)," },
          { label: "Disetujui oleh (Direksi)," },
        ]}
      />
    </article>
  );
}

function SectionRows({ letter, name, subtotal, children }: { letter: string; name: string; subtotal: number; children: React.ReactNode }) {
  return (
    <>
      <tr className="bg-neutral-200 font-bold">
        <td colSpan={7} className="border border-black px-1.5 py-0.5">
          {letter}. {name.toUpperCase()}
        </td>
      </tr>
      {children}
      <tr className="font-bold">
        <td colSpan={6} className="border border-black px-1.5 py-0.5 text-right">
          Subtotal {letter}
        </td>
        <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">{subtotal.toLocaleString("id-ID")}</td>
      </tr>
    </>
  );
}

function SpkSheet({ spk }: { spk: EngSpk }) {
  const total = spk.lines.reduce((s, l) => s + lineTotal({ quantity: l.quantity, unitPrice: l.unit_price }), 0);
  return (
    <article className={SHEET}>
      <header className="text-center">
        <h1 className="text-base font-bold underline underline-offset-2">SURAT PERINTAH KERJA (SPK)</h1>
        <p>{spk.number}</p>
      </header>
      <section className="mt-6">
        <p>Penerima Order</p>
        <dl className="mt-1 grid grid-cols-[7rem_1rem_1fr] gap-y-0.5">
          {[
            ["Nama", spk.vendor_name],
            ["No. Hp", spk.vendor_phone ?? "-"],
            ["Alamat", spk.vendor_address ?? "-"],
            ["Pekerjaan", spk.work_title],
          ].map(([k, v]) => (
            <div key={k} className="contents">
              <dt>{k}</dt>
              <dd>:</dd>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </section>
      <div className="mt-4 overflow-x-auto print:overflow-visible">
        <table className="w-full border-collapse">
        <thead>
          <tr className="font-bold">
            <th className="w-10 border border-black px-1.5 py-1">No</th>
            <th className="border border-black px-1.5 py-1 text-left">Scope Pekerjaan yang harus dilaksanakan</th>
            <th className="w-28 border border-black px-1.5 py-1">Jumlah</th>
            <th className="w-28 border border-black px-1.5 py-1 text-right">Harga Satuan</th>
            <th className="w-28 border border-black px-1.5 py-1 text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="border border-black px-1.5 py-0.5 text-center">1</td>
            <td className="border border-black px-1.5 py-0.5 font-semibold">{spk.work_title}</td>
            <td className="border border-black" />
            <td className="border border-black" />
            <td className="border border-black" />
          </tr>
          {spk.lines.map((l) => (
            <tr key={l.line_no}>
              <td className="border border-black" />
              <td className="border border-black px-1.5 py-0.5">{l.scope}</td>
              <td className="border border-black px-1.5 py-0.5 text-center">
                {l.quantity.toLocaleString("id-ID")} {l.unit}
              </td>
              <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">{l.unit_price.toLocaleString("id-ID")}</td>
              <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">{lineTotal({ quantity: l.quantity, unitPrice: l.unit_price }).toLocaleString("id-ID")}</td>
            </tr>
          ))}
          <tr className="font-bold">
            <td colSpan={4} className="border border-black px-1.5 py-1 text-center">
              Total
            </td>
            <td className="border border-black px-1.5 py-1 text-right tabular-nums">{total.toLocaleString("id-ID")}</td>
          </tr>
        </tbody>
      </table>
      </div>
      <section className="mt-5">
        <p>Syarat-syarat :</p>
        <ol className="mt-1 list-decimal space-y-0.5 pl-6">
          <li>Hasil pengerjaan akan dihitung sesuai dengan berita acara yang dibuat oleh team Engineering dan Cost Control</li>
          <li>Harga satuan diatas adalah fixed price sampai dengan pekerjaan selesai dan dapat diterima oleh pemberi tugas</li>
          <li>Setiap pekerjaan harus mendapat persetujuan dari pemberi tugas</li>
          <li>Harga tersebut sudah termasuk PPH 23</li>
          <li>
            Syarat Pembayaran :
            <ol className="list-[lower-alpha] pl-5">
              <li>SPK asli yang telah ditanda tangani oleh kedua belah pihak</li>
              <li>Berita acara penyelesaian pekerjaan yang ditanda tangani oleh kedua belah pihak di sertai photo hasil pekerjaan</li>
              <li>Kuitansi bermaterai atas nama PT. Bina Wahana Pusaka</li>
              <li>
                Pembayaran akan dilakukan via transfer
                {spk.bank_name || spk.bank_account
                  ? ` ke Rekening${spk.bank_name ? ` ${spk.bank_name}` : ""}, No rekening ${spk.bank_account ?? "-"}${spk.bank_holder ? ` atas nama ${spk.bank_holder}` : ""}`
                  : ""}
              </li>
            </ol>
          </li>
          {spk.contact_person && <li>Kontak person : {spk.contact_person}</li>}
          <li className="font-semibold">Waktu pengerjaan : {spk.work_days} Hari setelah tanggal SPK</li>
          <li>TOP : {spk.payment_days} hari setelah Faktur lengkap diterima oleh Finance Pusat</li>
        </ol>
      </section>
      <div className="print-avoid-break mt-6 overflow-x-auto print:overflow-visible">
        <p>Anyer, {formatTanggal(spk.spk_date, "long")}</p>
        <div className="mt-2 grid min-w-[360px] grid-cols-3 gap-6 text-center sm:min-w-0 print:min-w-0">
          <div>
            <p>Penerima Order</p>
            <div className="h-16" />
            <p className="font-semibold">{spk.vendor_name}</p>
          </div>
          <div>
            <p>Diketahui oleh</p>
            <div className="h-16" />
            <p className={`${LINE} mx-auto min-h-5 w-32`} />
          </div>
          <div>
            <p>Pemberi Kerja</p>
            <div className="h-16" />
            <p className="font-semibold">{spk.giver_name ?? ""}</p>
          </div>
        </div>
      </div>
    </article>
  );
}

const HARI = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const hariDari = (iso: string) => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? "" : HARI[d.getUTCDay()];
};
const rupiah = (n: number) => n.toLocaleString("id-ID");

/** Mengikuti formulir kertas "Berita Acara Penyelesaian Pekerjaan" Sanghyang (contoh BAPP Pembuatan Grill SG, 30 Okt 2026). */
function BappSheet({ d }: { d: EngJobDetail }) {
  const { job, bapp, spks } = d;
  const b = bapp!;
  const spkNumbers = spks.map((s) => s.number).join(", ");
  const headerTitle = spks.length === 1 ? spks[0].work_title : job.title;
  // PPh 23 dan jumlah yang dibayarkan ke vendor hanya dari jasa SPK; barang hotel dicetak terpisah (pemilik, 11 Des 2026).
  const pay = bappPayment(
    b.lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unit_price, source: l.source })),
    b.pph23,
  );
  const workLines = b.lines.filter((l) => l.source !== "material");
  const materialLines = b.lines.filter((l) => l.source === "material");
  const lineRow = (l: (typeof b.lines)[number], no: number) => (
    <tr key={l.line_no}>
      <td className="border border-black px-1.5 py-0.5 text-center">{no}</td>
      <td className="border border-black px-1.5 py-0.5 text-left">{l.scope}</td>
      <td className="border border-black px-1.5 py-0.5 text-center tabular-nums">{l.quantity.toLocaleString("id-ID")}</td>
      <td className="border border-black px-1.5 py-0.5 text-center">{l.unit}</td>
      <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">{rupiah(l.unit_price)}</td>
      <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">{rupiah(lineTotal({ quantity: l.quantity, unitPrice: l.unit_price }))}</td>
    </tr>
  );
  const sumRow = (label: string, value: number, bold?: boolean) => (
    <tr>
      <td colSpan={3} className="border border-black" />
      <td colSpan={2} className={`border border-black px-1.5 py-0.5 text-center ${bold ? "text-[14px] font-semibold" : ""}`}>
        {label}
      </td>
      <td className={`border border-black px-1.5 py-0.5 text-right tabular-nums ${bold ? "font-bold" : ""}`}>{rupiah(value)}</td>
    </tr>
  );
  // BAPP sebelum migrasi 0101 belum punya nama dan jabatan terpisah; pakai kolom lamanya.
  const signers = [
    { label: "Dibuat Oleh", name: b.maker_name ?? b.engineering_signer, title: b.maker_title ?? "Engineering" },
    { label: "Mengetahui", name: b.checker_name, title: b.checker_title },
    { label: "", name: b.manager_name ?? b.requester_signer, title: b.manager_title ?? (job.department ? `Dept. ${departmentLabel(job.department, job.department_other)}` : null) },
  ];
  return (
    <article className={SHEET}>
      <header className="text-center">
        {/* eslint-disable-next-line @next/next/no-img-element -- lembar cetak; ukuran tetap tanpa optimasi gambar */}
        <img src="/brand/sanghyang-logo-color.webp" alt="Sanghyang Indah Spa Resort" className="mx-auto h-auto w-56" />
        <h1 className="mt-4 text-[14px] font-bold uppercase leading-tight">
          Berita Acara
          <br />
          Penyelesaian Pekerjaan
          <br />
          {headerTitle}
        </h1>
        <p className="mt-1 text-[11px] text-neutral-600">
          {b.number} · {job.number}
        </p>
      </header>

      <p className="mt-8">
        Pada hari, {hariDari(b.completed_date)} {formatTanggal(b.completed_date, "long").replace(/^0/, "")}
        {spkNumbers ? `, berdasarkan Surat Perintah Kerja Nomor ${spkNumbers}` : ""}, telah selesai pekerjaan {b.work_done} oleh {b.worker_name}
        {b.lines.length > 0 ? " dengan rincian:" : "."}
      </p>

      {b.lines.length > 0 && (
        <div className="mt-3 overflow-x-auto print:overflow-visible">
          <table className="w-full border-collapse">
          <thead>
            <tr className="font-bold">
              <th className="w-10 border border-black px-1.5 py-0.5">No</th>
              <th className="border border-black px-1.5 py-0.5 text-left">Scope Pekerjaan yang harus dilaksanakan</th>
              <th className="w-20 border border-black px-1.5 py-0.5">Jumlah</th>
              <th className="w-20 border border-black px-1.5 py-0.5">Satuan</th>
              <th className="w-28 border border-black px-1.5 py-0.5">Harga Satuan</th>
              <th className="w-28 border border-black px-1.5 py-0.5">Total</th>
            </tr>
          </thead>
          <tbody>
            {workLines.map((l, i) => lineRow(l, i + 1))}
            {materialLines.length === 0 ? (
              sumRow("Total", pay.total, true)
            ) : (
              <>
                {sumRow("Jasa vendor (SPK)", pay.total)}
                <tr>
                  <td colSpan={6} className="border border-black px-1.5 py-0.5 text-left font-semibold">
                    Biaya barang dari hotel (tidak dibayarkan ke vendor)
                  </td>
                </tr>
                {materialLines.map((l, i) => lineRow(l, workLines.length + i + 1))}
                {sumRow("Biaya barang dari hotel", pay.materialTotal)}
                {sumRow("Total biaya pekerjaan", pay.jobTotal, true)}
              </>
            )}
          </tbody>
        </table>
        </div>
      )}

      {(b.photoBeforeUrl || b.photoAfterUrl) && (
        <section className="mt-4">
          <p>Terlampir Dokumentasi Penyelesaian Pekerjaan</p>
          <div className="mt-1 flex gap-3">
            {[
              { url: b.photoBeforeUrl, caption: "Sebelum dikerjakan" },
              { url: b.photoAfterUrl, caption: "Sesudah selesai" },
            ]
              .filter((item): item is { url: string; caption: string } => Boolean(item.url))
              .map((item) => (
                <figure key={item.caption} className="w-[62mm]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={item.url} alt={`Foto ${item.caption.toLowerCase()}`} className="aspect-[4/3] w-full border border-black object-cover" />
                  <figcaption className="mt-0.5 text-center text-[10px] font-medium">{item.caption}</figcaption>
                </figure>
              ))}
          </div>
        </section>
      )}

      {b.lines.length > 0 && pay.total > 0 && (
        <section className="mt-4">
          <p>Berdasarkan perhitungan diatas yang harus dibayarkan{spks.length > 0 ? " ke vendor" : ""} adalah :</p>
          <dl className="mt-2 grid w-full max-w-[120mm] grid-cols-[1fr_auto] gap-x-6 pl-3">
            <dt>{spks.length > 0 ? "Total Penyelesaian (jasa vendor)" : "Total Penyelesaian"}</dt>
            <dd className="text-right tabular-nums">{rupiah(pay.total)}</dd>
            {b.pph23 && (
              <>
                <dt>PPH 23 (2%)</dt>
                <dd className="border-b border-black text-right tabular-nums">- {rupiah(pay.pph23)}</dd>
              </>
            )}
            <dt className="font-bold">Total</dt>
            <dd className="text-right font-bold tabular-nums">{rupiah(pay.net)}</dd>
          </dl>
          <p className="mt-1 pl-3">
            <span className="font-semibold italic">Terbilang :</span> <span className="italic">( {terbilang(pay.net)} )</span>
          </p>
        </section>
      )}

      <p className="mt-3">Demikian Berita acara ini dibuat untuk diketahui bersama dan digunakan sebenar benarnya.</p>
      <div className="print-avoid-break mt-4 overflow-x-auto print:overflow-visible">
        <p className="font-semibold">Anyer, {formatTanggal(b.completed_date, "long").replace(/^0/, "")}</p>
        <div className="mt-2 grid min-w-[360px] grid-cols-3 gap-6 text-center sm:min-w-0 print:min-w-0">
          {signers.map((s, i) => (
            <div key={i}>
              <p className="min-h-5 font-semibold">{s.label}</p>
              <div className="h-16" />
              <p className="font-semibold">{s.name ?? ""}</p>
              <p className="font-semibold">{s.title ?? ""}</p>
            </div>
          ))}
        </div>
      </div>
    </article>
  );
}
