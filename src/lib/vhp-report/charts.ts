/**
 * Generator grafik SVG murni bergaya Combit List & Label LLCHART (bingkai abu #E0E0E0
 * dan palet Color0..Color11 dari templat segmstat.lst & rm-revenue.lst e1-VHP Pro).
 */

import { escHtml, fmtNum } from "./parsers";

export const LLCHART_COLORS: readonly string[] = [
  "#FF6565",
  "#4D88FF",
  "#55CC55",
  "#FFB347",
  "#B266FF",
  "#33C1DB",
  "#FF66B2",
  "#8C8C8C",
  "#CC9900",
  "#009999",
  "#CC6699",
  "#6699CC",
];

export interface BarChartOptions {
  unitLabel?: string;
  width?: number;
  height?: number;
  horizontal?: boolean;
  valueDec?: number;
  barColor?: string;
}

export interface GroupedBarSeries {
  name: string;
  values: number[];
  color: string;
}

export interface GroupedBarChartOptions {
  unitLabel?: string;
  width?: number;
  height?: number;
}

export interface PieChartOptions {
  width?: number;
  height?: number;
}

export function svgBarChart(
  title: string,
  items: ReadonlyArray<readonly [string, number]>,
  options: BarChartOptions = {},
): string {
  const clean = items
    .filter(([, v]) => typeof v === "number" && Number.isFinite(v))
    .map(([k, v]) => [String(k), Number(v)] as const);
  if (clean.length === 0) return "";

  const unitLabel = options.unitLabel ?? "";
  const width = options.width ?? 500;
  const height = options.height ?? 215;
  const horizontal = options.horizontal ?? false;
  const valueDec = options.valueDec ?? 0;
  const barColor = options.barColor;

  const maxV = Math.max(...clean.map(([, v]) => Math.abs(v)), 1);
  const svgParts: string[] = [
    `<div class="ll-chart-box" style="width:${width + 10}px;">`,
    `<div class="ll-chart-title">${escHtml(title)}</div>`,
    `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" style="display:block;background:#E0E0E0;">`,
  ];

  if (!horizontal) {
    const ml = 62;
    const mr = 16;
    const mt = 24;
    const mb = 58;
    const pw = width - ml - mr;
    const ph = height - mt - mb;

    svgParts.push(`<rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="#FFFFFF" stroke="#666" stroke-width="0.8"/>`);

    for (let g = 0; g < 5; g += 1) {
      const gy = mt + ph - (ph * g) / 4;
      const gv = (maxV * g) / 4;
      svgParts.push(
        `<line x1="${ml}" y1="${gy.toFixed(1)}" x2="${ml + pw}" y2="${gy.toFixed(1)}" stroke="#CCCCCC" stroke-width="0.6" stroke-dasharray="2,2"/>`,
      );
      const lbl =
        maxV >= 5e6
          ? `${fmtNum(gv / 1e6, 1)}M`
          : maxV >= 1e4
            ? `${fmtNum(gv / 1e3, 0)}K`
            : fmtNum(gv, valueDec);
      svgParts.push(
        `<text x="${ml - 5}" y="${(gy + 3).toFixed(1)}" text-anchor="end" font-family="Arial Narrow,Arial" font-size="8.2" fill="#111">${escHtml(lbl)}</text>`,
      );
    }

    const n = clean.length;
    const step = pw / Math.max(n, 1);
    const bw = Math.max(1.5, Math.min(30, step * 0.65));
    const rotateLbl = n > 5 || (width < 390 && n > 3);

    clean.forEach(([lbl, val], idx) => {
      const bh = (Math.max(val, 0) / maxV) * (ph - 12);
      const bx = ml + idx * step + (step - bw) / 2;
      const by = mt + ph - bh;
      const col = barColor ?? LLCHART_COLORS[idx % LLCHART_COLORS.length];

      svgParts.push(
        `<rect x="${(bx + 2).toFixed(1)}" y="${Math.max(by - 2, mt).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="#888888" opacity="0.35"/>`,
      );
      svgParts.push(
        `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${col}" stroke="#333" stroke-width="0.6"/>`,
      );

      if (n <= 16) {
        const vtxt = maxV >= 5e6 ? `${fmtNum(val / 1e6, 1)}M` : fmtNum(val, valueDec);
        svgParts.push(
          `<text x="${(bx + bw / 2).toFixed(1)}" y="${(by - 3).toFixed(1)}" text-anchor="middle" font-family="Arial Narrow,Arial" font-size="7.4" font-weight="bold" fill="#111">${escHtml(vtxt)}</text>`,
        );
      }

      const short = n <= 12 ? lbl.slice(0, 12) : lbl.slice(0, 6);
      const rot = rotateLbl ? ` transform="rotate(-34 ${(bx + bw / 2).toFixed(1)} ${(mt + ph + 10).toFixed(1)})"` : "";
      const anchor = rotateLbl ? "end" : "middle";
      svgParts.push(
        `<text x="${(bx + bw / 2).toFixed(1)}" y="${(mt + ph + 11).toFixed(1)}" text-anchor="${anchor}" font-family="Arial Narrow,Arial" font-size="7.8" fill="#111"${rot}>${escHtml(short)}</text>`,
      );
    });

    if (unitLabel) {
      svgParts.push(
        `<text x="${ml + pw}" y="${mt - 6}" text-anchor="end" font-family="Arial Narrow,Arial" font-size="7.8" font-style="italic" fill="#333">${escHtml(unitLabel)}</text>`,
      );
    }
  } else {
    const ml = 148;
    const mr = 14;
    const mt = 12;
    const mb = 18;
    const pw = width - ml - mr;
    const ph = height - mt - mb;
    // Sisakan ruang internal untuk teks nilai di sebelah kanan batang agar tidak melewati tepi kotak putih.
    const labelPad = Math.min(62, Math.max(48, Math.floor(pw * 0.22)));
    const maxBarW = Math.max(20, pw - labelPad);

    svgParts.push(`<rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="#FFFFFF" stroke="#666" stroke-width="0.8"/>`);
    const n = clean.length;
    const step = ph / Math.max(n, 1);
    const bh = Math.max(7, Math.min(16, step * 0.66));

    clean.forEach(([lbl, val], idx) => {
      const bw = (Math.max(val, 0) / maxV) * maxBarW;
      const by = mt + idx * step + (step - bh) / 2;
      const col = barColor ?? LLCHART_COLORS[idx % LLCHART_COLORS.length];

      svgParts.push(
        `<rect x="${ml.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${col}" stroke="#333" stroke-width="0.6"/>`,
      );
      svgParts.push(
        `<text x="${ml - 5}" y="${(by + bh * 0.75).toFixed(1)}" text-anchor="end" font-family="Arial Narrow,Arial" font-size="8.2" fill="#111">${escHtml(lbl.slice(0, 24))}</text>`,
      );
      const vtxt = maxV >= 1e7 ? `${fmtNum(val / 1e6, 2)}M` : fmtNum(val, valueDec);
      svgParts.push(
        `<text x="${(ml + bw + 4).toFixed(1)}" y="${(by + bh * 0.75).toFixed(1)}" text-anchor="start" font-family="Arial Narrow,Arial" font-size="8" font-weight="bold" fill="#111">${escHtml(vtxt)}</text>`,
      );
    });
  }

  svgParts.push("</svg></div>");
  return svgParts.join("");
}

