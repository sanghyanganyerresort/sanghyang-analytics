import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Printer } from "lucide-react";
import { SetupNeeded } from "@/components/setup-needed";
import {
  canViewAllWorkOrders,
  canViewRequesterWorkOrder,
  formatDisplayUsername,
  isDashboardOnlyUser,
  isStrictDataSheetsOnlyUser,
} from "@/lib/auth/capabilities";
import { currentUser } from "@/lib/auth/role";
import { isSupabaseConfigured } from "@/lib/config";
import { formatRp } from "@/lib/format-currency";
import { formatDateTimeWIB, todayISO } from "@/lib/format-date";
import {
  availableActions,
  bappBlocker,
  bappPayment,
  buildBappLines,
  buildMrSuggestedLines,
  DAILY_INVENTORY_HREF,
  dailyInventoryBackHref,
  departmentLabel,
  dueText,
  formatTanggal,
  isoDateWib,
  isJobPrintable,
  isOverdue,
  lineTotal,
  MR_STATUS_LABEL,
  MY_WORK_ORDERS_HREF,
  requesterDueText,
  requesterStatusLabel,
  statusLabel,
  stepPosition,
} from "@/lib/engineering/model";
import {
  getBappSignerDefaults,
  getEngAccess,
  getEngStockSnapshot,
  getJobDetail,
  getMyWorkOrderDetail,
  type EngEvent,
  type EngJob,
  type EngJobDetail,
} from "@/lib/engineering/queries";
import { cn } from "@/lib/utils";
import { BackLink, BackToDailyInventory, KindTag, ProgressStepper, UrgentTag } from "../parts";
import { JobActions, type BappPrep, type MrPrep } from "./job-actions";

export const metadata = { title: "Detail pekerjaan Engineering" };

const PRINT_LINK =
  "inline-flex min-h-11 items-center gap-1.5 rounded-full border border-cream-300 bg-white px-3.5 text-sm font-semibold text-navy-700 hover:bg-cream-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300";

export default async function EngineeringJobPage({ params }: { params: Promise<{ id: string }> }) {
  if (!isSupabaseConfigured()) return <SetupNeeded />;
  const me = await currentUser();
  if (!me?.propertyId) return <SetupNeeded />;
  if (isDashboardOnlyUser(me.username)) redirect("/");
  if (isStrictDataSheetsOnlyUser(me.username)) redirect("/data-sheets");
  const access = await getEngAccess(me);
  if (!access.schemaReady) notFound();
  const { id } = await params;
  if (!access.canView) {
    // Peminta tanpa hak lihat semua WO hanya membuka WO buatan sendiri atau rekan 1 divisinya, tanpa dokumen & harga Engineering.
    if (!access.canCreateWo) notFound();
    const own = await getMyWorkOrderDetail(me.propertyId, id, me.username);
    if (!own || own.job.kind !== "wo" || !canViewRequesterWorkOrder(me.username, own.job.created_by)) notFound();
    return <RequesterWorkOrder job={own.job} events={own.events} today={todayISO()} />;
  }
  const detail = await getJobDetail(me.propertyId, id);
  if (!detail) notFound();

  const today = todayISO();
  const { job, mrs, spks, bapp } = detail;
  const hasSpk = spks.length > 0;
  const hasOpenMr = mrs.some((m) => m.status !== "barang_datang");
  // Bukti pekerjaan WO (stok, MR datang, SPK, atau alasan tanpa barang) menentukan kapan BAPP boleh dibuat.
  const workRecord = {
    hasSpk,
    hasStockUsage: detail.stockUsage.length > 0,
    hasArrivedMr: mrs.some((m) => m.status === "barang_datang"),
    noMaterialReason: job.no_material_reason ?? null,
  };
  const actions = access.canEngineer
    ? availableActions({ kind: job.kind, status: job.status, executor: job.executor, hasOpenMr, spkCount: spks.length, ...workRecord })
    : [];
  // Harga rata-rata gudang juga dibutuhkan saat ada SPK: barang gudang ditambahkan ke BAPP sesudah baris SPK.
  const needStock = access.canEngineer && (actions.includes("use_stock") || (actions.includes("create_bapp") && detail.stockUsage.length > 0));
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
  const bappLines = actions.includes("create_bapp")
    ? buildBappLines({ spks, mrs, stockUsage: detail.stockUsage, woLines: detail.woLines, priceByCode: stockSnapshot?.priceByCode })
    : null;
  const bappPrep: BappPrep | null = bappLines
    ? {
        hasSpk,
        spkNumbers: spks.map((s) => s.number),
        spkDate: latestSpkDate,
        latestMrDate,
        workTitle: spks.length === 1 ? spks[0].work_title : job.title,
        workerName: uniqueVendors.length > 0 ? uniqueVendors.join(", ").slice(0, 120) : "Team Engineering",
        spkLines: bappLines.spkLines,
        // Tanpa SPK: barang dari MR dan gudang (atau rincian barang WO) jadi rincian BAPP yang bisa diubah.
        suggestedLines: bappLines.editableLines,
        // Dengan SPK: barang dari hotel disusun database; formulir hanya mengisi harganya.
        materialLines: bappLines.materialLines,
        signers: await getBappSignerDefaults(me.propertyId, job.department),
        departmentLabel: job.department ? departmentLabel(job.department, job.department_other) : null,
      }
    : null;
  const blocker = job.status === "dikerjakan" ? bappBlocker({ kind: job.kind, status: job.status, executor: job.executor, hasOpenMr, ...workRecord }) : null;

  const showHistoryBack = job.kind === "wo" && (access.canCreateWo || access.isAdmin || canViewAllWorkOrders(me.username));

  return (
    <div className="w-full space-y-5">
      <div className="flex flex-wrap items-center gap-2.5">
        {showHistoryBack && <BackLink href={MY_WORK_ORDERS_HREF}>Kembali ke Riwayat WO</BackLink>}
        <BackToDailyInventory href={dailyInventoryBackHref(true)} />
      </div>

      <JobHeader job={job} today={today} completedDate={bapp?.completed_date ?? null} printable={isJobPrintable(job)} />

      <Rincian job={job} rabLines={detail.rabLines} woLines={detail.woLines} />

      {/* Tetap tampil setelah selesai: pesan berhasil BAPP dan tombol Cetak BAPP ada di sini. */}
      {access.canEngineer && (
        <section className="skeuo-card p-4 md:p-6" aria-labelledby="tindakan">
          <h2 id="tindakan" className="text-lg font-bold text-navy-900">
            Tindakan Engineering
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
            stockPendingAutoOpen={stockSnapshot?.pendingAutoOpen}
            stockSourcePeriodMonth={stockSnapshot?.sourcePeriodMonth}
            today={today}
            username={me.username}
            mrPrep={mrPrep}
            bappPrep={bappPrep}
            openMrs={mrs.filter((m) => m.status !== "barang_datang").map((m) => ({ id: m.id, number: m.number, status: m.status }))}
          />
        </section>
      )}
      {!access.canEngineer && job.status !== "selesai" && (
        <p className="skeuo-card p-4 text-sm text-navy-600">Langkah pekerjaan dikerjakan oleh akun Engineering. Halaman ini menampilkan progresnya.</p>
      )}

      <Dokumen detail={detail} />
      <Riwayat events={detail.events} />
    </div>
  );
}

