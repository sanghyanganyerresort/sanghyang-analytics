import "server-only";

import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
  PDFString,
  type PDFContext,
  type PDFObject,
} from "pdf-lib";
import { localLaunchOptions } from "@/lib/browser-launch";
import { escHtml } from "./parsers";
import { buildMarkedVhpBodyHtml, buildMarkedVhpIndexHtml, formatPeriodShort, normalizeLicenseNumber } from "./render-html";
import type { MarkedVhpReportInput, MarkedVhpReportStats } from "./types";

const RID_OUTLINE_RE = /\[\[(R\d{3})\]\]/;

function decodePdfText(obj: PDFObject | undefined): string {
  if (obj instanceof PDFString) return obj.decodeText();
  if (obj instanceof PDFHexString) return obj.decodeText();
  return "";
}

function collectNamedDestsFromTree(
  ctx: PDFContext,
  nodeObj: PDFObject | undefined,
  destsMap: Map<string, PDFObject>,
  visited: Set<string>,
): void {
  const node = nodeObj instanceof PDFRef ? ctx.lookup(nodeObj) : nodeObj;
  if (!(node instanceof PDFDict)) return;
  if (nodeObj instanceof PDFRef) {
    const key = nodeObj.toString();
    if (visited.has(key)) return;
    visited.add(key);
  }

  const namesArr = ctx.lookup(node.get(PDFName.of("Names")));
  if (namesArr instanceof PDFArray) {
    for (let i = 0; i + 1 < namesArr.size(); i += 2) {
      const nameObj = ctx.lookup(namesArr.get(i));
      const valObj = namesArr.get(i + 1);
      const nameStr = decodePdfText(nameObj);
      if (nameStr && valObj) {
        destsMap.set(nameStr, valObj);
      }
    }
  }

  const kidsArr = ctx.lookup(node.get(PDFName.of("Kids")));
  if (kidsArr instanceof PDFArray) {
    for (let i = 0; i < kidsArr.size(); i += 1) {
      collectNamedDestsFromTree(ctx, kidsArr.get(i), destsMap, visited);
    }
  }
}

function resolveDestToPageNumber(
  ctx: PDFContext,
  rawDestObj: PDFObject | undefined,
  refToPage: ReadonlyMap<string, number>,
  namedDests: ReadonlyMap<string, PDFObject>,
  catalogDests: PDFDict | undefined,
): number | null {
  if (!rawDestObj) return null;
  let resolved: PDFObject | undefined = rawDestObj instanceof PDFRef ? ctx.lookup(rawDestObj) : rawDestObj;

  if (resolved instanceof PDFString || resolved instanceof PDFHexString) {
    const nameKey = resolved.decodeText();
    const mapped = namedDests.get(nameKey);
    resolved = mapped instanceof PDFRef ? ctx.lookup(mapped) : mapped;
  } else if (resolved instanceof PDFName) {
    const nameKey = resolved.decodeText();
    const mapped = namedDests.get(nameKey) ?? catalogDests?.get(resolved);
    resolved = mapped instanceof PDFRef ? ctx.lookup(mapped) : mapped;
  }

  if (resolved instanceof PDFDict) {
    const dEntry = resolved.get(PDFName.of("D"));
    resolved = dEntry instanceof PDFRef ? ctx.lookup(dEntry) : dEntry;
  }

  if (resolved instanceof PDFArray && resolved.size() > 0) {
    const first = resolved.get(0);
    if (first instanceof PDFRef) {
      return refToPage.get(first.toString()) ?? null;
    }
  }

  return null;
}

/**
 * Membaca pohon `/Outlines` bawaan Chrome (`page.pdf({ outline: true })`) langsung dari
 * buffer PDF menggunakan `pdf-lib` (tanpa `pdftotext` dan tanpa dependensi OS eksternal).
 */
