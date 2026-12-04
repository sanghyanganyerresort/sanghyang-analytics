import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth/role";
import { departmentLabel, formatTanggal, lineTotal } from "@/lib/engineering/model";
import { getEngAccess, getJobDetail, type EngJobDetail } from "@/lib/engineering/queries";
import { PrintToolbar } from "./print-toolbar";

export const metadata = { title: "Cetak dokumen Engineering" };

type Doc = "wo" | "mr" | "rab" | "spk" | "bapp";
const DOCS: readonly Doc[] = ["wo", "mr", "rab", "spk", "bapp"];

// Bentuk lembar meniru formulir kertas yang dipakai sekarang (foto dari pemilik 5 Des 2026).
const SHEET = "mx-auto w-full max-w-[210mm] bg-white p-[12mm] text-[12.5px] leading-snug text-black shadow-sm print:max-w-none print:p-0 print:shadow-none";
const LINE = "border-b border-dotted border-black";

const timeOf = (iso: string) => new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

export default async function PrintEngineeringDoc({
  params,
  searchParams,
}: {
  params: Promise<{ doc: string; id: string }>;
  searchParams: Promise<{ mr?: string }>;
}) {
  const { doc, id } = await params;
  const { mr: mrId } = await searchParams;
  if (!DOCS.includes(doc as Doc)) notFound();
  const me = await currentUser();
  if (!me?.propertyId) notFound();
  const access = await getEngAccess(me);
  if (!access.schemaReady || !access.canView) notFound();
  const detail = await getJobDetail(me.propertyId, id);
  if (!detail) notFound();

  let body: React.ReactNode;
  let title: string;
  switch (doc as Doc) {
    case "wo":
      if (detail.job.kind !== "wo") notFound();
      title = `Work Order ${detail.job.number}`;
      body = <WoSheet d={detail} />;
      break;
    case "rab":
      if (detail.job.kind !== "rab") notFound();
      title = `RAB ${detail.job.number}`;
      body = <RabSheet d={detail} />;
      break;
    case "mr": {
      const mr = detail.mrs.find((m) => m.id === mrId) ?? detail.mrs.at(-1);
      if (!mr) notFound();
      title = `Material Request ${mr.number}`;
      body = <MrSheet d={detail} mrId={mr.id} />;
      break;
    }
    case "spk":
      if (!detail.spk) notFound();
      title = `SPK ${detail.spk.number}`;
      body = <SpkSheet d={detail} />;
      break;
    case "bapp":
      if (!detail.bapp) notFound();
      title = `BAPP ${detail.bapp.number}`;
      body = <BappSheet d={detail} />;
      break;
  }

  return (
    <div className="min-h-screen bg-cream-200 px-3 py-6 print:bg-white print:p-0">
      <style>{"@page { size: A4; margin: 12mm; }"}</style>
      <PrintToolbar backHref={`/engineering/${detail.job.id}`} title={title} />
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
  return (
    <div className="mt-10 grid gap-6" style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }}>
      {cols.map((c) => (
        <div key={c.label} className="text-center">
          <p className="font-semibold uppercase">{c.label}</p>
          <div className="h-16" />
          <p>
            ( <span className={`${LINE} inline-block min-w-32 px-2`}>{c.name ?? ""}</span> )
          </p>
        </div>
      ))}
    </div>
  );
}

function WoSheet({ d }: { d: EngJobDetail }) {
  const { job } = d;
  const problems = [job.title, ...(job.details ?? "").split("\n").map((s) => s.replace(/^[-•\s]+/, "").trim()).filter(Boolean)];
  return (
    <article className={SHEET}>
      <div className="flex items-end justify-between">
        <h1 className="text-2xl font-bold tracking-wide underline underline-offset-4">WORK ORDER</h1>
        <p>
          NO : <span className={`${LINE} px-2 font-semibold`}>{job.number}</span>
        </p>
      </div>
      <div className="mt-6 grid grid-cols-2 gap-x-8 gap-y-3">
        <Row label="DATE" value={formatTanggal(job.job_date, "long")} />
        <Row label="TIME" value={timeOf(job.created_at)} />
        <Row label="DEPARTMENT" value={departmentLabel(job.department)} />
        <Row label="LOCATION" value={job.location} />
      </div>
      <div className="mt-3 flex gap-2">
        <span className="w-28 shrink-0">PROBLEMS</span>
        <span>:</span>
        <div className="flex-1 space-y-2">
          {[...problems, "", ""].slice(0, Math.max(5, problems.length)).map((p, i) => (
            <p key={i} className={`${LINE} min-h-5 px-1`}>
              {p ? `- ${p}` : ""}
            </p>
          ))}
        </div>
      </div>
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
      <Signatures cols={[{ label: "Requested by,", name: job.requested_by }, { label: "Checked by," }, { label: "Approved by," }]} />
    </article>
  );
}

