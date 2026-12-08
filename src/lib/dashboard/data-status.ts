import { NO_FILE, type DateSpan } from "./range-report";

/** The upload fields that say which days a saved upload covers. */
export interface UploadPeriod {
  period_start: string;
  period_end: string;
  revenue_source?: string | null;
  journal_filename?: string | null;
  purchase_filename?: string | null;
  revenue_filename?: string | null;
  revenue_exported_at?: string | null;
  journal_exported_at?: string | null;
  purchase_exported_at?: string | null;
  fo_journal_filename?: string | null;
  fo_journal_exported_at?: string | null;
  /** The Turnover's last day still had room revenue 0: VHP had not closed that day (owner, 2026-11-22). */
  revenue_open_day?: boolean | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Calendar day (WIB) a report was printed on; null when unknown. */
export const printedDay = (iso: string | null | undefined) =>
  iso ? new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(0, 10) : null;

/** A covered span plus the day its report was printed (null: unknown, taken as final). */
type CoveredSpan = DateSpan & { printed?: string | null };

const VHP_RECEIVING_SPAN_RE = /^vhp_cloud_readonly:receiving(?:-(?:live|gl|gl-qty|hybrid|hybrid-qty))?:\d{4}-\d{2}-\d{2}_(\d{4}-\d{2}-\d{2})$/;

/** Days each kind of VHP data exists for, across every saved session. */
export function uploadCoverage(meetings: UploadPeriod[]): { revenue: CoveredSpan[]; sales: CoveredSpan[]; foJournal: CoveredSpan[]; purchase: CoveredSpan[] } {
  // A last day not closed in VHP (room revenue still 0) counts as pulled on that day, so it stays
  // "belum tutup" for every sales file of that upload; purchases do not depend on closing the day.
  const span = (m: UploadPeriod, printed?: string | null, closing = true, endOverride?: string) => ({
    start: m.period_start,
    end: endOverride ?? m.period_end,
    printed: closing && m.revenue_open_day ? m.period_end : printedDay(printed),
  });
  // A file name is data only when it is a real name, never the "(Belum diunggah)" placeholder.
  const has = (name: string | null | undefined) => Boolean(name && name !== NO_FILE);
  const purchaseEnd = (m: UploadPeriod) => {
    const match = m.purchase_filename?.match(VHP_RECEIVING_SPAN_RE);
    if (!match) return m.period_end;
    const actualEnd = match[1];
    return actualEnd >= m.period_start && actualEnd < m.period_end ? actualEnd : m.period_end;
  };
  return {
    revenue: meetings.filter((m) => m.revenue_source === "fo").map((m) => span(m, m.revenue_exported_at)),
    sales: meetings.filter((m) => has(m.journal_filename)).map((m) => span(m, m.journal_exported_at)),
    foJournal: meetings.filter((m) => has(m.fo_journal_filename)).map((m) => span(m, m.fo_journal_exported_at)),
    // Uploads from before daily lines (no revenue_source, but a revenue file) have no purchase lines.
    purchase: meetings
      .filter((m) => has(m.purchase_filename) && (m.revenue_source || m.revenue_filename === NO_FILE))
      .map((m) => span(m, m.purchase_exported_at, false, purchaseEnd(m))),
  };
}

/** Covered days as text: overlapping and back-to-back uploads join ("1–17 Nov"). */
export function coveredDays(spans: DateSpan[]): string {
  const days = new Set<string>();
  for (const sp of spans) for (let d = sp.start; d <= sp.end; d = addDays(d, 1)) days.add(d);
  return compactDays([...days]);
}

export function missingDays(spans: DateSpan[], from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (!spans.some((s) => s.start <= d && s.end >= d)) out.push(d);
  return out;
}

/**
 * Status kesegaran data pembelian saat sinkronisasi VHP Cloud belum aktif atau tertunda 7+ hari.
 */
function purchaseReexport(spans: CoveredSpan[], today: string): string | null {
  const printed = spans.map((sp) => sp.printed).filter((d): d is string => Boolean(d)).sort().pop();
  if (printed && addDays(printed, 7) > today) return null;
  return printed
    ? `sinkronisasi pembelian belum diperbarui (terakhir ${compactDays([printed])})`
    : "menunggu sinkronisasi pembelian VHP Cloud";
}

/** "1–3 Nov, 17 Nov": runs of consecutive days joined. */
export function compactDays(dates: string[]): string {
  const runs: [string, string][] = [];
  for (const d of [...dates].sort()) {
    const last = runs.at(-1);
    if (last && addDays(last[1], 1) === d) last[1] = d;
    else runs.push([d, d]);
  }
  const day = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
  // A run across a month end names both months: "30 Nov–1 Des".
  return runs.map(([a, b]) => (a === b ? day(a) : `${a.slice(0, 7) === b.slice(0, 7) ? Number(a.slice(8, 10)) : day(a)}–${day(b)}`)).join(", ");
}

/** Ringkasan status sinkronisasi otomatis VHP Cloud untuk menonaktifkan pengingat unggah manual. */
export interface VhpCloudSyncBannerStatus {
  status: "ok" | "partial" | "error";
  lastSyncedAt: string;
  businessDate?: string | null;
  latestAuditDate?: string | null;
  /** Status stream `receiving` tersendiri (null = belum pernah sinkron, error = gagal). */
  receivingStatus?: "ok" | "partial" | "error" | null;
  receivingLastSyncedAt?: string | null;
  /** Jumlah baris pembelian inventory pada bulan aktif. */
  receivingInventoryRows?: number | null;
  /** Tanggal terakhir yang tercakup oleh sinkronisasi pembelian VHP Cloud pada bulan aktif. */
  receivingDateTo?: string | null;
}

/**
 * Status of every data source from the 1st of the month up to yesterday (today's VHP day is
 * still open); on the 1st the whole previous month is checked. Every source is listed: `missing`
 * is null when complete, else the days (or "belum tersambung"). `hkThrough` is the last day the
 * HK Google Sheet has movements for.
 */
export function dataReminders(input: {
  today: string;
  meetings: UploadPeriod[];
  notConnected: string[];
  hkThrough?: string | null;
  vhpCloudSync?: VhpCloudSyncBannerStatus | null;
}) {
  const through = addDays(input.today, -1);
  const from = `${through.slice(0, 7)}-01`;
  const c = uploadCoverage(input.meetings);

  const syncDay = printedDay(input.vhpCloudSync?.lastSyncedAt);
  const vhpAutoSyncActive = Boolean(
    input.vhpCloudSync &&
      input.vhpCloudSync.status !== "error" &&
      syncDay !== null &&
      syncDay >= addDays(input.today, -1),
  );
  // Batas audit hanya boleh mundur 1 hari ke latestAuditDate bila sinkronisasi HARI INI sudah
  // benar-benar mengecek VHP Cloud dan mendapati Night Audit kemarin belum selesai di hotel
  // (mis. pukul 02.00 WIB). Bila sinkronisasi hari ini belum berjalan (lastSyncedAt masih kemarin
  // malam sebelum tengah malam), vhpThrough tetap menunjuk kemarin agar celah data dilaporkan jujur.
  const syncedToday = syncDay !== null && syncDay >= input.today;
  const latestAudit = input.vhpCloudSync?.latestAuditDate ?? null;
  const vhpThrough =
    vhpAutoSyncActive && syncedToday && latestAudit && latestAudit < through && latestAudit >= addDays(through, -1)
      ? latestAudit
      : through;

  // Missing days, then days covered only by reports printed on or before that day (not closed yet).
  const gap = (spans: CoveredSpan[], a = from, b = through) => {
    if (b < a) return null;
    const covering = (d: string) => spans.filter((sp) => sp.start <= d && sp.end >= d);
    const missing = missingDays(spans, a, b);
    const open = missingDays([], a, b).filter((d) => {
      const cov = covering(d);
      return cov.length > 0 && cov.every((sp) => sp.printed != null && sp.printed <= d);
    });
    const parts = [compactDays(missing), open.length ? `${compactDays(open)} belum tutup` : ""].filter(Boolean);
    return parts.length ? parts.join(" · ") : null;
  };
  const revenueMissing = gap([...c.revenue, ...c.foJournal], from, vhpThrough);
  const rcvStatus = input.vhpCloudSync?.receivingStatus;
  const rcvDay = printedDay(input.vhpCloudSync?.receivingLastSyncedAt);
  const rcvRows = input.vhpCloudSync?.receivingInventoryRows;
  const rcvDateTo = input.vhpCloudSync?.receivingDateTo;
  const rcvFresh =
    input.vhpCloudSync?.receivingLastSyncedAt === undefined
      ? true
      : rcvDay !== null && rcvDay >= addDays(input.today, -1);
  const receivingAutoSyncHealthy = Boolean(
    vhpAutoSyncActive &&
      (rcvStatus === undefined ? true : rcvStatus === "ok" && rcvFresh),
  );
  // Cakupan pembelian terpenuhi bila ada baris sampai vhpThrough ATAU stream live/GL mencakup penuh
  // hingga vhpThrough meski hari terkait memang 0 pengiriman (resolveReceivingDateTo mengembalikan date_to
  // pada 0 baris hanya bila full_period_covered === true).
  const receivingCoversPeriod =
    rcvRows === undefined
      ? true
      : (rcvDateTo != null && rcvDateTo >= vhpThrough) ||
        (rcvRows !== null && rcvRows > 0 && rcvDateTo == null);
  const vhpPurchaseGap = gap(c.purchase, from, vhpThrough);
  const rcvTrailStart = rcvDateTo ? addDays(rcvDateTo, 1) : null;
  const rcvTrailingGap =
    !vhpPurchaseGap && receivingAutoSyncHealthy && !receivingCoversPeriod && rcvTrailStart && rcvDateTo && rcvDateTo < vhpThrough
      ? compactDays(missingDays([], rcvTrailStart < from ? from : rcvTrailStart, vhpThrough)) || null
      : null;
  const effectiveVhpPurchaseGap = vhpPurchaseGap ?? rcvTrailingGap;
  const purchaseGlPending =
    vhpAutoSyncActive && receivingAutoSyncHealthy && effectiveVhpPurchaseGap
      ? effectiveVhpPurchaseGap
      : null;
  const receivingIssueDetail = (): string | null => {
    if (rcvStatus === "error") {
      return [effectiveVhpPurchaseGap, "sinkronisasi gagal"].filter(Boolean).join(" · ");
    }
    if (rcvStatus === "partial") {
      return [effectiveVhpPurchaseGap, "rekonsiliasi debit/kredit belum seimbang"].filter(Boolean).join(" · ");
    }
    if (rcvStatus === null) {
      return [effectiveVhpPurchaseGap, "belum pernah tersinkron"].filter(Boolean).join(" · ");
    }
    if (!rcvFresh) {
      const staleText = rcvDay ? `sinkronisasi tertunda (terakhir ${compactDays([rcvDay])})` : "sinkronisasi tertunda";
      return [effectiveVhpPurchaseGap, staleText].filter(Boolean).join(" · ");
    }
    return effectiveVhpPurchaseGap;
  };
  const hasReceivingIssue =
    rcvStatus === "error" || rcvStatus === "partial" || rcvStatus === null || (rcvStatus === "ok" && !rcvFresh);
  const purchaseMissing = vhpAutoSyncActive
    ? receivingAutoSyncHealthy
      ? null
      : receivingIssueDetail()
    : input.vhpCloudSync?.status === "error"
      ? hasReceivingIssue
        ? receivingIssueDetail()
        : null
      : [gap(c.purchase), purchaseReexport(c.purchase, input.today)].filter(Boolean).join(" · ") || null;

  const groups: { name: string; items: { label: string; missing: string | null }[] }[] = [
    {
      name: "VHP",
      items: [
        // Daily revenue comes from Turnover, or from F/O Journal + Penjualan per Artikel (same figure).
        { label: "Revenue", missing: revenueMissing },
        { label: "Penjualan per Artikel", missing: gap(c.sales, from, vhpThrough) },
        { label: "Pembelian", missing: purchaseMissing },
        // Shown on its own as well: the user tracks how far the F/O Journal is complete (2026-11-18).
        { label: "F/O Journal", missing: gap(c.foJournal, from, vhpThrough) },
      ],
    },
    {
      name: "Google Sheets",
      items: [
        ...(input.hkThrough !== undefined ? [{ label: "HK", missing: gap(input.hkThrough ? [{ start: from, end: input.hkThrough }] : []) }] : []),
        ...(input.notConnected.length ? [{ label: input.notConnected.join(", "), missing: "belum tersambung" }] : []),
      ],
    },
  ];
  const complete = groups.every((g) => g.items.every((i) => i.missing === null));
  // Sources pulled through today: today's VHP day is still open, so those figures are provisional.
  const coversToday = (spans: CoveredSpan[]) => spans.some((sp) => sp.start <= input.today && sp.end >= input.today);
  const provisional = [
    coversToday([...c.revenue, ...c.foJournal]) ? "Revenue" : "",
    coversToday(c.sales) ? "Penjualan per Artikel" : "",
    coversToday(c.purchase) ? "Pembelian" : "",
    coversToday(c.foJournal) ? "F/O Journal" : "",
  ].filter(Boolean);
  // Days since the last day with revenue, up to yesterday (or latest Night Audit when auto-sync active).
  const lastRevenue = [...c.revenue, ...c.foJournal].map((sp) => sp.end).sort().pop() ?? null;
  let behind: { days: number; from: string; to: string; text: string } | null = null;
  if (lastRevenue && lastRevenue < vhpThrough) {
    const start = addDays(lastRevenue, 1);
    const days = missingDays([], start, vhpThrough).length;
    behind = { days, from: start, to: vhpThrough, text: compactDays(missingDays([], start, vhpThrough)) };
  }
  // Last month must be uploaded complete (the official figures) once the admin had until the 5th
  // to finish corrections (owner, 2026-11-22). Revenue is the measure: every day in and closed.
  let lastMonth: { label: string; from: string; to: string; missing: string } | null = null;
  if (Number(input.today.slice(8, 10)) > LAST_MONTH_GRACE_DAYS) {
    const lmTo = addDays(from, -1);
    const lmFrom = `${lmTo.slice(0, 7)}-01`;
    const missing = gap([...c.revenue, ...c.foJournal], lmFrom, lmTo);
    if (missing) lastMonth = { label: `${MONTHS[Number(lmTo.slice(5, 7)) - 1]} ${lmTo.slice(0, 4)}`, from: lmFrom, to: lmTo, missing };
  }
  const vhpAutoSync = input.vhpCloudSync
    ? {
        active: vhpAutoSyncActive,
        status: input.vhpCloudSync.status,
        lastSyncedAt: input.vhpCloudSync.lastSyncedAt,
      }
    : null;
  return { today: input.today, from, through, groups, complete, behind, provisional, lastMonth, vhpAutoSync, purchaseGlPending };
}

export type DataReminders = ReturnType<typeof dataReminders>;

/** Days without imported VHP revenue at which the banner turns red: more than a week (owner, 2026-11-22). */
export const BEHIND_ALERT_DAYS = 8;
/** Days into a month the admin has to finish last month's corrections before it must be uploaded complete. */
export const LAST_MONTH_GRACE_DAYS = 5;

/**
 * The one data banner above the dashboard (owner, 2026-11-21/22). Uploads are weekly and
 * provisional; the month uploaded complete early next month is official. Red when revenue is
 * more than a week behind, or last month is still incomplete after the 5th; otherwise amber,
 * listing what is still missing, or saying this month's figures are provisional. Sheets without
 * a link are not counted (nothing to upload).
 */
export function dataBanner(reminders: DataReminders | null) {
  if (!reminders) return null;
  const note = `${compactDays([reminders.today])} sementara, diperbarui otomatis besok`;
  const items = reminders.groups
    .flatMap((g) => g.items)
    .map((i) => {
      const parts = [i.missing !== null && i.missing !== "belum tersambung" ? i.missing : "", reminders.provisional.includes(i.label) ? note : ""].filter(Boolean);
      return parts.length ? { label: i.label, missing: parts.join(" · ") } : null;
    })
    .filter((i): i is { label: string; missing: string } => i !== null);
  const vhpItems = reminders.groups
    .filter((g) => g.name === "VHP")
    .flatMap((g) => g.items)
    .map((i) => (i.missing !== null ? { label: i.label, missing: i.missing } : null))
    .filter((i): i is { label: string; missing: string } => i !== null);
  const alertItems = reminders.vhpAutoSync ? vhpItems : items;
  if (reminders.vhpAutoSync?.status === "error") {
    return {
      tone: "red" as const,
      title: "Sinkronisasi otomatis VHP Cloud mengalami gangguan.",
      items: vhpItems,
    };
  }
  const b = reminders.behind;
  if (b && b.days >= BEHIND_ALERT_DAYS) return { tone: "red" as const, title: `Sudah ${b.days} hari data VHP belum tersinkron (${b.text}).`, items: alertItems };
  const lm = reminders.lastMonth;
  if (lm) {
    const range = `${Number(lm.from.slice(8, 10))}–${compactDays([lm.to])}`;
    return { tone: "red" as const, title: `Data ${lm.label} belum lengkap (${lm.missing}). Periksa sinkronisasi VHP Cloud untuk periode ${range}.`, items: alertItems };
  }
  if (reminders.vhpAutoSync?.active) {
    if (vhpItems.length > 0) {
      return { tone: "amber" as const, title: "Sinkronisasi otomatis VHP Cloud masih menunggu data:", items: vhpItems };
    }
    return null;
  }
  if (items.length > 0) return { tone: "amber" as const, title: "Data belum lengkap:", items };
  const month = reminders.through.slice(0, 7);
  const end = addDays(`${addDays(`${month}-28`, 4).slice(0, 7)}-01`, -1);
  const next = addDays(end, 1);
  const name = (iso: string) => MONTHS[Number(iso.slice(5, 7)) - 1];
  const long = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"][Number(next.slice(5, 7)) - 1];
  return {
    tone: "amber" as const,
    title: `Data ${name(month)} ${month.slice(0, 4)} masih sementara. Angka resmi mengikuti sinkronisasi penuh VHP Cloud (1–${compactDays([end])}) di awal ${long}.`,
    items,
  };
}

type UploadKinds = { revenue: boolean; journal: boolean; purchase: boolean; foJournal: boolean };

/**
 * Uploads a new pull makes obsolete (owner, 2026-11-21: pulling through today is allowed): an
 * older upload with the same start whose last day was still open when it was printed (printed on
 * or before that day), once the new pull covers that day and was printed after it. Only uploads
 * holding nothing the new one lacks; unknown print days are kept. `printed` is a WIB day.
 */
export function supersededProvisional(
  mine: { start: string; end: string; printed: string | null; kinds: UploadKinds },
  others: { id: string; start: string; end: string; printed: string | null; kinds: UploadKinds; open?: boolean }[],
): string[] {
  if (!mine.printed) return [];
  return others
    .filter(
      (o) =>
        o.start === mine.start &&
        o.end < mine.end &&
        (o.open || (o.printed !== null && o.printed <= o.end)) &&
        mine.printed! > o.end &&
        (Object.keys(o.kinds) as (keyof UploadKinds)[]).every((k) => !o.kinds[k] || mine.kinds[k]),
    )
    .map((o) => o.id);
}