export async function extractRidPageMapFromPdf(
  pdfBytes: Uint8Array,
): Promise<{ pageMap: Record<string, number>; totalPages: number }> {
  const doc = await PDFDocument.load(pdfBytes);
  const pages = doc.getPages();
  const refToPage = new Map<string, number>();
  pages.forEach((p, idx) => {
    refToPage.set(p.ref.toString(), idx + 1);
  });

  const ctx = doc.context;
  const namedDests = new Map<string, PDFObject>();
  const namesDict = ctx.lookup(doc.catalog.get(PDFName.of("Names")));
  if (namesDict instanceof PDFDict) {
    const destsTree = namesDict.get(PDFName.of("Dests"));
    if (destsTree) {
      collectNamedDestsFromTree(ctx, destsTree, namedDests, new Set());
    }
  }
  const catalogDestsRaw = ctx.lookup(doc.catalog.get(PDFName.of("Dests")));
  const catalogDests = catalogDestsRaw instanceof PDFDict ? catalogDestsRaw : undefined;

  const pageMap: Record<string, number> = {};
  const outlinesRaw = doc.catalog.get(PDFName.of("Outlines"));
  const outlines = outlinesRaw instanceof PDFRef ? ctx.lookup(outlinesRaw) : outlinesRaw;

  const visited = new Set<string>();
  const walkSiblings = (startObj: PDFObject | undefined): void => {
    let curObj: PDFObject | undefined = startObj;
    while (curObj) {
      if (curObj instanceof PDFRef) {
        const key = curObj.toString();
        if (visited.has(key)) break;
        visited.add(key);
      }
      const dict = curObj instanceof PDFRef ? ctx.lookup(curObj) : curObj;
      if (!(dict instanceof PDFDict)) break;

      const titleObj = dict.get(PDFName.of("Title"));
      const titleText = decodePdfText(titleObj instanceof PDFRef ? ctx.lookup(titleObj) : titleObj);
      const match = RID_OUTLINE_RE.exec(titleText);

      if (match) {
        const rid = match[1];
        if (!(rid in pageMap)) {
          let destCandidate = dict.get(PDFName.of("Dest"));
          if (!destCandidate) {
            const actionObj = dict.get(PDFName.of("A"));
            const actionDict = actionObj instanceof PDFRef ? ctx.lookup(actionObj) : actionObj;
            if (actionDict instanceof PDFDict) {
              destCandidate = actionDict.get(PDFName.of("D"));
            }
          }
          const pageNo = resolveDestToPageNumber(ctx, destCandidate, refToPage, namedDests, catalogDests);
          if (pageNo !== null) {
            pageMap[rid] = pageNo;
          }
        }
      }

      const firstChild = dict.get(PDFName.of("First"));
      if (firstChild) {
        walkSiblings(firstChild);
      }
      curObj = dict.get(PDFName.of("Next"));
    }
  };

  if (outlines instanceof PDFDict) {
    walkSiblings(outlines.get(PDFName.of("First")));
  }

  return { pageMap, totalPages: pages.length };
}

async function bukaBrowser() {
  if (process.env.VERCEL) {
    const chromium = (await import("@sparticuz/chromium")).default;
    const { launch, defaultArgs } = await import("puppeteer-core");
    return launch({
      args: await defaultArgs({ args: chromium.args, headless: "shell" }),
      executablePath: await chromium.executablePath(),
      headless: "shell",
    });
  }

  const puppeteer = await import("puppeteer");
  return puppeteer.default.launch(localLaunchOptions());
}

export function buildBodyFooterTemplate(hotelName: string, periodStr: string): string {
  return `
    <div style="width:100%; font-family: Arial, Helvetica, sans-serif; font-size: 7.5pt; color: #222;
                padding: 0 12mm; display: flex; justify-content: space-between; align-items: center;
                border-top: 0.5px solid #888; padding-top: 2px;">
      <span>${escHtml(hotelName)} — Marked VHP Pro Reports (Period: ${escHtml(periodStr)})</span>
      <span style="font-weight:bold;">- Page <span class="pageNumber"></span> of <span class="totalPages"></span> -</span>
      <span>Designed by SINDATA / VHP Reports</span>
    </div>
  `;
}

export async function mergeIndexAndBodyPdfs(
  indexBytes: Uint8Array,
  bodyBytes: Uint8Array,
  title?: string,
): Promise<{ pdf: Uint8Array; totalPages: number }> {
  const [indexDoc, bodyDoc] = await Promise.all([PDFDocument.load(indexBytes), PDFDocument.load(bodyBytes)]);
  const merged = await PDFDocument.create();
  if (title) {
    merged.setTitle(title);
  }
  merged.setProducer("Sanghyang Analytics — VHP Pro Report Builder");
  merged.setCreator("SINDATA / VHP Reports");

  const indexPages = await merged.copyPages(indexDoc, indexDoc.getPageIndices());
  for (const page of indexPages) {
    merged.addPage(page);
  }
  const bodyPages = await merged.copyPages(bodyDoc, bodyDoc.getPageIndices());
  for (const page of bodyPages) {
    merged.addPage(page);
  }

  const pdf = await merged.save();
  return { pdf, totalPages: merged.getPageCount() };
}