function MrSheet({ d, mrId }: { d: EngJobDetail; mrId: string }) {
  const mr = d.mrs.find((m) => m.id === mrId)!;
  const rows = [...mr.lines, ...Array.from({ length: Math.max(0, 6 - mr.lines.length) }, () => null)];
  return (
    <article className={SHEET}>
      <div className="flex items-end justify-center gap-6">
        <h1 className="text-3xl font-bold tracking-wide underline underline-offset-4">MATERIAL REQUEST</h1>
        <p>
          NO : <span className={`${LINE} px-2 font-semibold`}>{mr.number}</span>
        </p>
      </div>
      <div className="mt-6 grid grid-cols-2 gap-x-8 gap-y-3">
        <Row label="DATE" value={formatTanggal(mr.mr_date, "long")} />
        <Row label="TIME" value={timeOf(mr.created_at)} />
      </div>
      <div className="mt-3">
        <Row label="WORK ORDER NO" wide value={`${d.job.number} · ${d.job.title}`} />
      </div>
      <table className="mt-5 w-full border-collapse border-2 border-black">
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
              <td className="border-x-2 border-black px-2 py-1.5 text-center">{l ? `${l.quantity.toLocaleString("id-ID")} ${l.unit}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Signatures cols={[{ label: "Requested by,", name: mr.requested_by }, { label: "Checked by,", name: mr.checked_by }, { label: "Approved by," }]} />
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
          {job.number} · {formatTanggal(job.job_date, "long")} · Lokasi: {job.location}
        </p>
      </header>
      <table className="mt-4 w-full border-collapse text-[11.5px]">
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
      <table className="mt-4 w-full border-collapse text-[11.5px]">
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
              <td className="border border-black px-1.5 py-0.5">Subtotal {LETTERS[si]}</td>
              <td className="border border-black px-1.5 py-0.5 text-right tabular-nums">{subtotals[si].toLocaleString("id-ID")}</td>
            </tr>
          ))}
          <tr className="font-bold">
            <td className="border border-black px-1.5 py-1">TOTAL MATERIAL</td>
            <td className="border border-black px-1.5 py-1 text-right tabular-nums">{total.toLocaleString("id-ID")}</td>
          </tr>
        </tbody>
      </table>
      {job.details && (
        <div className="mt-4 text-[11.5px]">
          <p className="font-bold">Catatan:</p>
          <p className="whitespace-pre-line italic">{job.details}</p>
        </div>
      )}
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

function SpkSheet({ d }: { d: EngJobDetail }) {
  const spk = d.spk!;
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
      <table className="mt-4 w-full border-collapse">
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
                  ? ` ke Rekening ${spk.bank_name ?? ""}, No rekening ${spk.bank_account ?? "-"}${spk.bank_holder ? ` atas nama ${spk.bank_holder}` : ""}`
                  : ""}
              </li>
            </ol>
          </li>
          {spk.contact_person && <li>Kontak person : {spk.contact_person}</li>}
          <li className="font-semibold">Waktu pengerjaan : {spk.work_days} Hari setelah tanggal SPK</li>
          <li>TOP : {spk.payment_days} hari setelah Faktur lengkap diterima oleh Finance Pusat</li>
        </ol>
      </section>
      <p className="mt-6">Anyer, {formatTanggal(spk.spk_date, "long")}</p>
      <div className="mt-2 grid grid-cols-3 gap-6 text-center">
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
    </article>
  );
}

function BappSheet({ d }: { d: EngJobDetail }) {
  const { job, bapp, spk } = d;
  const b = bapp!;
  return (
    <article className={SHEET}>
      <header className="text-center">
        <h1 className="text-lg font-bold underline underline-offset-2">BERITA ACARA PENYELESAIAN PEKERJAAN (BAPP)</h1>
        <p>{b.number}</p>
      </header>
      <div className="mt-6 space-y-3">
        <Row label="Tanggal selesai" wide value={formatTanggal(b.completed_date, "long")} />
        <Row label={job.kind === "wo" ? "No. Work Order" : "No. RAB"} wide value={`${job.number} · ${job.title}`} />
        <Row label="Lokasi" wide value={`${job.kind === "wo" ? `${departmentLabel(job.department)} · ` : ""}${job.location}`} />
        <Row label="Dikerjakan oleh" wide value={b.executor === "vendor" ? `Vendor${spk ? ` (${spk.vendor_name}, SPK ${spk.number})` : ""}` : "Sendiri (Engineering)"} />
        <Row label="Pelaksana" wide value={b.worker_name} />
      </div>
      <div className="mt-4">
        <p>Pekerjaan yang sudah diselesaikan:</p>
        <p className="mt-1 min-h-24 whitespace-pre-line border border-black p-2">{b.work_done}</p>
      </div>
      {(b.photoBeforeUrl || b.photoAfterUrl) && (
        <div className="mt-4 grid grid-cols-2 gap-4">
          {[
            { url: b.photoBeforeUrl, label: "Sebelum" },
            { url: b.photoAfterUrl, label: "Sesudah" },
          ].map((p) => (
            <figure key={p.label} className="border border-black p-1">
              {p.url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.url} alt={`Foto ${p.label.toLowerCase()}`} className="aspect-[4/3] w-full object-cover" />
              ) : (
                <div className="flex aspect-[4/3] items-center justify-center text-neutral-500">Tidak ada foto</div>
              )}
              <figcaption className="mt-1 text-center">{p.label}</figcaption>
            </figure>
          ))}
        </div>
      )}
      <p className="mt-4">Dengan ini pekerjaan di atas dinyatakan selesai dan dapat diterima.</p>
      <Signatures
        cols={[
          { label: "Pelaksana,", name: b.worker_name },
          { label: "Dept. Peminta,", name: b.requester_signer },
          { label: "Engineering,", name: b.engineering_signer },
        ]}
      />
    </article>
  );
}
