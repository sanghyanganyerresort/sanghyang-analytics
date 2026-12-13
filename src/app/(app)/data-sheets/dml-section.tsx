"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CalendarPlus, CheckCircle2, Download, RefreshCw, ShieldCheck, X } from "lucide-react";
import { DataTable } from "@/components/ui/data-table";
import { DateInputID } from "@/components/ui/date-input-id";
import { createDmlWebSheet } from "@/lib/actions/dml-web";
import { formatRp } from "@/lib/format-currency";
import { formatDateID, formatDateTimeWIB, todayISO } from "@/lib/format-date";
import type { SheetAuditLogsResult } from "@/lib/sheets/audit-log";
import { buildDmlCsv, suggestNewDmlDate } from "@/lib/sheets/dml-web-input";
import type { DmlCatalogRow, DmlLineRow, DmlSheetSummary, DmlWebMeta } from "@/lib/sheets/queries";
import { AuditLogModal } from "./audit-log-modal";
import { DmlWebEditor } from "./dml-web-editor";

const PILL = "min-h-11 rounded-lg px-4 py-2 text-base font-bold transition";
const pill = (on: boolean) => `${PILL} ${on ? "bg-navy-800 text-white shadow" : "text-slate-600 hover:text-slate-900"}`;

/**
 * DML (Daily Market List):
 * - Lembar web baru: pilih tanggal langsung di atas lalu klik "Buka Tanggal" tanpa popup salin yang rumit.
 * - Lembar tarikan Google Sheet (misalnya November): tetap bisa dibuka per tanggal untuk mengecek kelengkapan data.
 */
