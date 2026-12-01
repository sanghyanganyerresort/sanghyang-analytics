/**
 * Pembaruan tarif booking engine resmi kompetitor untuk tanggal check-in hari biasa dan akhir pekan lapisan OTA
 * (checkInWeekday/checkInWeekend di lib/market/resort-room-rates.data.json), 1 malam, 2 dewasa, lalu tulis
 * lib/market/competitor-official-rates.data.json.
 *
 * Engine resmi yang didukung (seluruhnya patuh robots.txt dengan User-Agent jujur SanghyangNewsCrawler/1.0):
 *  - be.dip.id: Nemuru Grand Anyer Palazo (diturunkan otomatis dari hotel-room-types.data.json)
 *  - jayakarta-booking: Marbella Place Anyer (MPCA) & The Jayakarta Villas Anyer (JYVA)
 *  - clubbali-bookengine: Hawaii Resort Family Suites Anyer (HWA)
 *  - unavailable: My Pisita (hanya WhatsApp), Aston Anyer & Mambruk (robots.txt engine melarang perayap otomatis)
 *
 * Data hari/hotel yang sehat sebelumnya tidak pernah ditimpa saat terjadi galat jaringan sementara; berkas hanya ditulis
 * bila minimal satu engine aktif menghasilkan tarif yang sah.
 */
import dns from "node:dns";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import type { Browser } from "puppeteer";
import { z } from "zod";
import {
  buildCompetitorOfficialRatesFile,
  CLUBBALI_ENGINE_LABEL,
  formatClubBaliDate,
  JAYAKARTA_ENGINE_LABEL,
  mergePreservingHealthyOfficialRates,
  parseClubBaliIndexCards,
  parseClubBaliPackageSummary,
  parseCompetitorOfficialRatesFile,
  parseJayakartaRoomOffers,
  type CompetitorMultiEngineRead,
  type CompetitorOfficialRatesFile,
  type ParsedEngineOffer,
  type ParsedEngineStayResult,
} from "./competitor-official-rates";
import { DIP_SEARCH_URL, dipSearchForm, dipSearchResponseSchema, type DipSearchResponse } from "./dip-booking-engine";
import { isCrawlAllowed, PROFILE_CRAWLER_UA, robotsAllows, robotsRulesForStatus } from "./official-pages";
import { OTA_LAYER_ADULTS, type StayKey } from "./official-room-rates";
import { otaStayDates } from "./official-room-rates-refresh";

const OTA_RATES_PATH = path.resolve(process.cwd(), "src/lib/market/resort-room-rates.data.json");
const ROOM_TYPES_PATH = path.resolve(process.cwd(), "src/lib/market/hotel-room-types.data.json");
const OUT = path.resolve(process.cwd(), "src/lib/market/competitor-official-rates.data.json");
/** Batas satu permintaan sama dengan skrip halaman engine (timeout 90000 di cekroom-withpackage.js). */
const REQUEST_TIMEOUT_MS = 90_000;
const BROWSER_NAV_TIMEOUT_MS = 45_000;
const DIP_HOST = "be.dip.id";
const STAYS: StayKey[] = ["weekday", "weekend"];
const TRANSIENT_NETWORK_RE = /fetch failed|ETIMEDOUT|ECONNRESET|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|HTTP 5\d\d|AbortError|timeout/i;

const log = (message: string) => console.log(`[tarif-resmi-kompetitor] ${message}`);
const rp = (n: number) => `Rp ${n.toLocaleString("id-ID")}`;

const roomTypesFileSchema = z.object({
  hotels: z.array(z.object({ hotelId: z.string().min(1), roomTypes: z.array(z.object({ name: z.string().min(1), sourceUrl: z.string().nullable() })) })),
});

export interface DipHotelSource {
  hotelId: string;
  apiKey: string;
  bookUrl: string;
  catalogRooms: string[];
}

interface JayakartaTarget {
  hotelId: string;
  hotelCode: string;
  bookUrl: string;
  aliases: Readonly<Record<string, string>>;
}

interface ClubBaliTarget {
  hotelId: string;
  resortCode: string;
  bookUrl: string;
}

