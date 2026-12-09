/**
 * Parser teks NiteHist VHP dan pemformat angka/HTML deterministik.
 * Port setia dari build_vhp_native_v2_fresh.py dengan penjaga nol negatif & NaN.
 */

import type {
  NonEmptyCancelBlock,
  Rf21Or22Row,
  Rf24DailyRow,
  Rf25Row,
  Rf54Row,
  Rf56Row,
  Rf58Row,
  Rf62Row,
} from "./types";

const NUM_FORMATTERS = new Map<number, Intl.NumberFormat>();

function getFormatter(dec: number): Intl.NumberFormat {
  const key = Math.max(0, Math.min(6, Math.trunc(dec)));
  let fmt = NUM_FORMATTERS.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: key,
      maximumFractionDigits: key,
    });
    NUM_FORMATTERS.set(key, fmt);
  }
  return fmt;
}

export function escHtml(val: unknown): string {
  if (val === null || val === undefined) return "";
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function parseNum(raw: unknown): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : 0;
  }
  if (raw === null || raw === undefined) return 0;
  const s = String(raw).trim().replace(/,/g, "");
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

export function normalizeZero(val: number, dec = 2): number {
  if (!Number.isFinite(val)) return 0;
  const factor = 10 ** Math.max(0, Math.trunc(dec));
  const rounded = Math.round(val * factor) / factor;
  if (Object.is(rounded, -0) || Math.abs(rounded) < 1 / (factor * 2)) {
    return 0;
  }
  return rounded;
}

/**
 * Memformat angka dengan pemisah ribuan koma & titik desimal ala VHP Pro.
 * Dijamin tidak pernah mengeluarkan "-0.00", "-0", atau "NaN".
 */
export function fmtNum(val: number, dec = 2): string {
  const safe = normalizeZero(Number.isFinite(val) ? val : 0, dec);
  return getFormatter(dec).format(safe);
}

export function fmtInt(val: unknown): string {
  const n = parseNum(val);
  const rounded = Math.round(n);
  const safe = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
  return getFormatter(0).format(safe);
}

export function fmtPct(val: number): string {
  const safe = normalizeZero(Number.isFinite(val) ? val : 0, 2);
  return `${safe.toFixed(2)}%`;
}

/**
 * Membersihkan token kendali printer VHP (##header, ##end-header, 121,56, ##page, ##en+)
 * agar tampil identik dengan cetakan server printer VHP asli.
 */
