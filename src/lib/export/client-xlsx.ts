/**
 * Pembangun berkas Excel (.xlsx / OOXML ECMA-376) murni tanpa dependensi eksternal yang berjalan
 * langsung di peramban maupun Node.js (untuk verifikasi round-trip ExcelJS/openpyxl pada pengujian).
 *
 * Fitur:
 * - Satu worksheet tabel sederhana (header tebal beku di baris 1 + AutoFilter + lebar kolom otomatis).
 * - Sel angka (`number`) tetap disimpan sebagai tipe numerik XML (`t="n"`) agar dapat dijumlah/hitung di Excel;
 *   angka tidak berhingga (`NaN`, `Infinity`) diperlakukan kosong agar berkas tetap sah.
 * - Sanitasi injeksi rumus Excel (OWASP CSV/Excel Injection, termasuk spasi/format Unicode) khusus pada sel teks.
 * - Penanganan penuh panjang byte UTF-8 pada header ZIP STORE + CRC-32 IEEE 802.3 dan `<cellStyles>` OOXML.
 */

export type ClientXlsxCellValue = string | number | null | undefined;

export type ClientXlsxNumFmt = "text" | "integer" | "decimal" | "currency";

export interface ClientXlsxColumn {
  header: string;
  width?: number;
  align?: "left" | "right" | "center";
  numFmt?: ClientXlsxNumFmt;
}

export interface ClientXlsxSheet {
  name: string;
  columns: readonly ClientXlsxColumn[];
  rows: readonly (readonly ClientXlsxCellValue[])[];
}

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const EXCEL_MAX_CELL_CHARS = 32_767;
const EXCEL_MAX_SHEET_NAME_CHARS = 31;
const BLOB_REVOKE_DELAY_MS = 10_000;

/** Karakter kontrol yang tidak sah pada XML 1.0 (kecuali TAB 0x09, LF 0x0A, CR 0x0D). */
const XML_ILLEGAL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

/**
 * Awalan karakter berbahaya yang dapat ditafsirkan sebagai rumus/DDE oleh Excel pada sel teks,
 * mencakup whitespace Unicode, karakter zero-width/format (`\p{Cf}`), serta kontrol awal `\t`/`\r`/`\n`.
 */
const FORMULA_INJECTION_RE = /^[\s\u0085\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\p{Cf}]*[=+\-@]|^[\t\r\n]/u;