interface UnavailableTarget {
  hotelId: string;
  sourceLabel: string;
  bookUrl: string;
  unavailableReason: string;
  otaUnavailableReason?: string;
}

const JAYAKARTA_TARGETS: readonly JayakartaTarget[] = [
  {
    hotelId: "marbella",
    hotelCode: "MPCA",
    bookUrl: "https://booking.jayakartahotelsresorts.com/en/offers?hotel=MPCA",
    aliases: { "PRESIDENTIAL SUITE": "Four Bedroom Suite" },
  },
  {
    hotelId: "jayakarta",
    hotelCode: "JYVA",
    bookUrl: "https://booking.jayakartahotelsresorts.com/en/offers?hotel=JYVA",
    aliases: {
      "SAMUDRA PASIFIK": "Samudra Pasifik (3 Bedroom)",
      "SAMUDRA INDONESIA": "Samudra Indonesia (4 Bedroom)",
    },
  },
];

const CLUBBALI_TARGETS: readonly ClubBaliTarget[] = [
  {
    hotelId: "hawaii_anyer",
    resortCode: "HWA",
    bookUrl: "https://clubbali.co.id/bookengine/index.asp?HWA",
  },
];

const UNAVAILABLE_TARGETS: readonly UnavailableTarget[] = [
  {
    hotelId: "my_pisita_anyer",
    sourceLabel: "Situs resmi pisitahotelanyer.com",
    bookUrl: "https://pisitahotelanyer.com/",
    unavailableReason: "Reservasi situs resmi hanya via WhatsApp; tidak ada booking engine publik",
    otaUnavailableReason: "Properti tidak mempublikasikan tarif OTA di Google Travel (hubungi properti langsung)",
  },
  {
    hotelId: "aston_anyer",
    sourceLabel: "Situs resmi Aston (Archipelago International)",
    bookUrl: "https://www.astonhotelsinternational.com/en/hotel/view/3/aston-anyer-beach-hotel",
    unavailableReason: "Booking engine situs resmi melarang pembacaan tarif otomatis",
  },
  {
    hotelId: "mambruk",
    sourceLabel: "Situs resmi mambruk.co.id",
    bookUrl: "https://www.mambruk.co.id/accomodation",
    unavailableReason: "Booking engine situs resmi (D-EDGE) melarang pembacaan tarif otomatis",
  },
];

/** Hotel yang tipe kamarnya bersumber halaman be.dip.id, beserta keyid publik dari tautan itu. */
export function dipHotelSources(roomTypesRaw: unknown): DipHotelSource[] {
  const { hotels } = roomTypesFileSchema.parse(roomTypesRaw);
  const sources: DipHotelSource[] = [];
  for (const hotel of hotels) {
    const bookUrl = hotel.roomTypes.map((r) => r.sourceUrl).find((u): u is string => Boolean(u) && new URL(u as string).hostname === DIP_HOST);
    if (!bookUrl) continue;
    const apiKey = new URL(bookUrl).searchParams.get("keyid");
    if (!apiKey) throw new Error(`${hotel.hotelId}: tautan ${DIP_HOST} tanpa keyid (${bookUrl})`);
    sources.push({ hotelId: hotel.hotelId, apiKey, bookUrl, catalogRooms: hotel.roomTypes.map((r) => r.name) });
  }
  return sources;
}

function nextIsoDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

