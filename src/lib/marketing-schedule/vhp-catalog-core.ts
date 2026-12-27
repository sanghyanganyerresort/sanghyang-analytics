/**
 * Logika murni (tanpa DOM/DB) katalog Menu POS, Jenis Kamar, Paket Kamar, Rate Code,
 * dan Layanan Tambahan dari VHP Cloud (100% baca-saja) untuk /jadwal-marketing.
 *
 * Prinsip:
 * - Zero Mock Data: hanya menyusun data yang benar-benar berasal dari VHP Cloud tersinkron.
 * - Menyaring artikel akuntansi/internal kasir (pembayaran, diskon, compliment, officer check,
 *   anak paket Rp 0 `PKG`/`MC`/`FREE`) agar pilihan kampanye tetap bersih dan relevan untuk tim.
 */
import {
  SCHEDULE_OUTLET_KEYS,
  scheduleVhpTargetSchema,
  type MarketingScheduleItem,
  type ScheduleOutletKey,
  type ScheduleVhpTarget,
  type VhpCampaignCatalog,
  type VhpCatalogItem,
  type VhpTargetKind,
} from "./types";

const ALLOWED_POS_DEPTS = new Set([1, 2, 3, 4, 5, 11, 14, 20]);
const DBC_SUBGROUP_SET = new Set([41, 42, 43, 44, 45, 46, 47, 48, 49]);
const INTERNAL_ZERO_PRICE_NAME_RE =
  /^(?:PKG\b|MC\b|MAJ\b|SP-|FREE\b|PG\s+FREE\b|FF\s+|BF\s+|Unrealized\s+Voucher|Misc\b|Officer\s+Check|Corkage\b)/i;
const EXCLUDED_SUBGROUP_NAME_RE =
  /^(?:discount|compliment|credit\s*card|city\s*le[dn]ger|cash|voucher|officer\s*check|miscellaneous|tips)$/i;
const EXCLUDED_FO_BILLING_RE =
  /^(?:room\s*charge|lodging|cancellation\s*fee|no\s*show\s*fee|local\s*call|sljj|idd|faximile|printing|power\s*charge|guest\s*parking|kitchen\s*utensil)/i;
const WATERSPORT_ARRANGEMENT_RE = /\b(banana\s*boat|boat\s*rental|watersport|jet\s*ski|snorkel|kayak|atv)\b/i;

const ROOM_CODE_TO_LIVE_BUCKET: Readonly<
  Record<string, "baduy_condo" | "baduy_suite" | "krakatau_suite" | "sanghyang_deluxe" | "sanghyang_suite">
> = {
  BC: "baduy_condo",
  BS: "baduy_suite",
  KS: "krakatau_suite",
  SRD: "sanghyang_deluxe",
  SS: "sanghyang_suite",
};

const PRIORITY_SUBGROUP_RE = /\b(menu\s*promo|f&b\s*promo|paket|package|treatment|signature|seafood|cocktail)\b/i;

export interface RawVhpPosArticleRow {
  deptNo: number;
  deptName: string | null;
  artNo: number;
  itemName: string;
  subgroupNo: number;
  subgroupName: string | null;
  unitPrice: number;
  artType: number;
  recipeNo: number;
  isOpenItem: boolean;
  isActive: boolean;
}

export interface RawVhpRoomCategoryRow {
  zikatnr: number;
  code: string;
  description: string;
  maxRooms: number;
}

export interface RawVhpLiveRoomCounts {
  availableByType?: Partial<Record<string, number>> | null;
  saleableByType?: Partial<Record<string, number>> | null;
  oooByType?: Partial<Record<string, number>> | null;
}

export interface RawVhpArrangementRow {
  code: string;
  description: string;
  category: string;
}

export interface RawVhpRateCodeRow {
  code: string;
  description: string;
  segmentHint?: string | null;
}

export interface RawVhpFoBillingArticleRow {
  artNo: number;
  name: string;
  artType: number;
}

