import Link from "next/link";
import { notFound } from "next/navigation";
import { Printer } from "lucide-react";
import { SetupNeeded } from "@/components/setup-needed";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { formatRp } from "@/lib/format-currency";
import { formatDateTimeWIB, todayISO } from "@/lib/format-date";
import {
  availableActions,
  bappBlocker,
  bappPayment,
  buildBappSuggestedLines,
  buildMrSuggestedLines,
  departmentLabel,
  dueText,
  ENGINEERING_JOBS_HREF,
  formatTanggal,
  isoDateWib,
  isOverdue,
  lineTotal,
  MR_STATUS_LABEL,
  statusLabel,
} from "@/lib/engineering/model";
import { getBappSignerDefaults, getEngAccess, getEngStockSnapshot, getJobDetail, type EngJobDetail } from "@/lib/engineering/queries";
import { cn } from "@/lib/utils";
import { KindTag, ProgressStepper, UrgentTag } from "../parts";
import { JobActions, MrRowActions, type BappPrep, type MrPrep } from "./job-actions";

export const metadata = { title: "Detail pekerjaan Engineering" };

const PRINT_LINK =
  "inline-flex min-h-10 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3.5 text-sm font-semibold text-navy-700 hover:bg-cream-100";

export default async function EngineeringJobPage({ params }: { params: Promise<{ id: string }> }) {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (!me?.propertyId) return <SetupNeeded />;
  const access = await getEngAccess(me);
  if (!access.schemaReady || !access.canView) notFound();
  const { id } = await params;
  const detail = await getJobDetail(me.propertyId, id);
  if (!detail) notFound();

  const today = todayISO();
  const { job, mrs, spks, bapp } = detail;
  const hasSpk = spks.length > 0;
  const hasOpenMr = mrs.some((m) => m.status !== "barang_datang");
  const actions = access.canEngineer
    ? availableActions({ kind: job.kind, status: job.status, executor: job.executor, hasOpenMr, hasSpk, spkCount: spks.length })
    : [];
  const needStock = access.canEngineer && (actions.includes("use_stock") || (actions.includes("create_bapp") && !hasSpk && detail.stockUsage.length > 0));
  const stockSnapshot = needStock ? await getEngStockSnapshot(me.propertyId, today) : null;
  const stockItems = actions.includes("use_stock") ? (stockSnapshot?.items ?? []) : [];
  const stockMonthMode = stockSnapshot?.monthMode ?? null;
  const latestMrDate = mrs.reduce<string | null>((max, m) => (!max || m.mr_date > max ? m.mr_date : max), null);
  const latestSpkDate = spks.reduce<string | null>((max, s) => (!max || s.spk_date > max ? s.spk_date : max), null);
  const uniqueVendors = [...new Set(spks.map((s) => s.vendor_name.trim()).filter(Boolean))];
  const mrPrep: MrPrep | null =
    actions.includes("create_mr") && mrs.length === 0
      ? job.kind === "rab" && detail.rabLines.length > 0
        ? buildMrSuggestedLines(detail.rabLines)
        : job.kind === "wo" && detail.woLines.length > 0
          ? buildMrSuggestedLines(detail.woLines)
          : null
      : null;
  const bappPrep: BappPrep | null = actions.includes("create_bapp")
    ? {
        hasSpk,
        spkNumbers: spks.map((s) => s.number),
        spkDate: latestSpkDate,
        latestMrDate,
        workTitle: spks.length === 1 ? spks[0].work_title : job.title,
        workerName: uniqueVendors.length > 0 ? uniqueVendors.join(", ").slice(0, 120) : "Team Engineering",
        spkLines: spks.flatMap((s) => s.lines.map((l) => ({ scope: l.scope, quantity: l.quantity, unit: l.unit, unitPrice: l.unit_price }))),
        // Tanpa SPK: barang dari MR dan dari gudang langsung jadi baris; bila kosong, ambil rincian barang WO.
        suggestedLines: hasSpk
          ? []
          : buildBappSuggestedLines({
              mrs,
              stockUsage: detail.stockUsage,
              woLines: detail.woLines,
              priceByCode: stockSnapshot?.priceByCode,
            }),
        signers: await getBappSignerDefaults(me.propertyId, job.department),
        departmentLabel: job.department ? departmentLabel(job.department, job.department_other) : null,
      }
    : null;
  const late = isOverdue(job, today);
  const blocker = job.status === "dikerjakan" ? bappBlocker({ status: job.status, executor: job.executor, hasSpk, hasOpenMr }) : null;

  return (
    <div className="w-full space-y-5">
      <Link href={ENGINEERING_JOBS_HREF} className="text-sm font-semibold text-navy-600 underline-offset-4 hover:underline">
        Kembali ke daftar pekerjaan
      </Link>

      <header className="skeuo-card p-4 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <KindTag kind={job.kind} />
              {job.classification === "urgent" && <UrgentTag />}
              <span className="text-base font-semibold tabular-nums text-navy-600">{job.number}</span>
            </div>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-navy-900 md:text-3xl">{job.title}</h1>
            <p className="mt-1 text-base text-navy-600">
              {job.department ? `${departmentLabel(job.department, job.department_other)} · ` : ""}
              {job.location}
            </p>
          </div>
          <div className="text-left sm:text-right">
            <p className="text-sm text-navy-500">{job.status === "selesai" ? "Selesai" : job.kind === "wo" ? "Batas selesai" : "Target selesai"}</p>
            <p className={cn("text-lg font-bold", late ? "text-ember-700" : "text-navy-900")}>
              {job.status === "selesai" ? formatTanggal(bapp?.completed_date ?? isoDateWib(job.completed_at)) : dueText(job, today)}
            </p>
            <Link href={`/cetak/engineering/${job.kind}/${job.id}`} target="_blank" className={cn(PRINT_LINK, "mt-2")}>
              <Printer className="h-4 w-4" aria-hidden />
              Cetak {job.kind === "wo" ? "WO" : "RAB"}
            </Link>
          </div>
        </div>
        <div className="mt-6 border-t border-cream-200 pt-5">
          <ProgressStepper kind={job.kind} status={job.status} />
        </div>
      </header>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-5">
          <Rincian detail={detail} />
          <Dokumen detail={detail} canEngineer={access.canEngineer} />
        </div>

        <aside className="space-y-5">
          {access.canEngineer && job.status !== "selesai" && (
            <section className="skeuo-card p-4 md:p-5" aria-labelledby="langkah">
              <h2 id="langkah" className="text-lg font-bold text-navy-900">
                Langkah berikutnya
              </h2>
              <p className="mt-1 text-sm text-navy-600">Sekarang: {statusLabel(job.kind, job.status)}</p>
              {blocker && <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-950">{blocker}</p>}
              <JobActions
                job={{
                  id: job.id,
                  version: job.version,
                  kind: job.kind,
                  status: job.status,
                  jobDate: job.job_date,
                  title: job.title,
                  location: job.location,
                  hasSpk,
                }}
                actions={actions}
                stockItems={stockItems}
                stockMonthMode={stockMonthMode}
                today={today}
                username={me.username}
                mrPrep={mrPrep}
                bappPrep={bappPrep}
              />
            </section>
          )}
          {!access.canEngineer && job.status !== "selesai" && (
            <p className="skeuo-card p-4 text-sm text-navy-600">Langkah pekerjaan dikerjakan oleh akun Engineering. Halaman ini menampilkan progresnya.</p>
          )}
          <Riwayat detail={detail} />
        </aside>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-navy-500">{label}</dt>
      <dd className="mt-0.5 text-base text-navy-900">{children}</dd>
    </div>
  );
}

function Rincian({ detail }: { detail: EngJobDetail }) {
  const { job, rabLines, woLines } = detail;
  const sections = [...new Set(rabLines.map((l) => l.section))];
  const total = rabLines.reduce((s, l) => s + lineTotal({ quantity: l.volume, unitPrice: l.unit_price }), 0);
  const woTotal = woLines.reduce((s, l) => s + lineTotal({ quantity: l.quantity, unitPrice: l.unit_price }), 0);
  return (
    <section className="skeuo-card p-4 md:p-6" aria-labelledby="rincian">
      <h2 id="rincian" className="text-lg font-bold text-navy-900">
        Rincian {job.kind === "wo" ? "WO" : "RAB"}
      </h2>
      <dl className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Tanggal">{formatTanggal(job.job_date)}</Field>
        {job.kind === "wo" ? (
          <>
            <Field label="Departemen">{departmentLabel(job.department, job.department_other)}</Field>
            <Field label="Klasifikasi">{job.classification === "urgent" ? "Urgent" : "Normal"}</Field>
            <Field label="Diminta oleh">{job.requested_by ?? "-"}</Field>
          </>
        ) : (
          <>
            {job.department && <Field label="Departemen">{departmentLabel(job.department, job.department_other)}</Field>}
            <Field label="Kode gambar">{job.drawing_code ?? "-"}</Field>
            <Field label="Dimensi">{job.dimension ?? "-"}</Field>
          </>
        )}
        <Field label="Pelaksana">{job.executor === "vendor" ? "Vendor" : job.executor === "sendiri" ? "Dikerjakan sendiri" : "Belum ditentukan"}</Field>
        <Field label="Dibuat oleh">{job.created_by}</Field>
      </dl>
      {job.details && (
        <div className="mt-4">
          <p className="text-sm text-navy-500">{job.kind === "wo" ? "Rincian masalah" : "Catatan"}</p>
          <p className="mt-0.5 whitespace-pre-line text-base text-navy-900">{job.details}</p>
        </div>
      )}

      {job.kind === "wo" && woLines.length > 0 && (
        <div className="mt-5 overflow-x-auto rounded-xl border border-cream-200">
          <table className="w-full min-w-[600px] text-left text-sm">
            <thead className="bg-cream-100 text-xs font-semibold text-navy-600">
              <tr>
                <th className="w-10 px-3 py-2 text-center">No</th>
                <th className="px-3 py-2">Nama barang</th>
                <th className="px-3 py-2 text-right">Qty</th>
                <th className="px-3 py-2">Satuan</th>
                <th className="px-3 py-2 text-right">Unit price</th>
                <th className="px-3 py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-cream-200">
              {woLines.map((l) => (
                <tr key={l.line_no} className="text-navy-800">
                  <td className="px-3 py-2 text-center tabular-nums text-navy-500">{l.line_no}</td>
                  <td className="px-3 py-2">{l.description}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{l.quantity.toLocaleString("id-ID")}</td>
                  <td className="px-3 py-2">{l.unit}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatRp(l.unit_price)}</td>
                  <td className="px-3 py-2 text-right font-semibold tabular-nums text-navy-900">
                    {formatRp(lineTotal({ quantity: l.quantity, unitPrice: l.unit_price }))}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t-2 border-navy-800 bg-cream-100">
              <tr>
                <td colSpan={5} className="px-3 py-2.5 text-right font-bold text-navy-900">
                  Total keseluruhan
                </td>
                <td className="px-3 py-2.5 text-right font-bold tabular-nums text-navy-900">{formatRp(woTotal)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {job.kind === "rab" && rabLines.length > 0 && (
        <div className="mt-5 overflow-x-auto rounded-xl border border-cream-200">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="bg-cream-100 text-xs font-semibold text-navy-600">
              <tr>
                <th className="px-3 py-2">Uraian material</th>
                <th className="px-3 py-2">Spesifikasi</th>
                <th className="px-3 py-2 text-right">Volume</th>
                <th className="px-3 py-2">Satuan</th>
                <th className="px-3 py-2 text-right">Harga satuan</th>
                <th className="px-3 py-2 text-right">Jumlah</th>
              </tr>
            </thead>
            {sections.map((sec) => {
              const lines = rabLines.filter((l) => l.section === sec);
              const sub = lines.reduce((s, l) => s + lineTotal({ quantity: l.volume, unitPrice: l.unit_price }), 0);
              return (
                <tbody key={sec} className="border-t border-cream-200">
                  <tr>
                    <th colSpan={6} className="bg-white px-3 pt-3 text-left text-sm font-bold text-navy-900">
                      {sec}
                    </th>
                  </tr>
                  {lines.map((l) => (
                    <tr key={l.line_no} className="text-navy-800">
                      <td className="px-3 py-1.5">{l.description}</td>
                      <td className="px-3 py-1.5 text-navy-600">{l.specification ?? "-"}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{l.volume.toLocaleString("id-ID")}</td>
                      <td className="px-3 py-1.5">{l.unit}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatRp(l.unit_price)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatRp(lineTotal({ quantity: l.volume, unitPrice: l.unit_price }))}</td>
                    </tr>
                  ))}
                  <tr>
                    <td colSpan={5} className="px-3 pb-3 pt-1 text-right text-sm text-navy-600">
                      Subtotal
                    </td>
                    <td className="px-3 pb-3 pt-1 text-right font-semibold tabular-nums text-navy-900">{formatRp(sub)}</td>
                  </tr>
                </tbody>
              );
            })}
            <tfoot className="border-t-2 border-navy-800 bg-cream-100">
              <tr>
                <td colSpan={5} className="px-3 py-2.5 text-right font-bold text-navy-900">
                  Total material
                </td>
                <td className="px-3 py-2.5 text-right font-bold tabular-nums text-navy-900">{formatRp(total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

function Dokumen({ detail, canEngineer }: { detail: EngJobDetail; canEngineer: boolean }) {
  const { job, mrs, spks, bapp, stockUsage } = detail;
  const empty = mrs.length === 0 && spks.length === 0 && !bapp && stockUsage.length === 0;
  return (
    <section className="skeuo-card p-4 md:p-6" aria-labelledby="dokumen">
      <h2 id="dokumen" className="text-lg font-bold text-navy-900">
        Dokumen terkait
      </h2>
      {empty && <p className="mt-2 text-base text-navy-600">Belum ada MR, SPK, BAPP, atau pemakaian stok.</p>}

      <div className="mt-3 space-y-3">
        {stockUsage.length > 0 && (
          <article className="rounded-xl border border-cream-200 bg-white p-4">
            <h3 className="text-base font-bold text-navy-900">Pakai stok gudang Engineering</h3>
            <ul className="mt-2 space-y-1 text-sm text-navy-800">
              {stockUsage.map((u, i) => (
                <li key={`${u.item_code}-${i}`} className="flex justify-between gap-3">
                  <span className="min-w-0 truncate">{u.item_name}</span>
                  <span className="shrink-0 tabular-nums">
                    {u.quantity.toLocaleString("id-ID")} {u.unit ?? ""} · {formatTanggal(u.movement_date)}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-navy-500">Tercatat juga di Daily Inventory Engineering dengan catatan {job.number}.</p>
          </article>
        )}

        {mrs.map((mr) => (
          <article key={mr.id} className="rounded-xl border border-cream-200 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-navy-900">MR {mr.number}</h3>
                <p className="text-sm text-navy-600">
                  {formatTanggal(mr.mr_date)} · diminta {mr.requested_by}
                  {mr.checked_by ? ` · dicek ${mr.checked_by}` : ""}
                </p>
              </div>
              <span
                className={cn(
                  "rounded-full px-2.5 py-1 text-sm font-semibold",
                  mr.status === "menunggu_acc" ? "bg-amber-50 text-amber-800" : mr.status === "acc" ? "bg-cream-200 text-navy-700" : "bg-emerald-50 text-emerald-700",
                )}
              >
                {MR_STATUS_LABEL[mr.status]}
              </span>
            </div>
            <ul className="mt-2 space-y-1 text-sm text-navy-800">
              {mr.lines.map((l) => (
                <li key={l.line_no} className="flex justify-between gap-3">
                  <span className="min-w-0">
                    {l.description}
                    {l.art_no ? <span className="text-navy-500"> · Art {l.art_no}</span> : null}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {l.quantity.toLocaleString("id-ID")} {l.unit}
                  </span>
                </li>
              ))}
            </ul>
            {mr.photoUrl && (
              <a href={mr.photoUrl} target="_blank" rel="noreferrer" className="mt-3 inline-block text-sm font-semibold text-navy-700 underline underline-offset-4">
                Lihat foto MR bertanda tangan
              </a>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <Link href={`/cetak/engineering/mr/${job.id}?mr=${mr.id}`} target="_blank" className={PRINT_LINK}>
                <Printer className="h-4 w-4" aria-hidden />
                Cetak MR
              </Link>
              {canEngineer && <MrRowActions mrId={mr.id} jobId={job.id} status={mr.status} number={mr.number} />}
            </div>
          </article>
        ))}

        {spks.map((spk) => (
          <article key={spk.id} className="rounded-xl border border-cream-200 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-navy-900">SPK {spk.number}</h3>
                <p className="text-sm text-navy-600">
                  {formatTanggal(spk.spk_date)} · {spk.vendor_name} · {spk.work_title}
                </p>
              </div>
              <p className="text-base font-bold tabular-nums text-navy-900">
                {formatRp(spk.lines.reduce((s, l) => s + lineTotal({ quantity: l.quantity, unitPrice: l.unit_price }), 0))}
              </p>
            </div>
            <Link href={`/cetak/engineering/spk/${job.id}?spk=${spk.id}`} target="_blank" className={cn(PRINT_LINK, "mt-3")}>
              <Printer className="h-4 w-4" aria-hidden />
              Cetak SPK
            </Link>
          </article>
        ))}

        {bapp && (
          <article className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
            <h3 className="text-base font-bold text-navy-900">BAPP {bapp.number}</h3>
            <p className="text-sm text-navy-600">
              Selesai {formatTanggal(bapp.completed_date)} · pelaksana {bapp.worker_name}
            </p>
            <p className="mt-2 whitespace-pre-line text-sm text-navy-800">{bapp.work_done}</p>
            {bapp.lines.length > 0 &&
              (() => {
                const pay = bappPayment(bapp.lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unit_price })), bapp.pph23);
                if (pay.total <= 0) {
                  return <p className="mt-2 text-sm text-navy-600">Tanpa biaya (Rp 0)</p>;
                }
                return (
                  <p className="mt-2 text-sm text-navy-700">
                    Total {formatRp(pay.total)}
                    {bapp.pph23 ? ` · PPh 23 ${formatRp(pay.pph23)} · dibayar ` : " · tanpa PPh 23 · dibayar "}
                    <strong className="tabular-nums text-navy-900">{formatRp(pay.net)}</strong>
                  </p>
                );
              })()}
            {(bapp.photoBeforeUrl || bapp.photoAfterUrl) && (
              <div className="mt-3 grid grid-cols-2 gap-3">
                {[
                  { url: bapp.photoBeforeUrl, label: "Sebelum" },
                  { url: bapp.photoAfterUrl, label: "Sesudah" },
                ].map((p) =>
                  p.url ? (
                    <a key={p.label} href={p.url} target="_blank" rel="noreferrer" className="block">
                      {/* Signed URL from private storage; next/image would need the storage host whitelisted for no gain here. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={p.url} alt={`Foto ${p.label.toLowerCase()} pekerjaan`} className="aspect-[4/3] w-full rounded-lg object-cover" />
                      <span className="mt-1 block text-xs text-navy-600">{p.label}</span>
                    </a>
                  ) : null,
                )}
              </div>
            )}
            <Link href={`/cetak/engineering/bapp/${job.id}`} target="_blank" className={cn(PRINT_LINK, "mt-3")}>
              <Printer className="h-4 w-4" aria-hidden />
              Cetak BAPP
            </Link>
          </article>
        )}
      </div>
    </section>
  );
}

function Riwayat({ detail }: { detail: EngJobDetail }) {
  return (
    <section className="skeuo-card p-4 md:p-5" aria-labelledby="riwayat">
      <h2 id="riwayat" className="text-lg font-bold text-navy-900">
        Riwayat
      </h2>
      <ol className="mt-3 space-y-0">
        {[...detail.events].reverse().map((ev, i, all) => (
          <li key={ev.id} className="relative flex gap-3 pb-4 last:pb-0">
            {i < all.length - 1 && <span aria-hidden className="absolute left-[5px] top-3 h-full w-0.5 bg-cream-300" />}
            <span aria-hidden className={cn("relative mt-1.5 h-3 w-3 shrink-0 rounded-full", i === 0 ? "bg-navy-800" : "bg-cream-400")} />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-navy-900">{ev.message}</p>
              <p className="text-xs text-navy-500">
                {ev.username} · {formatDateTimeWIB(ev.created_at)}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
