/**
 * Gemini membaca halaman promo/penawaran di situs resmi hotel pesaing dan menyimpannya sebagai promo atau event
 * terstruktur. Validasi sama dengan promo Instagram (parseExtraction), dan isi paket hanya diterima bila tertulis di
 * halaman. Penawaran yang sudah tersimpan (judul sama menurut sameOffer) diperbarui dari bacaan terbaru, bukan dilewati,
 * supaya kartu mengikuti isi situs saat tombol "Perbarui Semua Data" atau jadwal malam berjalan.
 */
import { stripLoneSurrogates } from "../text/safe-truncate";
import { OUR_VERSION_MARKER, parseExtraction, PROMO_ANALYST, PROMO_FIELD_RULES, PROMO_JSON_SHAPE, promoDayRange, type ExtractedPromo } from "./promo-extractor";
import { sameOffer } from "./promo-radar";

export const WEBSITE_SOURCE = "Situs resmi (dibaca Gemini)";
const OFFER_LINK = /promo|offer|penawaran|special|package|paket|deal/i;
const MAX_OFFER_PAGES = 2;
/**
 * Halaman penawaran hotel memuat banyak paket berurutan (Novus Jiva: 12.653 huruf). Batas lama 2.000 huruf memotong
 * isi paket kedua dan seterusnya, sehingga ringkasan AI mengisi sendiri yang tidak terbaca.
 */
const MAX_TEXT = 40_000;

/** Situs yang bisa dibaca; Instagram, linktree, dan Google Maps bukan situs resmi. */
export const isOfficialSite = (url: string | null) => Boolean(url) && !/instagram\.com|linktr\.ee|google\.com|sanghyang\.com/i.test(url!);

export function buildWebsitePrompt(competitor: string, pageText: string, today: Date): string {
  return `${PROMO_ANALYST}
Baca halaman situs resmi kompetitor berikut. Halaman bisa berisi BEBERAPA promo atau event; masing-masing punya bagian sendiri (judul, lalu isinya sampai judul berikutnya). Isi "details", "terms", tanggal, dan harga setiap butir HANYA dari bagiannya sendiri; jangan mencampur isi penawaran lain.
Daftar harga kamar biasa (tipe kamar + harga tanpa penawaran khusus) BUKAN promo. Promo jaringan global yang tidak khusus untuk hotel ini (mis. diskon seluruh dunia, promo kartu kredit lintas negara) BUKAN promo.

Kompetitor: ${competitor}
Tanggal baca: ${today.toISOString().slice(0, 10)}
Isi halaman:
${stripLoneSurrogates(pageText).slice(0, MAX_TEXT)}

Jawab HANYA JSON {"promos": [ ... ]}, setiap objek berbentuk:
${PROMO_JSON_SHAPE}
${PROMO_FIELD_RULES}
Masukkan hanya yang isPromo true. Tidak ada promo maupun event = {"promos": []}.`;
}

/** Pencocokan judul penawaran dipakai bersama radar promo; definisinya di promo-radar.ts. */
export { sameOffer };

/**
 * Setiap promo divalidasi sama ketatnya dengan promo Instagram; yang tidak lolos dibuang. `pageText` adalah teks halaman
 * yang dibaca AI, dipakai untuk menerima hanya isi paket yang benar-benar tertulis.
 */
export function parseWebsitePromos(raw: string, today: Date, pageText = ""): ExtractedPromo[] {
  let j: unknown;
  try {
    j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return [];
  }
  const list = Array.isArray(j) ? j : (j as { promos?: unknown })?.promos;
  if (!Array.isArray(list)) return [];
  return list.map((p) => parseExtraction(JSON.stringify({ isPromo: true, ...p }), today, pageText)).filter((p): p is ExtractedPromo => Boolean(p?.isPromo));
}

export type CompetitorWebsiteTarget = {
  id: string;
  name: string;
  websiteUrl: string | null;
  active?: boolean;
  parentId?: string | null;
};

export function filterActiveWebsiteTargets(competitors: CompetitorWebsiteTarget[]): CompetitorWebsiteTarget[] {
  const ordered = [...competitors].sort((a, b) => Number(Boolean(a.parentId)) - Number(Boolean(b.parentId)));
  const activeOnly = ordered.filter(
    (c) => (c.active !== undefined ? Boolean(c.active) : true) && isOfficialSite(c.websiteUrl)
  );
  const host = (url: string) => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url;
    }
  };
  return activeOnly.filter(
    (c, i) => activeOnly.findIndex((x) => host(x.websiteUrl!) === host(c.websiteUrl!)) === i
  );
}

export type CompetitorWebsiteDbClient = {
  competitor: {
    findMany(args: {
      where?: { active?: boolean; websiteUrl?: { not: null } };
      select?: { id?: boolean; name?: boolean; websiteUrl?: boolean; active?: boolean; parentId?: boolean };
      orderBy?: { createdAt?: "asc" | "desc" };
    }): Promise<CompetitorWebsiteTarget[]>;
  };
};