export interface BuildVhpCampaignCatalogInput {
  syncedAt: string | null;
  businessDate: string | null;
  posArticles: readonly RawVhpPosArticleRow[];
  roomCategories: readonly RawVhpRoomCategoryRow[];
  liveRoomCounts?: RawVhpLiveRoomCounts | null;
  arrangements?: readonly RawVhpArrangementRow[];
  rateCodes?: readonly RawVhpRateCodeRow[];
  foBillingArticles?: readonly RawVhpFoBillingArticleRow[];
  /** Peta `"${deptNo}:${artNo}"` -> total qty terjual 30 hari terakhir (non-rupiah). */
  recentSoldQtyByKey?: ReadonlyMap<string, number>;
}

/** Menormalkan nama/teks bebas spasi ganda dari VHP. */
function cleanLabel(raw: string | null | undefined, maxLen: number): string {
  if (!raw) return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, maxLen).trim();
}

/** Mengurai kolom JSONB `vhp_targets` per elemen secara aman (1 elemen cacat tidak menggugurkan elemen valid lain). */
export function parseStoredVhpTargets(raw: unknown): ScheduleVhpTarget[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const seen = new Set<string>();
  const out: ScheduleVhpTarget[] = [];
  for (const entry of raw) {
    if (out.length >= 30) break;
    const parsed = scheduleVhpTargetSchema.safeParse(entry);
    if (!parsed.success) continue;
    if (seen.has(parsed.data.refKey)) continue;
    seen.add(parsed.data.refKey);
    out.push(parsed.data);
  }
  return out;
}

/** Menentukan apakah artikel POS VHP layak masuk daftar target menu/layanan kampanye marketing. */
export function isCampaignableVhpPosArticle(row: RawVhpPosArticleRow): boolean {
  if (!row.isActive) return false;
  if (row.artType !== 0) return false;
  if (!ALLOWED_POS_DEPTS.has(row.deptNo)) return false;
  if (row.subgroupNo >= 700 || row.artNo >= 9800) return false;
  const name = cleanLabel(row.itemName, 160);
  if (!name) return false;
  const subName = cleanLabel(row.subgroupName, 80);
  if (subName && EXCLUDED_SUBGROUP_NAME_RE.test(subName)) return false;
  if (row.deptNo === 1 && row.subgroupNo === 45) return false; // Officer Check d'Bistro
  if (row.subgroupNo === 99) return false; // Miscellaneous
  if (row.deptNo === 20 && row.subgroupNo === 100) return false; // Laundry Tips
  if (row.unitPrice <= 0) {
    if (INTERNAL_ZERO_PRICE_NAME_RE.test(name)) return false;
    // Untuk outlet F&B reguler (Dept 1-4), artikel Rp 0 non-open biasanya item komplementer/anak paket internal.
    // Kecualikan kecuali Dept 11 (Banquet Paket/Entertainer) atau artikel paket eksplisit berlabel PAKET/PACKAGE.
    if (row.deptNo !== 11 && !/\b(paket|package|buffet)\b/i.test(name)) return false;
  }
  return true;
}

/** Memetakan satu baris artikel POS VHP ke `ScheduleOutletKey` kanonis `/jadwal-marketing`. */
export function mapVhpPosArticleToOutlet(row: {
  deptNo: number;
  subgroupNo: number;
  subgroupName?: string | null;
  itemName: string;
}): ScheduleOutletKey {
  switch (row.deptNo) {
    case 1:
      return "dbistro";
    case 2:
      return "dbistro"; // Room Service dikelola dapur/bistro, juga dapat dicari dari Kamar & Resort
    case 3: {
      const subLower = (row.subgroupName ?? "").toLowerCase();
      if (
        DBC_SUBGROUP_SET.has(row.subgroupNo) ||
        subLower.includes("dbc") ||
        /\bdbc\b|dragon\s*beach/i.test(row.itemName)
      ) {
        return "dragon-beach-club";
      }
      return "dbar";
    }
    case 4:
      return "sunset-grill";
    case 5:
      return "sport-recreation";
    case 11:
      return "banquet";
    case 14:
      return "dspa";
    case 20:
      return "resort";
    default:
      return "all-outlets";
  }
}