export interface RenderedMarkedVhpPdf {
  pdf: Uint8Array;
  stats: MarkedVhpReportStats;
  pageMap: Record<string, number>;
  totalBodyPages: number;
  totalPages: number;
}

/**
 * Merender paket lengkap Marked VHP Report PDF melalui pipeline 2-pass dalam satu peluncuran browser:
 *   Pass 1 -> Render body A4 Landscape dengan `outline: true`, lalu ekstrak peta halaman eksak 99 RID via `pdf-lib`.
 *   Pass 2 -> Render Indeks Romawi A4 Portrait dengan nomor halaman nyata, lalu gabungkan `index + body` via `pdf-lib`.
 */
export async function renderMarkedVhpPdf(input: MarkedVhpReportInput): Promise<RenderedMarkedVhpPdf> {
  const { bodyHtml, stats } = buildMarkedVhpBodyHtml(input);
  const hi = input.hotelInfo ?? {};
  const hotelName = String(hi.htlName ?? hi["htl-name"] ?? "SANGHYANG INDAH SPA RESORT").trim();
  const licNr = normalizeLicenseNumber(hi.licNr ?? hi["lic-nr"]);
  const periodStr = formatPeriodShort(input.startDate, input.endDate);
  const comparisonLabel = input.comparisonLabel || formatPeriodShort(input.comparisonStartDate, input.comparisonEndDate);

  let browser;
  try {
    browser = await bukaBrowser();

    // Pass 1: Render Body A4 Landscape + /Outlines untuk pemetaan halaman eksak
    const bodyPage = await browser.newPage();
    await bodyPage.setJavaScriptEnabled(false);
    await bodyPage.setRequestInterception(true);
    bodyPage.on("request", (req) => {
      const u = req.url();
      if (u.startsWith("data:") || u.startsWith("about:")) {
        void req.continue();
      } else {
        void req.abort();
      }
    });
    let bodyPdfBytes: Uint8Array;
    try {
      await bodyPage.setContent(bodyHtml, { waitUntil: "load" });
      await bodyPage.evaluate(() => document.fonts.ready.then(() => undefined));
      bodyPdfBytes = await bodyPage.pdf({
        format: "A4",
        landscape: true,
        printBackground: true,
        outline: true,
        displayHeaderFooter: true,
        headerTemplate: "<div></div>",
        footerTemplate: buildBodyFooterTemplate(hotelName, periodStr),
        margin: { top: "9mm", right: "10mm", bottom: "13mm", left: "10mm" },
      });
    } finally {
      await bodyPage.close();
    }

    const { pageMap, totalPages: totalBodyPages } = await extractRidPageMapFromPdf(bodyPdfBytes);

    // Pass 2: Render Indeks Romawi A4 Portrait dengan nomor halaman eksak
    const indexHtml = buildMarkedVhpIndexHtml(pageMap, totalBodyPages, {
      startDate: input.startDate,
      endDate: input.endDate,
      comparisonLabel,
      printedAtWib: input.printedAtWib,
      hotelName,
      licNr,
    });

    const indexPage = await browser.newPage();
    await indexPage.setJavaScriptEnabled(false);
    await indexPage.setRequestInterception(true);
    indexPage.on("request", (req) => {
      const u = req.url();
      if (u.startsWith("data:") || u.startsWith("about:")) {
        void req.continue();
      } else {
        void req.abort();
      }
    });
    let indexPdfBytes: Uint8Array;
    try {
      await indexPage.setContent(indexHtml, { waitUntil: "load" });
      await indexPage.evaluate(() => document.fonts.ready.then(() => undefined));
      indexPdfBytes = await indexPage.pdf({
        format: "A4",
        landscape: false,
        printBackground: true,
        preferCSSPageSize: true,
        margin: { top: "0mm", right: "0mm", bottom: "0mm", left: "0mm" },
      });
    } finally {
      await indexPage.close();
    }

    const { pdf, totalPages } = await mergeIndexAndBodyPdfs(
      indexPdfBytes,
      bodyPdfBytes,
      `Marked VHP Report (${periodStr}) — ${hotelName}`,
    );

    return {
      pdf,
      stats,
      pageMap,
      totalBodyPages,
      totalPages,
    };
  } finally {
    await browser?.close();
  }
}