/** Nama perangkat cadangan Windows yang terlarang sebagai nama berkas dasar. */
const WINDOWS_RESERVED_BASENAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXml(raw: string): string {
  return raw
    .replace(XML_ILLEGAL_CHARS_RE, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncateCodePoints(raw: string, maxCodePoints: number): string {
  if (raw.length <= maxCodePoints) return raw;
  return Array.from(raw).slice(0, maxCodePoints).join("");
}

/** Menetralisir potensi injeksi rumus Excel pada sel teks dengan awalan apostrof. */
export function sanitizeExcelFormulaText(raw: string): string {
  const cleaned = raw.replace(XML_ILLEGAL_CHARS_RE, "");
  if (cleaned.length === 0) return "";
  if (FORMULA_INJECTION_RE.test(cleaned)) {
    return `'${cleaned}`;
  }
  return cleaned;
}

/** Membersihkan nama sheet agar mematuhi batas Excel (maks 31 code point, tanpa []:*?/\' atau "History"). */
export function sanitizeXlsxSheetName(raw: string): string {
  const cleaned = raw
    .replace(XML_ILLEGAL_CHARS_RE, "")
    .replace(/[[\]:*?/\\']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const sliced = truncateCodePoints(cleaned, EXCEL_MAX_SHEET_NAME_CHARS).trim();
  if (sliced.length === 0) return "Data";
  if (/^history$/i.test(sliced)) return "Data History";
  return sliced;
}

/** Membersihkan nama berkas unduhan agar aman lintas sistem operasi dan selalu berakhiran `.xlsx`. */
export function sanitizeXlsxFilename(raw: string): string {
  const trimmed = raw.trim().replace(/(?:\.xlsx)+$/i, "").trim();
  const normalized = trimmed
    .replace(/(\d{2})\/(\d{2})\/(\d{2,4})/g, "$1-$2-$3")
    .replace(/[^0-9A-Za-z._-]+/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/_+/g, "_")
    .slice(0, 120)
    .replace(/^[_.-]+|[_.-]+$/g, "");
  const nonEmpty = normalized.length > 0 ? normalized : "export";
  const safeBase = WINDOWS_RESERVED_BASENAME_RE.test(nonEmpty) ? `_${nonEmpty}` : nonEmpty;
  return `${safeBase}.xlsx`;
}

/** Mengonversi indeks kolom 0-based menjadi huruf kolom Excel (0 -> A, 25 -> Z, 26 -> AA). */
function colLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function resolveDataCellStyle(col: ClientXlsxColumn, numericValue: number | null): number {
  if (numericValue !== null) {
    if (col.numFmt === "currency") return 5;
    if (col.numFmt === "integer") return 3;
    // Bilangan bulat pada kolom desimal memakai format integer agar Excel tidak menampilkan koma/titik gantung.
    if (Number.isInteger(numericValue)) return 3;
    return 4;
  }
  if (col.align === "right") return 6;
  if (col.align === "center") return 7;
  return 2;
}

function buildInlineStringCell(ref: string, styleIdx: number, rawText: string): string {
  const text = truncateCodePoints(rawText, EXCEL_MAX_CELL_CHARS);
  const escaped = escapeXml(text);
  const preserve = /^\s|\s$|[\t\r\n]| {2}/.test(text) ? ' xml:space="preserve"' : "";
  return `<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t${preserve}>${escaped}</t></is></c>`;
}

function buildWorksheetXml(sheet: ClientXlsxSheet): string {
  const colCount = Math.max(1, sheet.columns.length);
  const rowCount = 1 + sheet.rows.length;
  const lastCol = colLetter(colCount - 1);
  const dimensionRef = `A1:${lastCol}${rowCount}`;

  // Hitung lebar kolom otomatis berdasarkan panjang teks header & nilai baris (sisakan ruang tombol AutoFilter).
  const colWidths = sheet.columns.map((col, idx) => {
    if (typeof col.width === "number" && Number.isFinite(col.width) && col.width > 0) {
      return Math.min(Math.max(col.width, 8), 60);
    }
    let maxLen = col.header.length + 3;
    for (const row of sheet.rows) {
      const val = row[idx];
      if (val === null || val === undefined) continue;
      if (typeof val === "number" && !Number.isFinite(val)) continue;
      const str = typeof val === "number" ? val.toLocaleString("id-ID") : String(val);
      const longestLine = str.split("\n").reduce((m, l) => Math.max(m, l.length), 0);
      if (longestLine > maxLen) maxLen = longestLine;
    }
    return Math.min(Math.max(maxLen + 4, 12), 48);
  });

  const colsXml =
    sheet.columns.length > 0
      ? `<cols>${colWidths
          .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w.toFixed(1)}" customWidth="1"/>`)
          .join("")}</cols>`
      : "";

  const rowsXml: string[] = [];

  // Baris 1: header tabel tebal
  const headerCells = sheet.columns
    .map((col, cIdx) => buildInlineStringCell(`${colLetter(cIdx)}1`, 1, sanitizeExcelFormulaText(col.header)))
    .join("");
  rowsXml.push(`<row r="1" ht="22" customHeight="1">${headerCells}</row>`);

  // Baris 2..N: baris data
  for (let rIdx = 0; rIdx < sheet.rows.length; rIdx++) {
    const excelRow = rIdx + 2;
    const row = sheet.rows[rIdx];
    const cells: string[] = [];
    for (let cIdx = 0; cIdx < sheet.columns.length; cIdx++) {
      const raw = row[cIdx];
      if (raw === null || raw === undefined) continue;
      const ref = `${colLetter(cIdx)}${excelRow}`;
      const col = sheet.columns[cIdx];
      if (typeof raw === "number") {
        if (!Number.isFinite(raw)) continue;
        const normalized = Object.is(raw, -0) ? 0 : raw;
        const styleIdx = resolveDataCellStyle(col, normalized);
        cells.push(`<c r="${ref}" t="n" s="${styleIdx}"><v>${normalized}</v></c>`);
      } else {
        const text = sanitizeExcelFormulaText(String(raw));
        if (text.length === 0) continue;
        const styleIdx = resolveDataCellStyle(col, null);
        cells.push(buildInlineStringCell(ref, styleIdx, text));
      }
    }
    rowsXml.push(`<row r="${excelRow}">${cells.join("")}</row>`);
  }

  const autoFilterXml = sheet.columns.length > 0 ? `<autoFilter ref="${dimensionRef}"/>` : "";

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `<dimension ref="${dimensionRef}"/>`,
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
    '<sheetFormatPr defaultRowHeight="18"/>',
    colsXml,
    `<sheetData>${rowsXml.join("")}</sheetData>`,
    autoFilterXml,
    "</worksheet>",
  ].join("");
}

function buildStylesXml(): string {
  // Urutan ECMA-376 wajib: numFmts, fonts, fills (min 2 bawaan: none & gray125), borders, cellStyleXfs, cellXfs, cellStyles.
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<numFmts count="2">',
    '<numFmt numFmtId="164" formatCode="#,##0.###"/>',
    '<numFmt numFmtId="165" formatCode="&quot;Rp &quot;#,##0;-&quot;Rp &quot;#,##0;&quot;Rp &quot;0"/>',
    "</numFmts>",
    '<fonts count="2">',
    '<font><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>',
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>',
    "</fonts>",
    '<fills count="3">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/><bgColor indexed="64"/></patternFill></fill>',
    "</fills>",
    '<borders count="2">',
    "<border><left/><right/><top/><bottom/><diagonal/></border>",
    '<border><left style="thin"><color rgb="FFE2E8F0"/></left><right style="thin"><color rgb="FFE2E8F0"/></right><top style="thin"><color rgb="FFE2E8F0"/></top><bottom style="thin"><color rgb="FFE2E8F0"/></bottom><diagonal/></border>',
    "</borders>",
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="8">',
    // 0: Normal polos (bawaan sel kosong di luar tabel)
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    // 1: header tabel tebal
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
    // 2: sel teks kiri dengan garis batas
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>',
    // 3: bilangan bulat rata kanan
    '<xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>',
    // 4: angka desimal rata kanan
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>',
    // 5: mata uang Rupiah rata kanan
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>',
    // 6: teks rata kanan
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top" wrapText="1"/></xf>',
    // 7: teks rata tengah
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top" wrapText="1"/></xf>',
    "</cellXfs>",
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    "</styleSheet>",
  ].join("");
}

function buildWorkbookXml(sheetName: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets>`,
    "</workbook>",
  ].join("");
}

const CONTENT_TYPES_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
  '<Default Extension="xml" ContentType="application/xml"/>',
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
  "</Types>",
].join("");