export async function getActiveCompetitorWebsites(
  client?: CompetitorWebsiteDbClient
): Promise<CompetitorWebsiteTarget[]> {
  const dbClient = client ?? (await import("../db")).db;
  const raw = await dbClient.competitor.findMany({
    where: { active: true, websiteUrl: { not: null } },
    select: { id: true, name: true, websiteUrl: true, active: true, parentId: true },
    orderBy: { createdAt: "asc" },
  });
  return filterActiveWebsiteTargets(raw);
}

export interface WebsitePromosResult {
  sites: number;
  saved: number;
  updated: number;
  failures: string[];
  /** Alasan blokir permanen/kuota layanan AI bila aktif sebelum mulai atau terjadi saat ekstraksi. */
  aiBlockedReason?: string | null;
  /** Jumlah kegagalan situs akibat galat non-AI (robots.txt, jaringan, browser, atau DB/OCC). */
  nonAiFailures?: number;
}

type WebsitePromosPage = {
  setUserAgent(ua: string): Promise<void>;
  close(): Promise<void>;
};

type WebsitePromosBrowser = {
  newPage(): Promise<WebsitePromosPage>;
  close(): Promise<void>;
};

type WebsitePromosDbClient = {
  competitorPromotion: {
    findMany(args: Record<string, unknown>): Promise<
      Array<{
        id: string;
        title: string;
        version: number;
        status: string;
        details: string[];
        terms: string[];
        startsAt: Date;
        endsAt: Date | null;
        price: unknown;
      }>
    >;
    create(args: Record<string, unknown>): Promise<{
      id: string;
      title: string;
      version: number;
      status: string;
      details: string[];
      terms: string[];
      startsAt: Date;
      endsAt: Date | null;
      price: unknown;
    }>;
    updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
};

export interface ScrapeWebsitePromosDeps {
  getSites?: () => Promise<CompetitorWebsiteTarget[]>;
  getCircuitBreakerReason?: () => string | null;
  launchBrowser?: () => Promise<WebsitePromosBrowser>;
  isCrawlAllowed?: (url: string) => Promise<boolean>;
  readOfficialPage?: (
    page: WebsitePromosPage,
    url: string,
    options: { maxChars: number; keepLines: boolean },
  ) => Promise<{ url: string; text: string; links: Array<{ href: string; text: string }> }>;
  generate?: (params: { contents: string; config: { responseMimeType: string } }) => Promise<{ text?: string }>;
  dbClient?: WebsitePromosDbClient;
}

export async function scrapeWebsitePromos(deps: ScrapeWebsitePromosDeps = {}): Promise<WebsitePromosResult> {
  const { AiServiceUnavailableError, generateWithRetry, getAiCircuitBreakerReason, toPermanentAiError } = await import("../gemini");
  const dbClient = deps.dbClient ?? ((await import("../db")).db as unknown as WebsitePromosDbClient);
  const sites = deps.getSites ? await deps.getSites() : await getActiveCompetitorWebsites();
  const result: WebsitePromosResult = {
    sites: sites.length,
    saved: 0,
    updated: 0,
    failures: [],
    aiBlockedReason: null,
    nonAiFailures: 0,
  };
  if (sites.length === 0) return result;
  const blockedBeforeStart = deps.getCircuitBreakerReason
    ? deps.getCircuitBreakerReason()
    : !deps.generate
      ? getAiCircuitBreakerReason()
      : null;
  if (blockedBeforeStart) {
    result.aiBlockedReason = blockedBeforeStart;
    for (const c of sites) result.failures.push(`${c.name}: ${blockedBeforeStart}`);
    return result;
  }
  const { Prisma, PromotionStatus } = await import("@prisma/client");
  const officialPages = deps.isCrawlAllowed && deps.readOfficialPage ? null : await import("./official-pages");
  const checkCrawl = deps.isCrawlAllowed ?? officialPages!.isCrawlAllowed;
  const readPage =
    deps.readOfficialPage ??
    ((page, url, opts) =>
      officialPages!.readOfficialPage(
        page as Parameters<NonNullable<typeof officialPages>["readOfficialPage"]>[0],
        url,
        opts,
      ));
  const crawlerUa = officialPages?.PROFILE_CRAWLER_UA ?? "SanghyangAnalyticsBot/1.0";
  const askModel = deps.generate ?? generateWithRetry;
  const browser = deps.launchBrowser
    ? await deps.launchBrowser()
    : (((await import("puppeteer")).default.launch({
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--lang=id-ID"],
      })) as unknown as Promise<WebsitePromosBrowser>);
  const resolvedBrowser = await browser;
  try {
    let aiBlockedReason: string | null = null;
    for (const c of sites) {
      if (aiBlockedReason) {
        result.failures.push(`${c.name}: ${aiBlockedReason}`);
        continue;
      }
      // Satu tab per situs: renderer yang mati di satu situs berat tidak ikut menggagalkan situs berikutnya.
      const page = await resolvedBrowser.newPage();
      // Identitas perayap jujur dan robots.txt dipatuhi, sama dengan pengumpul profil (official-pages.ts).
      await page.setUserAgent(crawlerUa);
      try {
        if (!(await checkCrawl(c.websiteUrl!))) {
          result.failures.push(`${c.name}: situs melarang perayap di robots.txt`);
          result.nonAiFailures = (result.nonAiFailures ?? 0) + 1;
          continue;
        }
        // Halaman dianggap siap saat teksnya tampil; "networkidle2" di situs hotel berat sering tidak pernah selesai.
        const pageOptions = { maxChars: MAX_TEXT, keepLines: true };
        const home = await readPage(page, c.websiteUrl!, pageOptions);
        const offerPages = [...new Set(home.links.filter((l) => OFFER_LINK.test(`${l.href} ${l.text}`)).map((l) => l.href))].slice(0, MAX_OFFER_PAGES);
        const today = new Date();
        const pagesToRead = offerPages.length ? offerPages : [home.url];
        // Muat daftar penawaran situs tersimpan sekali per kompetitor (menghindari N+1 findMany per promo).
        const known = await dbClient.competitorPromotion.findMany({
          where: { competitorId: c.id, source: WEBSITE_SOURCE },
          select: { id: true, title: true, version: true, status: true, details: true, terms: true, startsAt: true, endsAt: true, price: true },
          orderBy: { capturedAt: "desc" },
        });
        for (const url of pagesToRead) {
          if (!(await checkCrawl(url))) continue;
          const text = url === home.url ? home.text : (await readPage(page, url, pageOptions)).text;
          // Suhu 0: jenis promo/event dan isi paket harus sama pada setiap penyegaran, bukan berganti antar bacaan.
          let res: { text?: string };
          try {
            res = await askModel({ contents: buildWebsitePrompt(c.name, text, today), config: { responseMimeType: "application/json" } });
          } catch (aiErr) {
            const perm = toPermanentAiError(aiErr);
            if (perm) throw perm;
            throw aiErr;
          }
          for (const p of parseWebsitePromos(res.text ?? "", today, text)) {
            const days = promoDayRange(p.startsAt, p.endsAt);
            const data = {
              category: p.category,
              kind: p.kind,
              details: p.details,
              terms: p.terms,
              description: `${p.summary}${p.ourVersion ? `${OUR_VERSION_MARKER}${p.ourVersion}` : ""}`,
              startsAt: days.startsAt ?? today,
              endsAt: days.endsAt,
              price: p.price === null ? null : new Prisma.Decimal(p.price),
              discount: p.discountPercent === null ? null : new Prisma.Decimal(p.discountPercent),
              sourceUrl: url,
              capturedAt: today,
            };
            const same = known.find((k) => sameOffer(k.title, p.title));
            if (!same) {
              const created = await dbClient.competitorPromotion.create({
                data: { ...data, competitorId: c.id, title: p.title, source: WEBSITE_SOURCE, status: PromotionStatus.new },
                select: { id: true, title: true, version: true, status: true, details: true, terms: true, startsAt: true, endsAt: true, price: true },
              });
              known.unshift(created);
              result.saved++;
              continue;
            }
            // Judul lama dipertahankan supaya kartu tidak berganti nama; isi, tanggal, dan harga mengikuti bacaan terbaru.
            // Tanpa tanggal mulai tertulis, tanggal mulai sama dengan tanggal baca (konvensi startDateWritten di
            // promo-radar.ts), jadi pergeserannya bukan perubahan isi.
            const changed =
              same.details.join("\n") !== p.details.join("\n") ||
              same.terms.join("\n") !== p.terms.join("\n") ||
              (days.startsAt !== null && same.startsAt.getTime() !== days.startsAt.getTime()) ||
              (same.endsAt?.getTime() ?? null) !== (data.endsAt?.getTime() ?? null) ||
              (same.price === null ? null : Number(same.price)) !== p.price;
            const nextStatus = changed ? PromotionStatus.changed : same.status;
            const moved = await dbClient.competitorPromotion.updateMany({
              where: { id: same.id, version: same.version },
              data: { ...data, status: nextStatus, version: { increment: 1 } },
            });
            if (moved.count !== 1) throw new Error(`konflik versi saat memperbarui promo "${same.title}"`);
            same.version += 1;
            same.status = nextStatus;
            same.details = data.details;
            same.terms = data.terms;
            same.startsAt = data.startsAt;
            same.endsAt = data.endsAt;
            same.price = data.price;
            result.updated++;
          }
        }
      } catch (error) {
        const rawMsg = (error as Error).message;
        const permanent = error instanceof AiServiceUnavailableError;
        const displayMsg = permanent ? error.message : rawMsg;
        result.failures.push(`${c.name}: ${displayMsg.slice(0, 140)}`);
        if (permanent) {
          aiBlockedReason = displayMsg.slice(0, 140);
          result.aiBlockedReason = aiBlockedReason;
        } else {
          result.nonAiFailures = (result.nonAiFailures ?? 0) + 1;
        }
      } finally {
        // ZERO-FALLBACK: tab yang renderernya sudah mati tidak bisa ditutup lagi; galat situsnya sudah tercatat di atas.
        await page.close().catch(() => undefined);
      }
    }
  } finally {
    await resolvedBrowser.close();
  }
  return result;
}