/** Peminta melihat progres WO-nya saja: tanpa langkah Engineering, dokumen terkait, maupun tombol cetak. */
function RequesterWorkOrder({ job, events, today }: { job: EngJob; events: EngEvent[]; today: string }) {
  return (
    <div className="w-full space-y-5">
      <div className="flex flex-wrap items-center gap-2.5">
        <BackLink href={MY_WORK_ORDERS_HREF}>Kembali ke Riwayat WO</BackLink>
        <BackToDailyInventory href={DAILY_INVENTORY_HREF} />
      </div>
      <JobHeader job={job} today={today} completedDate={null} printable={false} requester />
      <Rincian job={job} rabLines={[]} woLines={[]} />
      <Riwayat events={events} />
    </div>
  );
}

function JobHeader({
  job,
  today,
  completedDate,
  printable,
  requester = false,
}: {
  job: EngJob;
  today: string;
  completedDate: string | null;
  printable: boolean;
  /** Peminta membaca nama tahap bahasa sehari-hari, bukan istilah Engineering. */
  requester?: boolean;
}) {
  const late = isOverdue(job, today);
  const pos = stepPosition(job.kind, job.status);
  return (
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
            {job.status === "selesai"
              ? formatTanggal(completedDate ?? isoDateWib(job.completed_at))
              : requester
                ? requesterDueText(job, today)
                : dueText(job, today)}
          </p>
          {printable && (
            <Link href={`/cetak/engineering/${job.kind}/${job.id}`} target="_blank" className={cn(PRINT_LINK, "mt-2")}>
              <Printer className="h-4 w-4" aria-hidden />
              Cetak {job.kind === "wo" ? "WO" : "RAB"}
            </Link>
          )}
        </div>
      </div>
      <div className="mt-6 border-t border-cream-200 pt-5">
        <p className="mb-3 text-sm font-semibold text-navy-700">
          Langkah {pos.index} dari {pos.total} · {requester ? requesterStatusLabel(job.kind, job.status) : statusLabel(job.kind, job.status)}
        </p>
        <ProgressStepper kind={job.kind} status={job.status} requester={requester} />
      </div>
    </header>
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

function Rincian({ job, rabLines, woLines }: { job: EngJob; rabLines: EngJobDetail["rabLines"]; woLines: EngJobDetail["woLines"] }) {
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
            <Field label="Masuk">{formatDateTimeWIB(job.created_at)}</Field>
            <Field label="Departemen">{departmentLabel(job.department, job.department_other)}</Field>
            <Field label="Klasifikasi">{job.classification === "urgent" ? "Urgent" : "Normal"}</Field>
            <Field label="Diminta oleh">{job.requested_by ?? "-"}</Field>
            <Field label="Tgl Terima">{job.received_at ? formatDateTimeWIB(job.received_at) : "Belum diterima Engineering"}</Field>
          </>
        ) : (
          <>
            {job.department && <Field label="Departemen">{departmentLabel(job.department, job.department_other)}</Field>}
            <Field label="Kode gambar">{job.drawing_code ?? "-"}</Field>
            <Field label="Dimensi">{job.dimension ?? "-"}</Field>
          </>
        )}
        <Field label="Pelaksana">{job.executor === "vendor" ? "Vendor" : job.executor === "sendiri" ? "Dikerjakan sendiri" : "Belum ditentukan"}</Field>
        <Field label="Dibuat oleh">{formatDisplayUsername(job.created_by)}</Field>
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

/**
 * Ringkasan biaya BAPP. Dengan SPK, jasa vendor (dasar PPh 23 dan yang dibayarkan ke vendor) dipisah dari barang hotel,
 * lalu keduanya dijumlah menjadi total biaya pekerjaan (pemilik, 11 Des 2026).
 */
function BappCost({ bapp, hasSpk }: { bapp: NonNullable<EngJobDetail["bapp"]>; hasSpk: boolean }) {
  const pay = bappPayment(
    bapp.lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unit_price, source: l.source })),
    bapp.pph23,
  );
  if (pay.jobTotal <= 0) return <p className="mt-2 text-sm text-navy-600">Tanpa biaya (Rp 0)</p>;
  if (!hasSpk) {
    return (
      <p className="mt-2 text-sm text-navy-700">
        Total biaya pekerjaan {formatRp(pay.total)}
        {bapp.pph23 ? ` · PPh 23 ${formatRp(pay.pph23)} · dibayar ` : " · tanpa PPh 23 · dibayar "}
        <strong className="tabular-nums text-navy-900">{formatRp(pay.net)}</strong>
      </p>
    );
  }
  return (
    <dl className="mt-2 space-y-0.5 text-sm text-navy-700">
      <div className="flex justify-between gap-3">
        <dt>Jasa vendor (SPK)</dt>
        <dd className="tabular-nums">{formatRp(pay.total)}</dd>
      </div>
      <div className="flex justify-between gap-3">
        <dt>{bapp.pph23 ? "PPh 23 (2%)" : "Tanpa PPh 23"}</dt>
        <dd className="tabular-nums">{bapp.pph23 ? `- ${formatRp(pay.pph23)}` : "-"}</dd>
      </div>
      <div className="flex justify-between gap-3 font-semibold text-navy-900">
        <dt>Dibayarkan ke vendor</dt>
        <dd className="tabular-nums">{formatRp(pay.net)}</dd>
      </div>
      {pay.materialTotal > 0 && (
        <div className="flex justify-between gap-3">
          <dt>Biaya barang dari hotel (tidak dibayar ke vendor)</dt>
          <dd className="tabular-nums">{formatRp(pay.materialTotal)}</dd>
        </div>
      )}
      <div className="flex justify-between gap-3 border-t border-emerald-200 pt-0.5 font-semibold text-navy-900">
        <dt>Total biaya pekerjaan</dt>
        <dd className="tabular-nums">{formatRp(pay.jobTotal)}</dd>
      </div>
    </dl>
  );
}

/** Arsip dokumen; tombol lanjut MR ada di Tindakan Engineering supaya tidak ganda. */
function Dokumen({ detail }: { detail: EngJobDetail }) {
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
            {bapp.lines.length > 0 && <BappCost bapp={bapp} hasSpk={spks.length > 0} />}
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

function Riwayat({ events }: { events: EngEvent[] }) {
  return (
    <section className="skeuo-card p-4 md:p-5" aria-labelledby="riwayat">
      <h2 id="riwayat" className="text-lg font-bold text-navy-900">
        Riwayat
      </h2>
      <ol className="mt-3 space-y-0">
        {[...events].reverse().map((ev, i, all) => (
          <li key={ev.id} className="relative flex gap-3 pb-4 last:pb-0">
            {i < all.length - 1 && <span aria-hidden className="absolute left-[5px] top-3 h-full w-0.5 bg-cream-300" />}
            <span aria-hidden className={cn("relative mt-1.5 h-3 w-3 shrink-0 rounded-full", i === 0 ? "bg-navy-800" : "bg-cream-400")} />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-navy-900">{ev.message}</p>
              <p className="text-xs text-navy-500">
                {formatDisplayUsername(ev.username)} · {formatDateTimeWIB(ev.created_at)}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