export function DmlSection({
  sheets,
  selected,
  lines,
  syncedAt,
  webMeta,
  auditLogs,
  catalogRows = [],
  autoOpening = false,
  todayIso,
  canEdit = false,
  readOnly = false,
}: {
  sheets: DmlSheetSummary[];
  selected: DmlSheetSummary | undefined;
  lines: DmlLineRow[];
  syncedAt?: string | null;
  webMeta?: DmlWebMeta;
  auditLogs?: SheetAuditLogsResult;
  catalogRows?: DmlCatalogRow[];
  autoOpening?: boolean;
  todayIso?: string;
  canEdit?: boolean;
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [compareName, setCompareName] = useState("");
  const [sheetView, setSheetView] = useState<"input" | "ringkasan" | "daftar">("input");
  const [archiveOutletSelection, setArchiveOutletSelection] = useState<{ sheet: string; outlet: string }>({
    sheet: "",
    outlet: "ALL",
  });
  const [showAuditModal, setShowAuditModal] = useState<boolean>(false);

  const webSheets = useMemo(
    () => sheets.filter((s) => webMeta?.sheetModes[s.sheet_name] === "web"),
    [sheets, webMeta],
  );
  const archiveSheets = useMemo(
    () => sheets.filter((s) => webMeta?.sheetModes[s.sheet_name] !== "web"),
    [sheets, webMeta],
  );

  // Periksa seluruh lembar (web + arsip sheet) agar tanggal saran tidak menabrak arsip Google Sheet yang terkunci.
  const [newDate, setNewDate] = useState(() =>
    suggestNewDmlDate(
      sheets.map((s) => s.list_date),
      todayIso ?? todayISO(),
    ),
  );
  const [feedback, setFeedback] = useState<{ ok?: string; error?: string } | null>(null);

  const isWebSheet = Boolean(selected && webMeta?.schemaReady && webMeta.sheetModes[selected.sheet_name] === "web");
  const compare = sheets.find((s) => s.sheet_name === compareName && s.sheet_name !== selected?.sheet_name) ?? null;

  const pick = (name: string) =>
    startTransition(() => router.push(`/data-sheets?dml=${encodeURIComponent(name)}&tab=dml`, { scroll: false }));

  const outlets = useMemo(() => selected?.outlets.filter((o) => o.outlet !== "MR") ?? [], [selected]);
  const hasMr = selected?.outlets.some((o) => o.outlet === "MR") ?? false;
  const selectedUpdated = selected ? (webMeta?.sheetUpdatedAt[selected.sheet_name] ?? null) : null;

  const showWebEditor = isWebSheet;
  const activeTab: "input" | "ringkasan" | "daftar" = showWebEditor
    ? sheetView === "ringkasan"
      ? "ringkasan"
      : "input"
    : sheetView === "daftar"
      ? "daftar"
      : "ringkasan";

  const archiveOutlets = useMemo(() => {
    const names = new Set<string>();
    for (const l of lines) if (l.outlet) names.add(l.outlet);
    return [...names];
  }, [lines]);

  const currentSheetKey = selected?.sheet_name ?? "";
  const archiveOutlet =
    archiveOutletSelection.sheet === currentSheetKey &&
    (archiveOutletSelection.outlet === "ALL" || archiveOutlets.includes(archiveOutletSelection.outlet))
      ? archiveOutletSelection.outlet
      : "ALL";
  const setArchiveOutlet = (outlet: string) => setArchiveOutletSelection({ sheet: currentSheetKey, outlet });

  const archiveLines = useMemo(
    () => (archiveOutlet === "ALL" ? lines : lines.filter((l) => l.outlet === archiveOutlet)),
    [lines, archiveOutlet],
  );

  function handleDownloadCsv() {
    if (!selected) return;
    const csv = buildDmlCsv(lines);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `dml-${selected.sheet_name.replace(/[^a-zA-Z0-9-]+/g, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleOpenDate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readOnly || !newDate) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await createDmlWebSheet({
        listDate: newDate,
        copyFromSheet: null,
        copyQty: false,
      });
      if (res.ok) {
        setFeedback({ ok: res.message });
        setNewDate(
          suggestNewDmlDate(
            [...sheets.map((s) => s.list_date), newDate],
            todayIso ?? todayISO(),
          ),
        );
        if (res.sheetName) {
          router.push(`/data-sheets?dml=${encodeURIComponent(res.sheetName)}&tab=dml`, { scroll: false });
        }
        router.refresh();
      } else {
        setFeedback({ error: res.error });
      }
    });
  }

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5" aria-busy={pending}>
      {!readOnly && webMeta && !webMeta.schemaReady && webMeta.schemaMessage && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden />
            <div>
              <p className="text-base font-bold">Fitur input web DML belum aktif di database</p>
              <p className="mt-0.5 text-sm">{webMeta.schemaMessage}</p>
            </div>
          </div>
        </div>
      )}

      {feedback?.ok && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-base font-bold text-emerald-800"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden />
            {feedback.ok}
          </span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup pesan">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>
      )}
      {feedback?.error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-base font-bold text-rose-800"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-5 w-5 shrink-0" aria-hidden />
            {feedback.error}
          </span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup pesan">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-2xl font-bold text-slate-900">
              {selected ? `DML ${formatDateID(selected.list_date)}` : "DML Pembelian Outlet"}
            </h2>
            {selected && (
              <span
                className={
                  isWebSheet
                    ? "rounded-full bg-emerald-100 px-3 py-0.5 text-sm font-bold text-emerald-800"
                    : "rounded-full bg-slate-100 px-3 py-0.5 text-sm font-bold text-slate-700"
                }
              >
                {isWebSheet ? "Input Web" : "Tarikan Google Sheet"}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-base text-slate-600">
            {isWebSheet
              ? `Dikelola langsung di web · terakhir diubah: ${selectedUpdated ? formatDateTimeWIB(selectedUpdated) : "-"}`
              : `Dari Google Sheets DML · terakhir diperbarui: ${syncedAt ? formatDateTimeWIB(syncedAt) : "-"}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!readOnly && webMeta?.schemaReady && (
            <form onSubmit={handleOpenDate} className="inline-flex flex-wrap items-center gap-2">
              <DateInputID
                required
                value={newDate}
                onChange={(next) => setNewDate(next)}
                aria-label="Pilih tanggal DML baru"
                className="min-h-12 w-40 rounded-xl border border-slate-300 bg-white px-3 py-2 text-base font-bold text-slate-900 focus:border-blue-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={pending}
                className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-navy-800 px-4 py-2.5 text-base font-bold text-white hover:bg-navy-900 disabled:opacity-50"
              >
                <CalendarPlus className="h-5 w-5" aria-hidden />
                {pending ? "Membuka..." : "Buka Tanggal"}
              </button>
            </form>
          )}
          {selected && (
            <button
              type="button"
              onClick={handleDownloadCsv}
              disabled={lines.length === 0}
              className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="h-5 w-5" aria-hidden />
              Unduh CSV
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowAuditModal(true)}
            title="Lihat log audit permanen DML (tidak dapat dihapus lewat aplikasi)"
            className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base font-bold text-slate-800 hover:bg-slate-50"
          >
            <ShieldCheck className="h-5 w-5 text-navy-700" aria-hidden />
            {`Log Permanen (${auditLogs?.totalCount ?? auditLogs?.logs.length ?? 0})`}
          </button>
        </div>
      </div>

      {!selected ? (
        autoOpening ? (
          <div
            role="status"
            className="flex items-center gap-3 rounded-xl border border-blue-200 bg-blue-50 p-5 text-base font-bold text-navy-900"
          >
            <RefreshCw className="h-5 w-5 shrink-0 animate-spin text-blue-700" aria-hidden />
            <span>Menyiapkan lembar DML baru hari ini secara otomatis...</span>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-base text-slate-700">
            <p className="font-bold text-slate-900">Belum ada lembar DML aktif.</p>
            <p className="mt-1 text-sm text-slate-600">
              {readOnly
                ? "Belum ada data lembar DML yang tersedia untuk ditampilkan."
                : webMeta?.schemaReady
                  ? 'Pilih tanggal pada kotak di atas lalu klik "Buka Tanggal" untuk membuat lembar DML web baru.'
                  : canEdit
                    ? 'Tekan "Tarik Data Sekarang" untuk menarik arsip Google Sheet atau aktifkan migrasi DML web.'
                    : "Hubungi admin untuk menarik arsip Google Sheet atau mengaktifkan migrasi DML web."}
            </p>
          </div>
        )
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              {webSheets.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-emerald-800">Input Web:</span>
                  <div className="inline-flex flex-wrap gap-1 rounded-xl bg-emerald-50 p-1">
                    {webSheets.map((s) => (
                      <button
                        key={s.sheet_name}
                        type="button"
                        disabled={pending}
                        onClick={() => pick(s.sheet_name)}
                        aria-pressed={s.sheet_name === selected.sheet_name}
                        className={pill(s.sheet_name === selected.sheet_name)}
                      >
                        {formatDateID(s.list_date)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {archiveSheets.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-slate-500">Tarikan Sheet:</span>
                  <div className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
                    {archiveSheets.map((s) => (
                      <button
                        key={s.sheet_name}
                        type="button"
                        disabled={pending}
                        onClick={() => pick(s.sheet_name)}
                        aria-pressed={s.sheet_name === selected.sheet_name}
                        className={pill(s.sheet_name === selected.sheet_name)}
                      >
                        {formatDateID(s.list_date)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {sheets.length > 1 && (
              <label className="flex items-center gap-2 text-base font-semibold text-slate-700">
                Bandingkan dengan
                <select
                  value={compare?.sheet_name ?? ""}
                  onChange={(e) => setCompareName(e.target.value)}
                  className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-medium text-slate-700"
                >
                  <option value="">-</option>
                  {sheets
                    .filter((s) => s.sheet_name !== selected.sheet_name)
                    .map((s) => (
                      <option key={s.sheet_name} value={s.sheet_name}>
                        {formatDateID(s.list_date)}
                      </option>
                    ))}
                </select>
              </label>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <Figure label={`Total permintaan ${formatDateID(selected.list_date)}`} value={formatRp(selected.total_request)} />
            <Figure
              label="Jumlah barang diminta"
              value={`${selected.line_count} barang · ${outlets.length} outlet${hasMr ? " + MR" : ""}`}
            />
            {compare ? (
              <Figure
                label={`Dibanding ${formatDateID(compare.list_date)} (${formatRp(compare.total_request)})`}
                value={`${selected.total_request >= compare.total_request ? "+" : "-"}${formatRp(Math.abs(selected.total_request - compare.total_request))}`}
                tone={selected.total_request > compare.total_request ? "text-rose-800" : "text-emerald-800"}
              />
            ) : (
              <Figure
                label={isWebSheet ? "Total lembar aktif" : "Grand total di sheet"}
                value={
                  isWebSheet
                    ? formatRp(Math.round(selected.total_request))
                    : selected.sheet_grand_total !== null
                      ? formatRp(Math.round(selected.sheet_grand_total))
                      : "-"
                }
              />
            )}
          </div>

          <div>
            <div className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
              {showWebEditor ? (
                <>
                  <button
                    type="button"
                    onClick={() => setSheetView("input")}
                    aria-pressed={activeTab === "input"}
                    className={pill(activeTab === "input")}
                  >
                    {readOnly ? `Daftar Barang (${lines.length})` : "Input & Kelola Barang"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSheetView("ringkasan")}
                    aria-pressed={activeTab === "ringkasan"}
                    className={pill(activeTab === "ringkasan")}
                  >
                    Ringkasan per Outlet
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setSheetView("ringkasan")}
                    aria-pressed={activeTab === "ringkasan"}
                    className={pill(activeTab === "ringkasan")}
                  >
                    Ringkasan per Outlet
                  </button>
                  <button
                    type="button"
                    onClick={() => setSheetView("daftar")}
                    aria-pressed={activeTab === "daftar"}
                    className={pill(activeTab === "daftar")}
                  >
                    Daftar Barang ({lines.length})
                  </button>
                </>
              )}
            </div>

            <div className="mt-4">
              {activeTab === "input" && showWebEditor && webMeta ? (
                <DmlWebEditor
                  key={selected.sheet_name}
                  sheet={selected}
                  lines={lines}
                  webMeta={webMeta}
                  catalogRows={catalogRows}
                  canEdit={canEdit}
                  readOnly={readOnly}
                />
              ) : activeTab === "daftar" && !showWebEditor ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setArchiveOutlet("ALL")}
                      className={`min-h-10 rounded-lg px-3 py-1.5 text-sm font-bold ${
                        archiveOutlet === "ALL" ? "bg-navy-800 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                      }`}
                    >
                      Semua Outlet ({lines.length})
                    </button>
                    {archiveOutlets.map((o) => (
                      <button
                        key={o}
                        type="button"
                        onClick={() => setArchiveOutlet(o)}
                        className={`min-h-10 rounded-lg px-3 py-1.5 text-sm font-bold ${
                          archiveOutlet === o ? "bg-navy-800 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                        }`}
                      >
                        {o}
                      </button>
                    ))}
                  </div>
                  <DataTable
                    rows={archiveLines}
                    rowKey={(r) => r.id ?? `${r.outlet}-${r.row_no}-${r.item_name}`}
                    empty="Belum ada barang pada lembar ini."
                    initialSort={{ key: "total", dir: "desc" }}
                    columns={[
                      { key: "outlet", header: "Outlet", sort: (r) => r.outlet, render: (r) => <span className="font-bold text-slate-900">{r.outlet}</span> },
                      { key: "item", header: "Barang", sort: (r) => r.item_name, render: (r) => r.item_name },
                      { key: "unit", header: "Satuan", sort: (r) => r.unit ?? "", render: (r) => r.unit ?? "-" },
                      { key: "qty", header: "Diminta", align: "right", sort: (r) => r.qty_req ?? 0, render: (r) => r.qty_req ?? "-" },
                      { key: "price", header: "Harga", align: "right", sort: (r) => r.price ?? 0, render: (r) => (r.price !== null ? formatRp(Math.round(r.price)) : "-") },
                      { key: "total", header: "Total", align: "right", sort: (r) => r.total ?? 0, render: (r) => <span className="font-bold text-amber-700">{r.total !== null ? formatRp(Math.round(r.total)) : "-"}</span> },
                      { key: "channel", header: "Pembelian / Ket.", sort: (r) => r.purchase_channel ?? r.note ?? "", render: (r) => r.purchase_channel || r.note || "-" },
                    ]}
                  />
                </div>
              ) : (
                <Summary selected={selected} compare={compare} />
              )}
            </div>
          </div>
        </>
      )}
      <AuditLogModal
        open={showAuditModal}
        onClose={() => setShowAuditModal(false)}
        title="DML"
        moduleKind="dml"
        auditLogs={auditLogs}
        periodKey={selected?.sheet_name ?? null}
      />
    </div>
  );
}

function Figure({ label, value, tone = "text-slate-900" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-xl bg-slate-50 px-4 py-3">
      <p className="text-sm font-semibold text-slate-500">{label}</p>
      <p className={`mt-0.5 text-xl font-bold tabular-nums ${tone}`}>{value}</p>
    </div>
  );
}

/** Ringkasan permintaan per outlet; bila dibanding tanggal lain, tampil berdampingan dengan selisihnya. */
function Summary({ selected, compare }: { selected: DmlSheetSummary; compare: DmlSheetSummary | null }) {
  const rows = useMemo(() => {
    const names = [...new Set([...selected.outlets.map((o) => o.outlet), ...(compare?.outlets.map((o) => o.outlet) ?? [])])];
    return names.map((outlet) => {
      const a = selected.outlets.find((o) => o.outlet === outlet);
      const b = compare?.outlets.find((o) => o.outlet === outlet);
      return { outlet, lines: a?.lineCount ?? 0, total: a?.total ?? 0, other: b?.total ?? 0 };
    });
  }, [selected, compare]);
  const a = formatDateID(selected.list_date);
  const b = compare ? formatDateID(compare.list_date) : "";
  return (
    <DataTable
      rows={rows}
      rowKey={(r) => r.outlet}
      empty="Belum ada barang pada lembar DML ini."
      initialSort={{ key: "total", dir: "desc" }}
      columns={[
        { key: "outlet", header: "Outlet", sort: (r) => r.outlet, render: (r) => <span className="font-bold text-slate-900">{r.outlet}</span> },
        { key: "lines", header: "Item", align: "right", sort: (r) => r.lines, render: (r) => r.lines },
        { key: "total", header: compare ? a : "Total permintaan", align: "right", sort: (r) => r.total, render: (r) => <span className="font-bold text-amber-700">{formatRp(r.total)}</span> },
        ...(compare
          ? [
              { key: "other", header: b, align: "right" as const, sort: (r: (typeof rows)[number]) => r.other, render: (r: (typeof rows)[number]) => formatRp(r.other) },
              {
                key: "diff",
                header: "Selisih",
                align: "right" as const,
                sort: (r: (typeof rows)[number]) => r.total - r.other,
                render: (r: (typeof rows)[number]) => (
                  <span className={r.total > r.other ? "font-semibold text-rose-700" : r.total < r.other ? "font-semibold text-emerald-700" : "text-slate-500"}>
                    {r.total === r.other ? "0" : `${r.total > r.other ? "+" : "-"}${formatRp(Math.abs(r.total - r.other))}`}
                  </span>
                ),
              },
            ]
          : []),
      ]}
    />
  );
}