export function cleanNiteHistToHtml(lines: readonly string[], reportLabel = ""): string {
  void reportLabel;
  const out: string[] = [];
  let pageNo = 1;

  for (const ln of lines) {
    const s = ln.trim();
    if (/^\d{2,3},\d{2,3}$/.test(s)) {
      continue;
    }
    if (s === "##header" || s === "##end-header" || s === "##end-of-file" || s === "##formfeed") {
      if (s === "##formfeed") {
        pageNo += 1;
        out.push("─".repeat(90));
      }
      continue;
    }
    const pageStr = String(pageNo).padStart(4, " ");
    let txt = ln.replaceAll("##page", pageStr);
    txt = escHtml(txt);
    txt = txt.replace(/##en\+(.+?)##en-/g, "<strong>$1</strong>");
    txt = txt.replaceAll("##en+", "").replaceAll("##en-", "");
    out.push(txt);
  }

  const content = out.join("\n").replace(/\s+$/, "");
  return `<pre class="vhp-pre">${content}</pre>`;
}

export function parseAllRf25(nh25: Record<string, string[]>): Rf25Row[] {
  const rows: Rf25Row[] = [];
  const pat =
    /^(.{24,25})\s+(.{0,24}?)\s+(\d{2,4})\s+(\d+)\s+(\d{2}\/\d{2}\/\d{2})\s+(\d{2}\/\d{2}\/\d{2})\s+([A-Z]{2,4})\s+(.+?)\s+([\d,]+\.\d{2})\s+([\d,]+)\s+(\S+)\s+(\d+)\s+(\d+)\s*$/;

  for (const dt of Object.keys(nh25).sort()) {
    const lines = nh25[dt] ?? [];
    let inBody = false;
    for (const ln of lines) {
      if (ln.trim() === "##end-header") {
        inBody = true;
        continue;
      }
      if (!inBody) continue;
      const m = pat.exec(ln);
      if (m) {
        rows.push({
          date: dt,
          guest: m[1].trim(),
          companyTa: m[2].trim(),
          roomNo: m[3].trim(),
          pax: parseInt(m[4], 10),
          arrival: m[5],
          depart: m[6],
          nat: m[7].trim(),
          segment: m[8].trim(),
          rmRate: parseNum(m[9]),
          rateLocal: parseNum(m[10]),
          curr: m[11],
          billNo: parseInt(m[12], 10),
        });
      }
    }
  }
  return rows;
}

/**
 * Mengurai rekap kamar harian NiteHist rf=24; berhenti membaca kategori kamar
 * tepat pada baris `T O T A L` agar baris persentase/catatan di bawahnya tidak ikut terhitung.
 */
export function parseAllRf24(nh24: Record<string, string[]>): Rf24DailyRow[] {
  const daily: Rf24DailyRow[] = [];

  for (const dt of Object.keys(nh24).sort()) {
    const lines = nh24[dt] ?? [];
    const rec: Rf24DailyRow = {
      date: dt,
      saleable: 0,
      occupied: 0,
      dayuse: 0,
      compl: 0,
      vacant: 0,
      ooo: 0,
      walkin: 0,
      reserved: 0,
      noshow: 0,
      byCat: {},
    };
    let inBody = false;
    let pastTotal = false;

    for (const l of lines) {
      if (l.trim() === "##end-header") {
        inBody = true;
        continue;
      }
      if (!inBody) continue;

      if (l.startsWith("T O T A L")) {
        if (!pastTotal) {
          const vals = [
            l.slice(18, 26),
            l.slice(26, 36),
            l.slice(36, 45),
            l.slice(45, 54),
            l.slice(54, 62),
            l.slice(62, 72),
            l.slice(72, 82),
          ];
          const nums = vals.map((v) => Math.trunc(parseNum(v)));
          rec.saleable = nums[0];
          rec.occupied = nums[1];
          rec.dayuse = nums[2];
          rec.compl = nums[3];
          rec.vacant = nums[5];
          rec.ooo = nums[6];
          pastTotal = true;
        }
      } else if (
        !pastTotal &&
        l.length > 25 &&
        !l.startsWith("R O O M") &&
        !l.startsWith("---") &&
        !l.startsWith("%") &&
        l.slice(0, 18).trim()
      ) {
        const cat = l.slice(0, 18).trim();
        const vals = [
          l.slice(18, 26),
          l.slice(26, 36),
          l.slice(36, 45),
          l.slice(45, 54),
          l.slice(54, 62),
          l.slice(62, 72),
          l.slice(72, 82),
        ];
        const nums = vals.map((v) => Math.trunc(parseNum(v)));
        if (nums[0] > 0 || nums[1] > 0 || nums[6] > 0) {
          rec.byCat[cat] = {
            saleable: nums[0],
            occ: nums[1],
            du: nums[2],
            comp: nums[3],
            vac: nums[5],
            ooo: nums[6],
          };
        }
      }

      const mWi = /Walk In\s+(\d+)\s+Rooms/.exec(l);
      if (mWi) rec.walkin = parseInt(mWi[1], 10);
      const mRs = /Reserved\s+(\d+)\s+Rooms/.exec(l);
      if (mRs) rec.reserved = parseInt(mRs[1], 10);
      const mNs = /No SHow\s+(\d+)\s+Rooms/i.exec(l);
      if (mNs) rec.noshow = parseInt(mNs[1], 10);
    }

    daily.push(rec);
  }
  return daily;
}

export function parseAllRf21_22(nhMap: Record<string, string[]>): Rf21Or22Row[] {
  const rows: Rf21Or22Row[] = [];
  const pat = /^(.{24})\s+(\d{2}\/\d{2}\/\d{2})\s+(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/;

  for (const dt of Object.keys(nhMap).sort()) {
    const lines = nhMap[dt] ?? [];
    let inBody = false;
    for (const l of lines) {
      if (l.trim() === "##end-header") {
        inBody = true;
        continue;
      }
      if (!inBody || l.includes("TOTAL") || l.trim().startsWith("-")) continue;
      const m = pat.exec(l);
      if (m) {
        rows.push({
          date: dt,
          guest: m[1].trim(),
          otherDate: m[2],
          rmcat: m[3],
          rmno: m[4],
          adult: parseInt(m[5], 10),
          child: parseInt(m[6], 10),
          comp: parseInt(m[7], 10),
          argt: m[8],
          companyTa: m[9].trim(),
        });
      }
    }
  }
  return rows;
}

export function parseAllRf62(nh62: Record<string, string[]>): Rf62Row[] {
  const rows: Rf62Row[] = [];
  const pat = /^(.{24,25})\s+(.{22,24})\s+([\d,]+)\s+(\S*)\s+([-\d,]+\.\d{2})\s+(\S+)\s*$/;

  for (const dt of Object.keys(nh62).sort()) {
    const lines = nh62[dt] ?? [];
    let curLedger = "Unknown";
    let inBody = false;
    for (const l of lines) {
      if (l.trim() === "##end-header") {
        inBody = true;
        continue;
      }
      if (!inBody) continue;
      const mh = /##en\+(.+?)##en-/.exec(l);
      if (mh) {
        curLedger = mh[1].trim();
        continue;
      }
      if (l.includes("T o t a l")) continue;
      const m = pat.exec(l);
      if (m) {
        rows.push({
          date: dt,
          ledger: curLedger,
          receiver: m[1].trim(),
          guest: m[2].trim(),
          billNo: m[3].trim(),
          rmno: m[4].trim(),
          amount: parseNum(m[5]),
          uid: m[6].trim(),
        });
      }
    }
  }
  return rows;
}

export function parseAllRf56(nh56: Record<string, string[]>): Rf56Row[] {
  const rows: Rf56Row[] = [];
  const pat = /^\s*(\d+)\s+(\S*)\s+([\d,]+)\s+(\d+)\s+([-\d]+)\s+(.+?)\s+([-\d,]+\.\d{2})\s+(\d{2}:\d{2})\s+(\S+)\s*$/;

  for (const dt of Object.keys(nh56).sort()) {
    const lines = nh56[dt] ?? [];
    let curUsr = "Unknown";
    let inBody = false;
    for (const l of lines) {
      if (l.trim() === "##end-header") {
        inBody = true;
        continue;
      }
      if (!inBody) continue;
      const mh = /##en\+(.+?)##en-/.exec(l);
      if (mh) {
        curUsr = mh[1].trim();
        continue;
      }
      const m = pat.exec(l);
      if (m) {
        rows.push({
          date: dt,
          user: curUsr,
          dep: parseInt(m[1], 10),
          rmno: m[2].trim(),
          billNo: m[3].trim(),
          artno: parseInt(m[4], 10),
          qty: parseInt(m[5], 10),
          desc: m[6].trim(),
          amount: parseNum(m[7]),
          time: m[8],
          uid: m[9],
        });
      }
    }
  }
  return rows;
}

export function parseAllRf58(nh58: Record<string, string[]>): { rows: Rf58Row[]; lastOpenDeposit: number } {
  const rows: Rf58Row[] = [];
  const pat = /^(\S*)\s+([\d,]+)\s+(.{24})\s+(.{20,24})\s+([-\d,]+\.\d{2})\s*$/;
  let lastOpenDeposit = 0;

  for (const dt of Object.keys(nh58).sort()) {
    const lines = nh58[dt] ?? [];
    let inBody = false;
    for (const l of lines) {
      if (l.trim() === "##end-header") {
        inBody = true;
        continue;
      }
      if (!inBody) continue;
      const mo = /Total Opened Paid Hotel Guest Deposit:\s*([-\d,]+\.\d{2})/.exec(l);
      if (mo) {
        lastOpenDeposit = parseNum(mo[1]);
        continue;
      }
      const trimmed = l.trim();
      if (l.includes("T O T A L") || trimmed.startsWith("-") || trimmed.startsWith("=")) continue;
      const m = pat.exec(l);
      if (m) {
        rows.push({
          date: dt,
          rmno: m[1].trim(),
          billNo: m[2].trim(),
          guest: m[3].trim(),
          receiver: m[4].trim(),
          amount: parseNum(m[5]),
        });
      }
    }
  }
  return { rows, lastOpenDeposit };
}

/**
 * Mengurai transaksi panggilan telepon dari NiteHist rf=54 secara dinamis lintas hari.
 */
export function parseAllRf54(nh54: Record<string, string[]>): Rf54Row[] {
  const rows: Rf54Row[] = [];
  const pat = /^\s*(\S+)\s+([\d,]+)\s+(\d+)\s+([-\d]+)\s+(.+?)\s+([-\d,]+\.\d{2})\s+(\d{2}:\d{2})\s+(\S+)\s*$/;

  for (const dt of Object.keys(nh54).sort()) {
    const lines = nh54[dt] ?? [];
    let inBody = false;
    for (const l of lines) {
      if (l.trim() === "##end-header") {
        inBody = true;
        continue;
      }
      if (!inBody) continue;
      const trimmed = l.trim();
      if (!trimmed || trimmed.startsWith("-") || trimmed.startsWith("*") || l.includes("T O T A L")) continue;
      const m = pat.exec(l);
      if (m) {
        rows.push({
          date: dt,
          rmno: m[1].trim(),
          billNo: m[2].trim(),
          artno: parseInt(m[3], 10),
          qty: parseInt(m[4], 10),
          desc: m[5].trim(),
          amount: parseNum(m[6]),
          time: m[7],
          uid: m[8],
        });
      }
    }
  }
  return rows;
}

export function extractNonEmptyCancelBlocks(nhMap: Record<string, string[]>): NonEmptyCancelBlock[] {
  const blocks: NonEmptyCancelBlock[] = [];
  for (const dt of Object.keys(nhMap).sort()) {
    const lines = nhMap[dt] ?? [];
    let inBody = false;
    let hasReal = false;
    for (const l of lines) {
      if (l.trim() === "##end-header") {
        inBody = true;
        continue;
      }
      if (!inBody) continue;
      const s = l.trim();
      if (s && !s.startsWith("#") && !s.startsWith("-") && !s.startsWith("=") && !s.startsWith("***")) {
        hasReal = true;
        break;
      }
    }
    if (hasReal) {
      blocks.push({ date: dt, lines });
    }
  }
  return blocks;
}