function defaultDeptName(deptNo: number): string {
  switch (deptNo) {
    case 0:
      return "Front Office";
    case 1:
      return "d'Bistro";
    case 2:
      return "Room Service";
    case 3:
      return "d'Bar Karaoke & DBC";
    case 4:
      return "Sunset Grill";
    case 5:
      return "Souvenir Shop & SR";
    case 11:
      return "Banquet";
    case 14:
      return "d'Spa";
    case 20:
      return "Laundry";
    default:
      return `Dept ${deptNo}`;
  }
}

/**
 * Membangun katalog kampanye VHP Cloud (baca-saja) yang terurut deterministik lintas seluruh outlet:
 * jenis kamar (`zimkateg`), paket kamar (`arrangement`), rate code, layanan tambahan FO, dan menu POS aktif.
 */
export function buildVhpCampaignCatalog(input: BuildVhpCampaignCatalogInput): VhpCampaignCatalog {
  const items: VhpCatalogItem[] = [];
  const seenKeys = new Set<string>();
  const recentQty = input.recentSoldQtyByKey ?? new Map<string, number>();

  const pushItem = (item: VhpCatalogItem) => {
    if (seenKeys.has(item.refKey)) return;
    seenKeys.add(item.refKey);
    items.push(item);
  };

  // 1. Jenis Kamar VHP (occupancy.categories + kapasitas non-OOO dari live_room_day)
  const sortedRoomCats = [...input.roomCategories].sort(
    (a, b) => a.zikatnr - b.zikatnr || a.code.localeCompare(b.code, "id"),
  );
  let roomCategoryCount = 0;
  for (const rc of sortedRoomCats) {
    const code = cleanLabel(rc.code, 40).toUpperCase();
    const desc = cleanLabel(rc.description, 160);
    if (!code || !desc) continue;
    const liveBucket = ROOM_CODE_TO_LIVE_BUCKET[code];
    const availableRaw = liveBucket ? input.liveRoomCounts?.availableByType?.[liveBucket] : undefined;
    const saleableRaw = liveBucket ? input.liveRoomCounts?.saleableByType?.[liveBucket] : undefined;
    const oooRaw = liveBucket ? input.liveRoomCounts?.oooByType?.[liveBucket] : undefined;
    const ooo = typeof oooRaw === "number" && Number.isFinite(oooRaw) ? Math.max(0, Math.trunc(oooRaw)) : null;
    // Utamakan `available_by_type` (kamar tidur aktif non-OOO dari VHP); bila hanya `saleable_by_type` tersedia, kurangi OOO.
    const saleable =
      typeof availableRaw === "number" && Number.isFinite(availableRaw)
        ? Math.max(0, Math.trunc(availableRaw))
        : typeof saleableRaw === "number" && Number.isFinite(saleableRaw)
          ? Math.max(0, Math.trunc(saleableRaw) - (ooo ?? 0))
          : null;
    const maxRooms = Number.isFinite(rc.maxRooms) && rc.maxRooms >= 0 ? Math.trunc(rc.maxRooms) : 0;

    pushItem({
      refKey: `room_cat:${rc.zikatnr}:${code}`,
      targetKind: "room_category",
      outletKey: "resort",
      code,
      name: desc,
      deptNo: 0,
      deptName: "Front Office",
      subgroupName: "Jenis Kamar VHP",
      unitPrice: null,
      roomCapacity: { saleable, maxRooms, ooo },
      hasRecipe: false,
      recentSoldQty: 0,
    });
    roomCategoryCount += 1;
  }

  // 2. Paket Kamar / Arrangement VHP (`finance.domain_catalog.arrangements_samples`)
  let packageAndRateCount = 0;
  const sortedArrangements = [...(input.arrangements ?? [])].sort(
    (a, b) => a.code.localeCompare(b.code, "id") || a.description.localeCompare(b.description, "id"),
  );
  for (const arr of sortedArrangements) {
    const code = cleanLabel(arr.code, 40);
    const desc = cleanLabel(arr.description, 160);
    if (!code || !desc) continue;
    const isWatersport = WATERSPORT_ARRANGEMENT_RE.test(desc);
    const catLabel = cleanLabel(arr.category, 80) || "Paket Kamar VHP";
    pushItem({
      refKey: `room_pkg:${code}`,
      targetKind: "room_package",
      outletKey: isWatersport ? "sport-recreation" : "resort",
      code,
      name: desc,
      deptNo: 0,
      deptName: isWatersport ? "Souvenir Shop & SR" : "Front Office",
      subgroupName: catLabel,
      unitPrice: null,
      roomCapacity: null,
      hasRecipe: false,
      recentSoldQty: 0,
    });
    packageAndRateCount += 1;
  }

  // 3. Rate Code Kamar VHP (`finance.domain_catalog.rate_codes`)
  const sortedRates = [...(input.rateCodes ?? [])].sort((a, b) => a.code.localeCompare(b.code, "id"));
  for (const rc of sortedRates) {
    const code = cleanLabel(rc.code, 40);
    const desc = cleanLabel(rc.description, 160);
    if (!code || !desc) continue;
    const seg = cleanLabel(rc.segmentHint, 40);
    pushItem({
      refKey: `rate_code:${code}`,
      targetKind: "rate_code",
      outletKey: "resort",
      code,
      name: desc,
      deptNo: 0,
      deptName: "Front Office",
      subgroupName: seg ? `Rate Code · ${seg}` : "Rate Code VHP",
      unitPrice: null,
      roomCapacity: null,
      hasRecipe: false,
      recentSoldQty: 0,
    });
    packageAndRateCount += 1;
  }

  // 4. Artikel Menu & Layanan POS VHP (`vhp_pos_articles`)
  let posMenuCount = 0;
  const eligiblePos = input.posArticles.filter(isCampaignableVhpPosArticle);
  eligiblePos.sort((a, b) => {
    const qa = recentQty.get(`${a.deptNo}:${a.artNo}`) ?? 0;
    const qb = recentQty.get(`${b.deptNo}:${b.artNo}`) ?? 0;
    if (qa !== qb) return qb - qa;
    const aPromo = PRIORITY_SUBGROUP_RE.test(a.subgroupName ?? "") ? 0 : 1;
    const bPromo = PRIORITY_SUBGROUP_RE.test(b.subgroupName ?? "") ? 0 : 1;
    if (aPromo !== bPromo) return aPromo - bPromo;
    const subCmp = (a.subgroupName ?? "").localeCompare(b.subgroupName ?? "", "id");
    if (subCmp !== 0) return subCmp;
    const nameCmp = a.itemName.localeCompare(b.itemName, "id");
    if (nameCmp !== 0) return nameCmp;
    return a.deptNo - b.deptNo || a.artNo - b.artNo;
  });

  for (const row of eligiblePos) {
    const name = cleanLabel(row.itemName, 160);
    if (!name) continue;
    const outletKey = mapVhpPosArticleToOutlet(row);
    const deptName = cleanLabel(row.deptName, 80) || defaultDeptName(row.deptNo);
    const rawSub = cleanLabel(row.subgroupName, 80);
    const subgroupName =
      row.deptNo === 2
        ? rawSub
          ? `Room Service · ${rawSub}`
          : "Room Service"
        : rawSub || deptName;
    const unitPrice =
      Number.isFinite(row.unitPrice) && row.unitPrice > 0 ? Math.round(row.unitPrice) : null;
    const soldQty = Math.max(0, Math.round(recentQty.get(`${row.deptNo}:${row.artNo}`) ?? 0));

    pushItem({
      refKey: `pos:${row.deptNo}:${row.artNo}`,
      targetKind: "pos_menu",
      outletKey,
      code: `#${row.artNo}`,
      name,
      deptNo: row.deptNo,
      deptName,
      subgroupName,
      unitPrice,
      roomCapacity: null,
      hasRecipe: row.recipeNo > 0,
      recentSoldQty: soldQty,
    });
    posMenuCount += 1;
  }

  // 5. Layanan Tambahan Front Office yang relevan untuk promosi tamu (`finance.domain_catalog.fo_billing_articles`)
  const sortedFo = [...(input.foBillingArticles ?? [])].sort(
    (a, b) => a.artNo - b.artNo || a.name.localeCompare(b.name, "id"),
  );
  for (const fo of sortedFo) {
    if (fo.artType !== 0) continue;
    const name = cleanLabel(fo.name, 160);
    if (!name || EXCLUDED_FO_BILLING_RE.test(name)) continue;
    const isSportAddon = /\b(billiard|entrance|sport|swimming|pool)\b/i.test(name);
    const isBanquetAddon = /\b(projector|meeting|sound|stage)\b/i.test(name);
    const outletKey: ScheduleOutletKey = isSportAddon
      ? "sport-recreation"
      : isBanquetAddon
        ? "banquet"
        : "resort";
    pushItem({
      refKey: `fo_art:${fo.artNo}`,
      targetKind: "fo_service",
      outletKey,
      code: `FO-${fo.artNo}`,
      name,
      deptNo: 0,
      deptName: "Front Office",
      subgroupName: "Layanan Tambahan FO",
      unitPrice: null,
      roomCapacity: null,
      hasRecipe: false,
      recentSoldQty: 0,
    });
  }

  const countsByOutlet = Object.fromEntries(
    SCHEDULE_OUTLET_KEYS.map((k) => [k, 0]),
  ) as Record<ScheduleOutletKey, number>;
  for (const item of items) {
    countsByOutlet[item.outletKey] = (countsByOutlet[item.outletKey] ?? 0) + 1;
  }
  countsByOutlet["all-outlets"] = items.length;

  return {
    source: "vhp_cloud_readonly",
    syncedAt: input.syncedAt,
    businessDate: input.businessDate,
    roomCategoryCount,
    posMenuCount,
    packageAndRateCount,
    items,
    countsByOutlet,
  };
}