export function svgGroupedBarChart(
  title: string,
  categories: readonly string[],
  series: readonly GroupedBarSeries[],
  options: GroupedBarChartOptions = {},
): string {
  if (categories.length === 0 || series.length === 0) return "";

  const unitLabel = options.unitLabel ?? "";
  const width = options.width ?? 510;
  const height = options.height ?? 215;

  const rawVals: number[] = [];
  for (const s of series) {
    for (const v of s.values) {
      if (Number.isFinite(v)) rawVals.push(v);
    }
  }
  const rawMin = rawVals.length > 0 ? Math.min(0, ...rawVals) : 0;
  const rawMax = rawVals.length > 0 ? Math.max(0, ...rawVals) : 1;
  const hasNegative = rawMin < 0;
  const domainMin = hasNegative ? rawMin * 1.12 : 0;
  const domainMax = rawMax > 0 ? (hasNegative ? rawMax * 1.06 : rawMax) : hasNegative ? 0 : 1;
  const domainSpan = Math.max(domainMax - domainMin, 1);
  const scaleRef = Math.max(Math.abs(domainMax), Math.abs(domainMin), 1);

  const ml = 68;
  const mr = 16;
  const mt = 28;
  const mb = 44;
  const pw = width - ml - mr;
  const ph = height - mt - mb;
  const padY = 4;
  const innerH = Math.max(ph - padY * 2, 10);
  const valueToY = (v: number) => mt + padY + ((domainMax - v) / domainSpan) * innerH;
  const zeroY = valueToY(0);

  const parts: string[] = [
    `<div class="ll-chart-box" style="width:${width + 10}px;">`,
    `<div class="ll-chart-title">${escHtml(title)}</div>`,
    `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" style="display:block;background:#E0E0E0;">`,
    `<rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="#FFFFFF" stroke="#666" stroke-width="0.8"/>`,
  ];

  let lx = ml;
  for (const s of series) {
    parts.push(`<rect x="${lx.toFixed(1)}" y="7" width="10" height="8" fill="${s.color}" stroke="#333" stroke-width="0.5"/>`);
    parts.push(
      `<text x="${(lx + 13).toFixed(1)}" y="14" font-family="Arial Narrow,Arial" font-size="8.2" fill="#111">${escHtml(s.name)}</text>`,
    );
    lx += Math.max(72, s.name.length * 5.2 + 22);
  }
  if (unitLabel) {
    parts.push(
      `<text x="${ml + pw}" y="14" text-anchor="end" font-family="Arial Narrow,Arial" font-size="8" font-style="italic" fill="#333">${escHtml(unitLabel)}</text>`,
    );
  }

  for (let g = 0; g < 5; g += 1) {
    const gv = domainMin + (domainSpan * g) / 4;
    const gy = valueToY(gv);
    parts.push(
      `<line x1="${ml}" y1="${gy.toFixed(1)}" x2="${ml + pw}" y2="${gy.toFixed(1)}" stroke="#CCCCCC" stroke-width="0.6" stroke-dasharray="2,2"/>`,
    );
    const lbl =
      scaleRef >= 1e9
        ? `${fmtNum(gv / 1e9, 2)}B`
        : scaleRef >= 5e6
          ? `${fmtNum(gv / 1e6, 1)}M`
          : fmtNum(gv, 0);
    parts.push(
      `<text x="${ml - 5}" y="${(gy + 3).toFixed(1)}" text-anchor="end" font-family="Arial Narrow,Arial" font-size="8.2" fill="#111">${escHtml(lbl)}</text>`,
    );
  }

  if (hasNegative) {
    parts.push(
      `<line x1="${ml}" y1="${zeroY.toFixed(1)}" x2="${ml + pw}" y2="${zeroY.toFixed(1)}" stroke="#333333" stroke-width="0.9"/>`,
    );
  }

  const nc = categories.length;
  const ns = series.length;
  const gstep = pw / Math.max(nc, 1);
  const bw = Math.max(5, Math.min(22, (gstep * 0.72) / Math.max(ns, 1)));

  categories.forEach((cat, ci) => {
    const gx = ml + ci * gstep + (gstep - bw * ns) / 2;
    series.forEach((s, si) => {
      const raw = ci < s.values.length ? s.values[ci] : 0;
      const val = Number.isFinite(raw) ? raw : 0;
      const valY = valueToY(val);
      const by = Math.min(zeroY, valY);
      const bh = Math.abs(zeroY - valY);
      const bx = gx + si * bw;
      parts.push(
        `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${s.color}" stroke="#333" stroke-width="0.5"/>`,
      );
    });
    parts.push(
      `<text x="${(ml + ci * gstep + gstep / 2).toFixed(1)}" y="${(mt + ph + 13).toFixed(1)}" text-anchor="middle" font-family="Arial Narrow,Arial" font-size="8.2" fill="#111">${escHtml(cat.slice(0, 14))}</text>`,
    );
  });

  parts.push("</svg></div>");
  return parts.join("");
}

