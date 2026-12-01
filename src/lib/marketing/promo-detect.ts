// Audit Promo, automatic (owner, 24 Nov: "tiap tarik data dia bisa otomatis"): which Instagram posts carry an
// offer, for which menus of the VHP till, and for what written/hashtag/alt-text period. Checked on 200
// real posts of 24 Nov 2026 (data/raw/instagram_api_20261124.json). An offer counts only when its sentence
// also names a menu sold in the till, so "free entry" or "free kiss" never becomes an audit.

import type { OutletKey } from "./market-intelligence-types";
import { formatPromoPeriodNote, parsePromoDateRange } from "./outlet-promo-parse";

export type VhpMenu = { outlet: string; description: string };
export type PromoPost = {
  id: string;
  caption?: string;
  /** Teks alternatif/aksesibilitas gambar dari Instagram (bila tersedia dari sinkronisasi). */
  alt_text?: string | null;
  /** Teks hasil bacaan visual/OCR thumbnail atau poster (bila tersedia). */
  image_text?: string | null;
  timestamp: string;
  permalink: string;
  outlet_username: string;
};
export type PromoItem = {
  outlet: string;
  keyword: string;
  title: string;
  /** Awal dan akhir periode promo (YYYY-MM-DD WIB) bila tertulis di takarir, tagar, atau teks gambar. */
  promoStart?: string | null;
  promoEnd?: string | null;
};
export type DetectedPromo = {
  date: string;
  permalink: string;
  promoStart?: string | null;
  promoEnd?: string | null;
  items: PromoItem[];
};

/**
 * Outlet names as stored in social_promo_events, the name in the till, the Marketing outlet tabs they belong to, and
 * how posts refer to them. One till serves Dragon Beach Club and d'Bar, so its audits show on both tabs.
 */