export interface FilterVhpCatalogOptions {
  outletKey: ScheduleOutletKey;
  includeAllOutlets?: boolean;
  targetKind?: "all" | VhpTargetKind;
  subgroup?: string;
  search?: string;
}

/** Menyaring item katalog VHP berdasarkan outlet modal, jenis target, subgrup, dan kata kunci pencarian. */
export function filterVhpCatalogItems(
  items: readonly VhpCatalogItem[],
  opts: FilterVhpCatalogOptions,
): VhpCatalogItem[] {
  const scopeAll = opts.includeAllOutlets || opts.outletKey === "all-outlets";
  const q = (opts.search ?? "").trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const subFilter = (opts.subgroup ?? "").trim();

  return items.filter((item) => {
    if (!scopeAll) {
      // Pada outlet Kamar & Resort, tampilkan juga Room Service (dept 2) bila user mencari layanan in-room.
      const matchesOutlet =
        item.outletKey === opts.outletKey ||
        (opts.outletKey === "resort" && item.deptNo === 2);
      if (!matchesOutlet) return false;
    }
    if (opts.targetKind && opts.targetKind !== "all" && item.targetKind !== opts.targetKind) {
      return false;
    }
    if (subFilter && subFilter !== "all" && item.subgroupName !== subFilter) {
      return false;
    }
    if (tokens.length > 0) {
      const hay = `${item.code} ${item.name} ${item.subgroupName} ${item.deptName}`.toLowerCase();
      for (const tok of tokens) {
        if (!hay.includes(tok)) return false;
      }
    }
    return true;
  });
}