const ROOT_RELS_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
  "</Relationships>",
].join("");

const WORKBOOK_RELS_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
  "</Relationships>",
].join("");

function dosDateTime(now: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, now.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  return { dosTime, dosDate };
}

function buildZipStore(entries: readonly { path: string; data: Uint8Array }[], now: Date): Uint8Array {
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = dosDateTime(now);

  interface PreparedEntry {
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc: number;
    offset: number;
  }

  const prepared: PreparedEntry[] = [];
  let localTotalSize = 0;
  let centralTotalSize = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.path);
    const crc = crc32(entry.data);
    prepared.push({ nameBytes, data: entry.data, crc, offset: localTotalSize });
    localTotalSize += 30 + nameBytes.length + entry.data.length;
    centralTotalSize += 46 + nameBytes.length;
  }

  const totalSize = localTotalSize + centralTotalSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let pos = 0;

  // Local File Headers + Data (STORE, method 0, flag 0x0800 UTF-8)
  for (const entry of prepared) {
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true); // version needed 2.0
    view.setUint16(pos + 6, 0x0800, true); // UTF-8 flag
    view.setUint16(pos + 8, 0, true); // compression method 0 (STORE)
    view.setUint16(pos + 10, dosTime, true);
    view.setUint16(pos + 12, dosDate, true);
    view.setUint32(pos + 14, entry.crc, true);
    view.setUint32(pos + 18, entry.data.length, true);
    view.setUint32(pos + 22, entry.data.length, true);
    view.setUint16(pos + 26, entry.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true); // extra field length
    pos += 30;
    out.set(entry.nameBytes, pos);
    pos += entry.nameBytes.length;
    out.set(entry.data, pos);
    pos += entry.data.length;
  }

  // Central Directory Headers
  const centralOffset = pos;
  for (const entry of prepared) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true); // version made by
    view.setUint16(pos + 6, 20, true); // version needed
    view.setUint16(pos + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(pos + 10, 0, true); // STORE
    view.setUint16(pos + 12, dosTime, true);
    view.setUint16(pos + 14, dosDate, true);
    view.setUint32(pos + 16, entry.crc, true);
    view.setUint32(pos + 20, entry.data.length, true);
    view.setUint32(pos + 24, entry.data.length, true);
    view.setUint16(pos + 28, entry.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true); // extra
    view.setUint16(pos + 32, 0, true); // comment
    view.setUint16(pos + 34, 0, true); // disk start
    view.setUint16(pos + 36, 0, true); // internal attrs
    view.setUint32(pos + 38, 0, true); // external attrs
    view.setUint32(pos + 42, entry.offset, true);
    pos += 46;
    out.set(entry.nameBytes, pos);
    pos += entry.nameBytes.length;
  }

  // End of Central Directory Record (EOCD)
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, centralTotalSize, true);
  view.setUint32(pos + 16, centralOffset, true);
  view.setUint16(pos + 20, 0, true);

  return out;
}