const OUTLETS = [
  { name: "d'Spa", till: "d'Spa", keys: ["dspa"], said: /d['’`]?\s?spa\b|#dspa|aquamedic|treatments?\b|sanghyang\s?massage/i },
  { name: "Dragon Beach Club (Indoor)", till: "d'Bar Karaoke & DBC", keys: ["dragon-beach-club", "dbar"], said: /dragon\s?beach\s?club|#?dragonbeachclub|\bdbc\b|d['’`]?\s?bar\b|karaoke/i },
  { name: "d'Bistro", till: "d'Bistro", keys: ["dbistro"], said: /d['’`]?\s?bistro|#dbistro/i },
  { name: "Sunset Grill", till: "Sunset Grill", keys: ["sunset-grill"], said: /sunset\s?grill/i },
] as const satisfies readonly { name: string; till: string; keys: readonly OutletKey[]; said: RegExp }[];

const OFFER =
  /(?:disk?on|disc(?:ount)?\.?)\s*(?:hingga|up to|s\/d)?\s*\d{1,2}\s*%|\d{1,2}\s*%\s*(?:off|disc|disk)|buy\s*\d+\s*(?:get|disc)|beli\s*\d+\s*(?:gratis|disk|disc|dapat)|\b(?:gratis|free)\s+(?!entry|park|parkir|tiket|masuk|wifi|live)\w+/i;
/** What is given away is not what is promoted: "Lobster gratis 2 Mocktails" → Lobster. */
const GIVEAWAY = /\b(?:gratis|free|bonus)\s+[^,.!?\n]*?(?=\s+(?:untuk|for|setiap|tiap)\b|[,.!?\n]|$)/gi;
/** Words posts use for a menu the till names differently. */
const SAME: Record<string, string> = { crab: "kepiting", crabs: "kepiting", cocktails: "cocktail", mocktails: "mocktail", lobsters: "lobster" };
/** Too general to point at a menu on their own. */
const STOP = new Set(
  "ayam ikan nasi goreng bakar saus asam manis pedas panas dingin besar kecil spesial special hari semua varian menu promo november desember oktober sunset grill seafood sanghyang indah resort hotspring hair spa single couple bottle dengan untuk yang dari saja gratis free item all alami segar enak paket package beach club dragon tequila vodka regal plata kerang ice with and fresh hangat rasa original royal classic premium party night malam member members disc disct diskon discount off buy beli get happy hour".split(" "),
);

/** "Herradura" = "HERADURA", "Grey Goose" = "GREYGOOSE", "Martell" = "MARTEL": letters and digits only, doubled letters once. */
const squeeze = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "").replace(/([a-z])\1+/g, "$1");
const words = (s: string) => s.normalize("NFKD").match(/[A-Za-z0-9]+/g) ?? [];
const wibDate = (iso: string) => new Date(new Date(iso).getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

/** Every run of 1–3 words of the outlet's menu names, by its squeezed form → the words as the till writes them. */
function phrases(menus: VhpMenu[], till: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of menus) {
    // Tenths of a weighed dish and the till's own discount lines are not menus.
    if (m.outlet !== till || /^\(0[.,]1\s*ons\)/i.test(m.description) || /\bdisc/i.test(m.description)) continue;
    const w = words(m.description.replace(/^\(ons\)/i, "").replace(/\(\d+\s*m\)/gi, ""));
    for (let n = 1; n <= 3; n++) for (let i = 0; i + n <= w.length; i++) {
      const run = w.slice(i, i + n);
      const key = squeeze(run.join(""));
      if (key.length >= 4 && !out.has(key)) out.set(key, run.join(" "));
    }
  }
  return out;
}

function menusIn(sentence: string, till: string, menus: VhpMenu[]): string[] {
  const known = phrases(menus, till);
  const w = words(sentence).map((x) => SAME[x.toLowerCase()] ?? x);
  const used = new Array<boolean>(w.length).fill(false);
  const hits: { at: number; keyword: string }[] = [];
  for (let n = 3; n >= 1; n--) for (let i = 0; i + n <= w.length; i++) {
    if (used.slice(i, i + n).some(Boolean)) continue;
    const run = w.slice(i, i + n);
    // A run made only of general words, or starting/ending on one, says nothing about a menu.
    if (run.every((x) => STOP.has(x.toLowerCase()) || /^\d+$/.test(x))) continue;
    if (n === 1 && (run[0].length < 4 || STOP.has(run[0].toLowerCase()))) continue;
    const keyword = known.get(squeeze(run.join("")));
    if (!keyword) continue;
    used.fill(true, i, i + n);
    hits.push({ at: i, keyword });
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.keyword);
}

/** Memecah takarir multi-slide Instagram (dipisahkan baris tagar) agar periode tiap slide tetap akurat. */
function splitCaptionBlocks(caption: string): string[] {
  const trimmed = caption.trim();
  if (!trimmed) return [];
  const lines = trimmed.split(/\r?\n/);
  const blocks: string[] = [];
  let buf: string[] = [];
  let sawHashtagLine = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const isHashtagLine = /^#\S+(?:\s+#\S+)*$/.test(line);
    if (sawHashtagLine && line && !isHashtagLine) {
      const text = buf.join("\n").trim();
      if (text) blocks.push(text);
      buf = [rawLine];
      sawHashtagLine = false;
      continue;
    }
    buf.push(rawLine);
    if (isHashtagLine) sawHashtagLine = true;
  }
  const tail = buf.join("\n").trim();
  if (tail) blocks.push(tail);
  return blocks;
}

/** The offer in a post, or null when the post makes none. `items` is empty when no till menu is named. */
export function detectPromo(post: PromoPost, menus: VhpMenu[]): DetectedPromo | null {
  const caption = post.caption ?? "";
  const imageExtra = [post.alt_text, post.image_text]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join("\n");
  const wholeText = [caption, imageExtra].filter(Boolean).join("\n");
  if (!wholeText.trim()) return null;

  const postDate = wibDate(post.timestamp);
  const imageSpan = imageExtra ? parsePromoDateRange(imageExtra, postDate) : null;
  const blocks = splitCaptionBlocks(caption);
  if (imageExtra) blocks.push(imageExtra);

  const items: PromoItem[] = [];
  const push = (outlet: string, keyword: string, title: string, promoStart: string | null, promoEnd: string | null) => {
    const existing = items.find((i) => i.outlet === outlet && i.keyword.toLowerCase() === keyword.toLowerCase());
    if (existing) {
      if (!existing.promoEnd && promoEnd) {
        existing.promoStart = promoStart;
        existing.promoEnd = promoEnd;
      }
      return;
    }
    items.push({ outlet, keyword, title, promoStart, promoEnd });
  };

  let offerSentenceCount = 0;
  const wholeOutlets = OUTLETS.filter((o) => o.said.test(wholeText));
  const accountOutlets = OUTLETS.filter((o) =>
    squeeze(post.outlet_username).includes(squeeze(o.name.split(" ")[0] === "Dragon" ? "dragonbeach" : o.name)),
  );

  for (const block of blocks) {
    const clean = block.replace(/#\w+/g, " ");
    // A sentence ends at . ! ? or a line break; "30%." and "PT.JMP" style dots are harmless here.
    const offers = clean.split(/[.!?]+(?=\s|$)|\n+/).map((s) => s.trim()).filter((s) => OFFER.test(s));
    if (offers.length === 0) continue;
    offerSentenceCount += offers.length;
    const blockSpan = parsePromoDateRange(block, postDate) ?? imageSpan;
    const blockOutlets = OUTLETS.filter((o) => o.said.test(block));
    for (const sentence of offers) {
      const own = OUTLETS.filter((o) => o.said.test(sentence));
      const outlets = own.length ? own : blockOutlets.length ? blockOutlets : wholeOutlets.length ? wholeOutlets : accountOutlets;
      const promoted = sentence.replace(GIVEAWAY, " ").replace(/sunset\s?grill(\s?seafood)?|dragon\s?beach\s?club|sanghyang indah spa resort/gi, " ");
      const title = sentence.replace(/\s+/g, " ").slice(0, 140);
      for (const o of outlets) {
        if (o.name === "d'Spa" && /\ball\s+treatments?\b|semua\s+treatment/i.test(sentence)) {
          push(o.name, "*", title, blockSpan?.from ?? null, blockSpan?.to ?? null);
        } else {
          for (const keyword of menusIn(promoted, o.till, menus)) {
            push(o.name, keyword, title, blockSpan?.from ?? null, blockSpan?.to ?? null);
          }
        }
      }
    }
  }

  if (offerSentenceCount === 0) return null;

  const postSpan = parsePromoDateRange(caption, postDate) ?? imageSpan;
  const itemWithEnd = items.find((i) => Boolean(i.promoEnd));
  const promoEnd = items.reduce<string | null>((max, i) => (i.promoEnd && (!max || i.promoEnd > max) ? i.promoEnd : max), null) ?? postSpan?.to ?? null;
  const promoStart = itemWithEnd?.promoStart ?? postSpan?.from ?? null;

  return { date: postDate, permalink: post.permalink, promoStart, promoEnd, items };
}

export type PromoEventKey = { source_post_id?: string | null; post_date: string; outlet_name: string; menu_keyword: string };
export type NewPromoEvent = PromoEventKey & {
  source_post_id: string;
  platform: "instagram";
  promo_title: string;
  post_url: string;
  notes?: string | null;
};

/**
 * Events to add after a pull: one per promoted menu of a post, skipping what is already there (also the
 * ignored ones, so "Abaikan" stays). `unknown` = offers whose menu the till does not know.
 */
export function newPromoEvents(
  posts: PromoPost[],
  menus: VhpMenu[],
  have: PromoEventKey[],
  since: string,
): { events: NewPromoEvent[]; existing: number; unknown: DetectedPromo[]; promos: number; periodNotes: Map<string, string> } {
  const key = (e: PromoEventKey) => `${e.post_date}|${e.outlet_name}|${e.menu_keyword.toLowerCase()}`;
  const seen = new Set(have.map(key));
  const events: NewPromoEvent[] = [];
  const unknown: DetectedPromo[] = [];
  const periodNotes = new Map<string, string>();
  let existing = 0;
  let promos = 0;
  for (const post of posts) {
    const promo = detectPromo(post, menus);
    if (!promo || promo.date < since) continue;
    promos++;
    if (promo.items.length === 0) unknown.push(promo);
    for (const item of promo.items) {
      const notes = item.promoEnd ? formatPromoPeriodNote(item.promoStart ?? promo.date, item.promoEnd) : null;
      const e: NewPromoEvent = {
        source_post_id: post.id,
        platform: "instagram",
        post_date: promo.date,
        outlet_name: item.outlet,
        menu_keyword: item.keyword,
        promo_title: item.title,
        post_url: post.permalink,
        ...(notes ? { notes } : {}),
      };
      const k = key(e);
      if (notes) periodNotes.set(k, notes);
      if (seen.has(k)) {
        existing++;
        continue;
      }
      seen.add(k);
      events.push(e);
    }
  }
  return { events, existing, unknown, promos, periodNotes };
}

/** The till's outlet name behind an outlet of the audit. */
export const tillOutlet = (name: string): string => OUTLETS.find((o) => o.name === name)?.till ?? name;

/** Marketing outlet tabs of an audit outlet name or a till name; [] when the till does not know it (Kamar & Resort). */
export function promoOutletKeys(name: string): OutletKey[] {
  const n = name.trim().toLowerCase();
  const hit = OUTLETS.find((o) => o.name.toLowerCase() === n || o.till.toLowerCase() === n);
  return hit ? [...hit.keys] : [];
}

/** Outlet tabs that can have a promo audit: their menus are sold in a till. */
export const PROMO_AUDIT_OUTLETS: readonly OutletKey[] = [...new Set(OUTLETS.flatMap((o) => o.keys))];
