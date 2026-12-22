export const MAX_VHP_POS_OUT_NOTE_LENGTH = 300;

export interface PosOutNoteMenuInput {
  itemName?: unknown;
  qtySold?: unknown;
  qtyConsumed?: unknown;
  cogs?: unknown;
}

function normalizeLabel(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/\s+/g, " ");
}

function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string" && raw.trim() !== "") {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseRawBreakdownArray(rawBreakdown: unknown): unknown[] {
  if (Array.isArray(rawBreakdown)) return rawBreakdown;
  if (typeof rawBreakdown === "string") {
    const trimmed = rawBreakdown.trim();
    if (!trimmed.startsWith("[")) return [];
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Mengekstrak daftar nama menu unik yang terjual dari `menu_breakdown` konsumsi POS VHP,
 * diurutkan dari kontribusi pemakaian bahan terbesar (lalu COGS dan jumlah terjual).
 */
export function extractPosOutMenuNames(rawBreakdown: unknown): string[] {
  const entries = parseRawBreakdownArray(rawBreakdown);
  if (entries.length === 0) return [];

  const parsed: Array<{
    name: string;
    key: string;
    qtyConsumed: number | null;
    cogs: number;
    qtySold: number;
  }> = [];

  for (const item of entries) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as PosOutNoteMenuInput;
    const name = normalizeLabel(rec.itemName);
    if (!name) continue;
    parsed.push({
      name,
      key: name.toLowerCase(),
      qtyConsumed: toFiniteNumber(rec.qtyConsumed),
      cogs: toFiniteNumber(rec.cogs) ?? 0,
      qtySold: toFiniteNumber(rec.qtySold) ?? 0,
    });
  }

  if (parsed.length === 0) return [];

  const merged = new Map<
    string,
    { name: string; hasKnownQty: boolean; qtyConsumed: number; cogs: number; qtySold: number }
  >();
  for (const p of parsed) {
    const hasQty = p.qtyConsumed !== null;
    const q = p.qtyConsumed ?? 0;
    const prev = merged.get(p.key);
    if (prev) {
      if (hasQty) prev.hasKnownQty = true;
      prev.qtyConsumed += q;
      prev.cogs += p.cogs;
      prev.qtySold += p.qtySold;
      if (prev.name === p.key && p.name !== p.key) {
        prev.name = p.name;
      }
    } else {
      merged.set(p.key, {
        name: p.name,
        hasKnownQty: hasQty,
        qtyConsumed: q,
        cogs: p.cogs,
        qtySold: p.qtySold,
      });
    }
  }

  const aggregated = [...merged.values()];
  const hasPositiveNetQty = aggregated.some((m) => m.hasKnownQty && m.qtyConsumed > 1e-12);
  const effective = hasPositiveNetQty
    ? aggregated.filter((m) => m.hasKnownQty && m.qtyConsumed > 1e-12)
    : aggregated;

  return effective
    .sort(
      (a, b) =>
        b.qtyConsumed - a.qtyConsumed ||
        b.cogs - a.cogs ||
        b.qtySold - a.qtySold ||
        a.name.localeCompare(b.name, "id"),
    )
    .map((m) => m.name);
}

/**
 * Memformat catatan pergerakan `out_vhp` dengan menyebut nama menu VHP yang terjual:
 * `OUT otomatis resep POS ({outlet}, dari menu {nama_menu_yang_terjual})`.
 * Menjaga panjang <= `maxLength` (bawaan 300) tanpa memutus tanda kurung penutup.
 */
export function formatVhpPosOutNote(params: {
  outletName: string;
  menuBreakdown: unknown;
  fallbackMenuCount?: number;
  maxLength?: number | null;
}): string {
  const rawOutlet = normalizeLabel(params.outletName) || "POS";
  const limit =
    params.maxLength === null
      ? Number.POSITIVE_INFINITY
      : Math.max(48, Math.trunc(params.maxLength ?? MAX_VHP_POS_OUT_NOTE_LENGTH));
  const menuNames = extractPosOutMenuNames(params.menuBreakdown);

  if (menuNames.length === 0) {
    const count =
      typeof params.fallbackMenuCount === "number" &&
      Number.isFinite(params.fallbackMenuCount) &&
      params.fallbackMenuCount >= 0
        ? Math.trunc(params.fallbackMenuCount)
        : 0;
    const head = "OUT otomatis resep POS (";
    const tail = `, ${count} menu)`;
    const full = `${head}${rawOutlet}${tail}`;
    if (full.length <= limit) return full;
    const availOutlet = limit - head.length - tail.length - 1;
    if (availOutlet >= 1) {
      const clipped = rawOutlet.slice(0, availOutlet).trimEnd() || rawOutlet.slice(0, availOutlet);
      return `${head}${clipped}…${tail}`;
    }
    return `${head}${tail}`.slice(0, limit);
  }

  const head = "OUT otomatis resep POS (";
  const mid = ", dari menu ";
  const minFirstReserve = 3;
  const menuReserve = Number.isFinite(limit)
    ? Math.min(24, Math.max(minFirstReserve, limit - head.length - mid.length - 4))
    : 24;
  let outlet = rawOutlet;
  if (Number.isFinite(limit) && head.length + outlet.length + mid.length + menuReserve > limit) {
    const maxOutletChars = Math.max(1, limit - head.length - mid.length - menuReserve);
    if (maxOutletChars >= 2) {
      const clipped =
        rawOutlet.slice(0, maxOutletChars - 1).trimEnd() || rawOutlet.slice(0, maxOutletChars - 1);
      outlet = `${clipped}…`;
    } else {
      outlet = rawOutlet.slice(0, 1);
    }
  }

  const prefix = `${head}${outlet}${mid}`;
  const allJoined = menuNames.join(", ");
  if (prefix.length + allJoined.length + 1 <= limit) {
    return `${prefix}${allJoined})`;
  }

  const kept: string[] = [];
  for (let i = 0; i < menuNames.length; i++) {
    const candidate = kept.length === 0 ? menuNames[i] : `${kept.join(", ")}, ${menuNames[i]}`;
    const remaining = menuNames.length - (i + 1);
    const suffix = remaining > 0 ? `, +${remaining} menu lain)` : ")";
    if (prefix.length + candidate.length + suffix.length <= limit) {
      kept.push(menuNames[i]);
    } else {
      break;
    }
  }

  if (kept.length > 0) {
    const remaining = menuNames.length - kept.length;
    return `${prefix}${kept.join(", ")}${remaining > 0 ? `, +${remaining} menu lain)` : ")"}`;
  }

  const remaining = menuNames.length - 1;
  const fullSuffix = remaining > 0 ? `…, +${remaining} menu lain)` : "…)";
  const suffix =
    !Number.isFinite(limit) || prefix.length + 1 + fullSuffix.length <= limit ? fullSuffix : "…)";
  const availFirst = Math.max(1, limit - prefix.length - suffix.length);
  const clippedFirst = menuNames[0].slice(0, availFirst).trimEnd() || menuNames[0].slice(0, availFirst);
  return `${prefix}${clippedFirst}${suffix}`;
}