async function searchDipOnce(apiKey: string, checkIn: string): Promise<DipSearchResponse> {
  const url = new URL(DIP_SEARCH_URL);
  if (!(await isCrawlAllowed(url.href))) throw new Error(`robots.txt ${url.host} melarang ${url.pathname}`);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "User-Agent": PROFILE_CRAWLER_UA, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json, text/plain, */*" },
      body: dipSearchForm({ apiKey, checkIn, adults: OTA_LAYER_ADULTS, rooms: 1 }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    throw new Error(`${(error as Error).message}${cause?.code ? ` (${cause.code})` : ""}`);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  // Engine menjawab JSON dengan content-type text/html, jadi teksnya dibaca lalu diurai.
  const parsed = dipSearchResponseSchema.safeParse(JSON.parse(await response.text()));
  if (!parsed.success) throw new Error(`bentuk jawaban berubah (${[...new Set(parsed.error.issues.map((i) => i.path.join(".") || "(akar)"))].join(", ")})`);
  return parsed.data;
}

async function searchDip(apiKey: string, checkIn: string): Promise<DipSearchResponse> {
  try {
    return await searchDipOnce(apiKey, checkIn);
  } catch (error) {
    const msg = (error as Error).message;
    if (!TRANSIENT_NETWORK_RE.test(msg)) throw error;
    log(`be.dip.id ${checkIn}: galat transien (${msg}), mencoba ulang 1x`);
    return await searchDipOnce(apiKey, checkIn);
  }
}

async function launchOfficialRatesBrowser(): Promise<Browser> {
  const puppeteer = (await import("puppeteer")).default;
  const noSandbox =
    process.env.CI === "true" ||
    process.env.GITHUB_ACTIONS === "true" ||
    process.env.PUPPETEER_NO_SANDBOX === "1" ||
    process.platform === "linux";
  return puppeteer.launch({
    headless: true,
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    args: [
      ...(noSandbox ? ["--no-sandbox", "--disable-setuid-sandbox"] : []),
      "--disable-dev-shm-usage",
    ],
  });
}

const browserRobotsCache = new Map<string, ReturnType<typeof robotsRulesForStatus>>();

/**
 * Memeriksa robots.txt lewat Chrome saat server tidak mengirim intermediate CA lengkap (AIA) sehingga fetch Node
 * menolak rantai sertifikat, tanpa pernah mematikan verifikasi TLS.
 */
async function isBrowserRobotsAllowed(browser: Browser, targetUrl: string): Promise<boolean> {
  const u = new URL(targetUrl);
  let rules = browserRobotsCache.get(u.origin);
  if (!rules) {
    const page = await browser.newPage();
    try {
      await page.setUserAgent(PROFILE_CRAWLER_UA);
      const res = await page.goto(`${u.origin}/robots.txt`, { waitUntil: "domcontentloaded", timeout: 20_000 });
      if (!res) return false;
      const status = res.status();
      const text = status >= 200 && status < 300 ? await page.evaluate(() => document.body.innerText || "") : "";
      rules = robotsRulesForStatus(status, text);
      browserRobotsCache.set(u.origin, rules);
    } finally {
      await page.close();
    }
  }
  return robotsAllows(rules, u.pathname + u.search);
}

async function searchJayakartaStay(
  browser: Browser,
  target: JayakartaTarget,
  checkIn: string,
): Promise<ParsedEngineStayResult> {
  const checkOut = nextIsoDay(checkIn);
  const url = `https://booking.jayakartahotelsresorts.com/en/offers?hotel=${target.hotelCode}&checkin=${checkIn}&checkout=${checkOut}&adults=${OTA_LAYER_ADULTS}`;
  if (!(await isCrawlAllowed(url))) {
    throw new Error(`robots.txt booking.jayakartahotelsresorts.com melarang /en/offers`);
  }

  const page = await browser.newPage();
  try {
    await page.setUserAgent(PROFILE_CRAWLER_UA);
    let capturedPayload: unknown = null;
    page.on("response", async (res) => {
      if (res.url().includes("/api/v2/offers/room") && res.request().method() === "POST" && res.status() === 200) {
        try {
          capturedPayload = await res.json();
        } catch {
          // Abaikan respons non-JSON bila terjadi respons prapenerbangan/parsial.
        }
      }
    });

    await page.goto(url, { waitUntil: "networkidle2", timeout: BROWSER_NAV_TIMEOUT_MS });
    await page
      .waitForFunction(
        () => document.body.innerText.includes("IDR") || /sold out|not available|no room/i.test(document.body.innerText),
        { timeout: 15_000 },
      )
      .catch(() => undefined); // ZERO-FALLBACK: payload API tetap divalidasi di bawah; gagal cepat bila kosong.

    if (!capturedPayload) {
      throw new Error(`respons /api/v2/offers/room tidak diterima untuk ${target.hotelCode} ${checkIn}`);
    }
    return parseJayakartaRoomOffers(capturedPayload, {
      hotelCode: target.hotelCode,
      checkIn,
      checkOut,
      sourceUrl: url,
    });
  } finally {
    await page.close();
  }
}

async function searchClubBaliStay(
  browser: Browser,
  target: ClubBaliTarget,
  checkIn: string,
): Promise<ParsedEngineStayResult> {
  const checkOut = nextIsoDay(checkIn);
  const allowedIndex = await isBrowserRobotsAllowed(browser, target.bookUrl);
  const allowedPkg = await isBrowserRobotsAllowed(browser, "https://clubbali.co.id/bookengine/booking_package.asp");
  if (!allowedIndex || !allowedPkg) {
    throw new Error(`robots.txt clubbali.co.id melarang /bookengine/`);
  }

  const fromLabel = formatClubBaliDate(checkIn);
  const toLabel = formatClubBaliDate(checkOut);
  const page = await browser.newPage();
  try {
    await page.setUserAgent(PROFILE_CRAWLER_UA);
    await page.goto(target.bookUrl, { waitUntil: "networkidle2", timeout: BROWSER_NAV_TIMEOUT_MS });
    await page.evaluate(
      (fromVal: string, toVal: string, paxVal: string) => {
        const fromInput = document.querySelector('input[name="input_from"]') as HTMLInputElement | null;
        const toInput = document.querySelector('input[name="input_to"]') as HTMLInputElement | null;
        const paxInput = document.querySelector('input[name="pax"], select[name="pax"]') as HTMLInputElement | HTMLSelectElement | null;
        if (!fromInput || !toInput) throw new Error("form tanggal Club Bali tidak ditemukan");
        fromInput.value = fromVal;
        toInput.value = toVal;
        if (paxInput) paxInput.value = paxVal;
        const form = document.querySelector("form") as HTMLFormElement | null;
        if (!form) throw new Error("elemen form Club Bali tidak ditemukan");
        form.submit();
      },
      fromLabel,
      toLabel,
      String(OTA_LAYER_ADULTS),
    );
    await page.waitForNavigation({ waitUntil: "networkidle2", timeout: BROWSER_NAV_TIMEOUT_MS });
    const indexHtml = await page.content();
    const cards = parseClubBaliIndexCards(indexHtml);
    if (!cards.length) {
      throw new Error(`kartu kamar Club Bali tidak terbaca untuk ${checkIn}`);
    }

    const offers: ParsedEngineOffer[] = [];
    const unavailable: { engineRoomName: string; reason: string }[] = [];

    for (const card of cards) {
      if (!card.available) {
        unavailable.push({
          engineRoomName: card.roomName,
          reason: `Kamar habis (Fully Book) di booking engine untuk check-in ${checkIn}`,
        });
        continue;
      }

      // Baca halaman ringkasan tagihan (read-only, tanpa mengirim reservasi) untuk memperoleh Grand Total incl. diskon & pajak.
      const pkgPage = await browser.newPage();
      try {
        await pkgPage.setUserAgent(PROFILE_CRAWLER_UA);
        await pkgPage.goto(target.bookUrl, { waitUntil: "networkidle2", timeout: BROWSER_NAV_TIMEOUT_MS });
        await pkgPage.evaluate(
          (fromVal: string, toVal: string, paxVal: string, unitCode: string) => {
            const fromInput = document.querySelector('input[name="input_from"]') as HTMLInputElement | null;
            const toInput = document.querySelector('input[name="input_to"]') as HTMLInputElement | null;
            const paxInput = document.querySelector('input[name="pax"], select[name="pax"]') as HTMLInputElement | HTMLSelectElement | null;
            const unitInput = document.querySelector('input[name="unitpilih"]') as HTMLInputElement | null;
            const form = document.querySelector("form") as HTMLFormElement | null;
            if (!fromInput || !toInput || !unitInput || !form) throw new Error("form ringkasan Club Bali tidak lengkap");
            fromInput.value = fromVal;
            toInput.value = toVal;
            if (paxInput) paxInput.value = paxVal;
            unitInput.value = unitCode;
            form.action = "booking_package.asp";
            form.submit();
          },
          fromLabel,
          toLabel,
          String(OTA_LAYER_ADULTS),
          card.unitCode,
        );
        await pkgPage.waitForNavigation({ waitUntil: "networkidle2", timeout: BROWSER_NAV_TIMEOUT_MS });
        const pkgText = await pkgPage.evaluate(() => document.body.innerText || "");
        const summary = parseClubBaliPackageSummary(pkgText, checkIn, checkOut);
        offers.push({
          engineRoomName: card.roomName,
          price: summary.grandTotal,
          breakfastIncluded: summary.breakfastIncluded,
          ratePlan: summary.discountLabel
            ? `Room Only (${summary.discountLabel} + pajak & layanan)`
            : "Room Only (termasuk pajak & layanan)",
          ratePlanId: card.unitCode,
          roomsLeft: null,
          sourceUrl: target.bookUrl,
        });
      } finally {
        await pkgPage.close();
      }
    }

    return { offers, unavailable };
  } finally {
    await page.close();
  }
}

function readPreviousOfficialRatesFile(): CompetitorOfficialRatesFile | null {
  if (!existsSync(OUT)) return null;
  try {
    return parseCompetitorOfficialRatesFile(JSON.parse(readFileSync(OUT, "utf8")));
  } catch (error) {
    log(`berkas lama tidak valid (${(error as Error).message}), membangun ulang`);
    return null;
  }
}

/** Hotel engine aktif yang tidak satu kamar pun berharga di kedua tanggal. */
function emptyActiveHotels(file: CompetitorOfficialRatesFile): string[] {
  return file.hotels
    .filter((h) => h.engine !== "unavailable" && !h.rooms.some((r) => r.weekday.price !== null || r.weekend.price !== null))
    .map((h) => `${h.hotelId}: engine ${h.engine} tidak menawarkan satu kamar pun untuk ${file.checkInWeekday} maupun ${file.checkInWeekend}`);
}

export interface CompetitorOfficialRatesRefresh {
  file: CompetitorOfficialRatesFile;
  problems: string[];
  preserved: string[];
  written: boolean;
}

export async function refreshCompetitorOfficialRates(options: { dry?: boolean; now?: Date } = {}): Promise<CompetitorOfficialRatesRefresh> {
  dns.setDefaultResultOrder("ipv4first");
  if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === "function") {
    net.setDefaultAutoSelectFamilyAttemptTimeout(2_000);
  }

  const now = options.now ?? new Date();
  const todayWib = now.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  const dates = otaStayDates(JSON.parse(readFileSync(OTA_RATES_PATH, "utf8")), todayWib);
  const roomTypesRaw = JSON.parse(readFileSync(ROOM_TYPES_PATH, "utf8"));
  const roomTypesParsed = roomTypesFileSchema.parse(roomTypesRaw);
  const catalogByHotel = new Map(roomTypesParsed.hotels.map((h) => [h.hotelId, h.roomTypes.map((r) => r.name)]));

  const reads: CompetitorMultiEngineRead[] = [];

  // 1. Engine be.dip.id (Nemuru Grand Anyer Palazo, dll. yang bersumber be.dip.id)
  const dipSources = dipHotelSources(roomTypesRaw);
  for (const source of dipSources) {
    const responses = {} as Record<StayKey, DipSearchResponse | { error: string }>;
    for (const stay of STAYS) {
      try {
        responses[stay] = await searchDip(source.apiKey, dates[stay].checkIn);
      } catch (error) {
        responses[stay] = { error: (error as Error).message };
        log(`${source.hotelId} ${dates[stay].checkIn}: ${(error as Error).message}`);
      }
    }
    reads.push({ hotelId: source.hotelId, engine: "be.dip.id", bookUrl: source.bookUrl, catalogRooms: source.catalogRooms, responses });
  }

  // 2. Engine berbasis browser (Jayakarta Group & Club Bali) dalam satu browser bersama
  const browser = await launchOfficialRatesBrowser();
  try {
    for (const target of JAYAKARTA_TARGETS) {
      const catalogRooms = catalogByHotel.get(target.hotelId) ?? [];
      if (!catalogRooms.length) continue;
      const stays = {} as Record<StayKey, ParsedEngineStayResult | { error: string }>;
      for (const stay of STAYS) {
        try {
          stays[stay] = await searchJayakartaStay(browser, target, dates[stay].checkIn);
        } catch (error) {
          stays[stay] = { error: (error as Error).message };
          log(`${target.hotelId} ${dates[stay].checkIn}: ${(error as Error).message}`);
        }
      }
      reads.push({
        hotelId: target.hotelId,
        engine: "jayakarta-booking",
        sourceLabel: JAYAKARTA_ENGINE_LABEL,
        bookUrl: target.bookUrl,
        catalogRooms,
        aliases: target.aliases,
        stays,
      });
    }

    for (const target of CLUBBALI_TARGETS) {
      const catalogRooms = catalogByHotel.get(target.hotelId) ?? [];
      if (!catalogRooms.length) continue;
      const stays = {} as Record<StayKey, ParsedEngineStayResult | { error: string }>;
      for (const stay of STAYS) {
        try {
          stays[stay] = await searchClubBaliStay(browser, target, dates[stay].checkIn);
        } catch (error) {
          stays[stay] = { error: (error as Error).message };
          log(`${target.hotelId} ${dates[stay].checkIn}: ${(error as Error).message}`);
        }
      }
      reads.push({
        hotelId: target.hotelId,
        engine: "clubbali-bookengine",
        sourceLabel: CLUBBALI_ENGINE_LABEL,
        bookUrl: target.bookUrl,
        catalogRooms,
        stays,
      });
    }
  } finally {
    await browser.close();
  }

  // 3. Kompetitor tanpa booking engine publik yang diizinkan dirayapi
  for (const target of UNAVAILABLE_TARGETS) {
    const catalogRooms = catalogByHotel.get(target.hotelId) ?? [];
    if (!catalogRooms.length) continue;
    reads.push({
      hotelId: target.hotelId,
      engine: "unavailable",
      sourceLabel: target.sourceLabel,
      bookUrl: target.bookUrl,
      catalogRooms,
      unavailableReason: target.unavailableReason,
      otaUnavailableReason: target.otaUnavailableReason,
    });
  }

  const built = parseCompetitorOfficialRatesFile(
    buildCompetitorOfficialRatesFile({
      observedAt: now.toISOString(),
      checkInWeekday: dates.weekday.checkIn,
      checkInWeekend: dates.weekend.checkIn,
      datesFrom: `lib/market/resort-room-rates.data.json (capturedAt ${dates.capturedAt})`,
      adults: OTA_LAYER_ADULTS,
      hotels: reads,
      now,
    }),
  );

  const previous = readPreviousOfficialRatesFile();
  const merged = mergePreservingHealthyOfficialRates(built, previous);
  const file = parseCompetitorOfficialRatesFile(merged.file);

  const activeHotels = file.hotels.filter((h) => h.engine !== "unavailable");
  const pricedActiveCount = activeHotels.filter((h) => h.rooms.some((r) => r.weekday.price !== null || r.weekend.price !== null)).length;
  const problems = [
    ...emptyActiveHotels(file),
    ...file.hotels.flatMap((h) => h.unmappedEngineRooms.map((u) => `${h.hotelId}: kamar engine "${u.engineRoomName}" ${u.reason}`)),
  ];

  for (const note of merged.preserved) log(`pertahankan data sehat: ${note}`);
  for (const hotel of file.hotels) {
    if (hotel.engine === "unavailable") {
      log(`${hotel.hotelId}: [unavailable] ${hotel.unavailableReason}`);
      continue;
    }
    for (const room of hotel.rooms) {
      log(
        `${hotel.hotelId} · ${room.roomName}: ${STAYS.map((s) =>
          room[s].price !== null
            ? `${room[s].checkIn} ${rp(room[s].price)} ${room[s].breakfastIncluded ? "termasuk sarapan" : "tanpa sarapan"} (${room[s].ratePlan})`
            : `${room[s].checkIn} ${room[s].unavailableReason}`,
        ).join(" | ")}`,
      );
    }
  }

  // Tulis berkas selama minimal satu engine aktif punya data valid dan tidak ada unmapped room; bila semua engine aktif kosong, pertahankan berkas lama.
  const hasUnmapped = file.hotels.some((h) => h.unmappedEngineRooms.length > 0);
  const written = pricedActiveCount > 0 && !hasUnmapped && !options.dry;
  if (written) writeFileSync(OUT, `${JSON.stringify(file, null, 2)}\n`);
  return { file, problems, preserved: merged.preserved, written };
}