/** Mengonversi `VhpCatalogItem` menjadi `ScheduleVhpTarget` ringkas untuk disimpan pada baris jadwal. */
export function toScheduleVhpTarget(item: VhpCatalogItem): ScheduleVhpTarget {
  return {
    refKey: item.refKey,
    targetKind: item.targetKind,
    outletKey: item.outletKey,
    code: item.code,
    name: item.name,
    deptNo: item.deptNo,
    deptName: item.deptName,
    subgroupName: item.subgroupName,
    unitPrice: item.unitPrice,
  };
}

const STOP_WORDS = new Set([
  "promo",
  "event",
  "paket",
  "package",
  "special",
  "spesial",
  "diskon",
  "discount",
  "menu",
  "harga",
  "mulai",
  "dari",
  "untuk",
  "yang",
  "dengan",
  "dan",
  "atau",
  "di",
  "ke",
  "the",
  "and",
  "for",
  "with",
  "your",
  "this",
  "sanghyang",
  "resort",
  "indah",
  "hotel",
  "anyer",
  "sunset",
  "grill",
  "bistro",
  "bar",
  "dbc",
  "spa",
]);

function extractMatchTokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

/**
 * Mencocokkan judul & deskripsi promo sosmed/manual terhadap katalog VHP Cloud (baca-saja)
 * untuk menampilkan saran atau deteksi menu/kamar VHP terkait pada dialog detail/tambah.
 */