export function svgPieChart(
  title: string,
  items: ReadonlyArray<readonly [string, number]>,
  options: PieChartOptions = {},
): string {
  let clean = items
    .filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v > 0)
    .map(([k, v]) => [String(k), Math.max(Number(v), 0)] as [string, number]);
  const total = clean.reduce((acc, [, v]) => acc + v, 0);
  if (total <= 0) return "";

  clean.sort((a, b) => b[1] - a[1]);
  if (clean.length > 7) {
    const other = clean.slice(7).reduce((acc, [, v]) => acc + v, 0);
    clean = [...clean.slice(0, 7), ["Lainnya", other]];
  }

  const width = options.width ?? 440;
  const height = options.height ?? 215;
  const cx = 105;
  const cy = 108;
  const r = 78;

  const parts: string[] = [
    `<div class="ll-chart-box" style="width:${width + 10}px;">`,
    `<div class="ll-chart-title">${escHtml(title)}</div>`,
    `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" style="display:block;background:#E0E0E0;">`,
    `<ellipse cx="${cx}" cy="${cy + 8}" rx="${r}" ry="${(r * 0.92).toFixed(1)}" fill="#999999" opacity="0.45"/>`,
  ];

  let ang = -Math.PI / 2;
  clean.forEach(([, val], idx) => {
    const frac = val / total;
    const sweep = frac * 2 * Math.PI;
    const col = LLCHART_COLORS[idx % LLCHART_COLORS.length];
    if (clean.length === 1 || frac >= 0.9999) {
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${col}" stroke="#222" stroke-width="0.7"/>`);
    } else {
      const x1 = cx + r * Math.cos(ang);
      const y1 = cy + r * Math.sin(ang);
      const x2 = cx + r * Math.cos(ang + sweep);
      const y2 = cy + r * Math.sin(ang + sweep);
      const laf = sweep > Math.PI ? 1 : 0;
      parts.push(
        `<path d="M ${cx.toFixed(1)} ${cy.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 ${laf} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${col}" stroke="#222" stroke-width="0.7"/>`,
      );
    }
    ang += sweep;
  });

  const lx = 205;
  const ly = 20;
  parts.push(
    `<rect x="${lx - 6}" y="${ly - 8}" width="${width - lx - 4}" height="${clean.length * 20 + 14}" fill="#FFFFFF" stroke="#666" stroke-width="0.7"/>`,
  );
  clean.forEach(([lbl, val], idx) => {
    const col = LLCHART_COLORS[idx % LLCHART_COLORS.length];
    const pct = (val / total) * 100;
    const yy = ly + idx * 20;
    parts.push(`<rect x="${lx}" y="${yy}" width="10" height="10" fill="${col}" stroke="#222" stroke-width="0.5"/>`);
    parts.push(
      `<text x="${lx + 15}" y="${(yy + 8.5).toFixed(1)}" font-family="Arial Narrow,Arial" font-size="8.4" fill="#111">${escHtml(lbl.slice(0, 22))} (${pct.toFixed(1)}%)</text>`,
    );
  });

  parts.push("</svg></div>");
  return parts.join("");
}