/** Membangun byte berkas `.xlsx` 1-sheet yang sah untuk diunduh langsung dari peramban. */
export function buildClientXlsxBytes(sheet: ClientXlsxSheet, now: Date = new Date()): Uint8Array {
  const encoder = new TextEncoder();
  const safeSheetName = sanitizeXlsxSheetName(sheet.name);
  const entries = [
    { path: "[Content_Types].xml", data: encoder.encode(CONTENT_TYPES_XML) },
    { path: "_rels/.rels", data: encoder.encode(ROOT_RELS_XML) },
    { path: "xl/workbook.xml", data: encoder.encode(buildWorkbookXml(safeSheetName)) },
    { path: "xl/_rels/workbook.xml.rels", data: encoder.encode(WORKBOOK_RELS_XML) },
    { path: "xl/styles.xml", data: encoder.encode(buildStylesXml()) },
    { path: "xl/worksheets/sheet1.xml", data: encoder.encode(buildWorksheetXml(sheet)) },
  ];
  return buildZipStore(entries, now);
}

/** Memicu unduhan berkas `.xlsx` di peramban dan membersihkan elemen DOM serta Blob URL secara aman. */
export function downloadClientXlsx(bytes: Uint8Array, rawFilename: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const filename = sanitizeXlsxFilename(rawFilename);
  // Salin ke ArrayBuffer murni agar tipe BlobPart tetap ketat pada TypeScript 5.7+.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: XLSX_MIME });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  try {
    document.body?.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), BLOB_REVOKE_DELAY_MS);
  }
}