export function suggestVhpTargetsForScheduleItem(
  item: Pick<MarketingScheduleItem, "outletKey" | "title" | "description">,
  catalog: readonly VhpCatalogItem[],
  maxResults = 5,
): VhpCatalogItem[] {
  const hay = `${item.title} ${item.description}`.toLowerCase();
  if (!hay.trim() || catalog.length === 0) return [];

  const scopePool =
    item.outletKey === "all-outlets"
      ? catalog
      : catalog.filter((c) => c.outletKey === item.outletKey);
  if (scopePool.length === 0) return [];

  const queryTokens = new Set(extractMatchTokens(hay));
  const scored: Array<{ entry: VhpCatalogItem; score: number }> = [];

  for (const entry of scopePool) {
    const cleanName = entry.name.toLowerCase().trim();
    if (cleanName.length < 3) continue;
    let score = 0;

    // Cocok frasa utuh nama kamar/menu VHP (bobot tertinggi).
    if (hay.includes(cleanName)) {
      score += 100 + Math.min(30, cleanName.length);
    } else if (entry.targetKind === "room_category") {
      // Deteksi alias umum jenis kamar di caption sosmed (mis. "krakatau", "baduy condo", "deluxe", "suite").
      const nameWords = extractMatchTokens(cleanName);
      if (nameWords.length > 0 && nameWords.every((w) => queryTokens.has(w))) {
        score += 80;
      } else {
        const hitCount = nameWords.filter((w) => queryTokens.has(w)).length;
        if (hitCount >= 1 && (cleanName.includes("baduy") || cleanName.includes("krakatau") || cleanName.includes("deluxe"))) {
          score += hitCount * 22;
        }
      }
    } else {
      const nameTokens = extractMatchTokens(cleanName);
      if (nameTokens.length >= 2) {
        const hits = nameTokens.filter((t) => queryTokens.has(t)).length;
        if (hits >= 2 && hits / nameTokens.length >= 0.6) {
          score += hits * 25 + Math.min(15, entry.recentSoldQty);
        }
      } else if (nameTokens.length === 1 && nameTokens[0].length >= 5 && queryTokens.has(nameTokens[0])) {
        score += 30 + Math.min(15, entry.recentSoldQty);
      }
    }

    if (score >= 30) {
      scored.push({ entry, score });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.entry.recentSoldQty - a.entry.recentSoldQty ||
      a.entry.name.localeCompare(b.entry.name, "id"),
  );

  return scored.slice(0, maxResults).map((s) => s.entry);
}
