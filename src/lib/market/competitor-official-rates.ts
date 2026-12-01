/**
 * Tarif kamar booking engine resmi kompetitor pada tanggal check-in lapisan OTA (checkInWeekday/checkInWeekend di
 * resort-room-rates.data.json), 1 malam, 2 dewasa, supaya kolom situs resmi di matriks kompetitor sebanding dengan OTA.
 * Mendukung beberapa engine resmi: be.dip.id (Nemuru), booking.jayakartahotelsresorts.com (Marbella & Jayakarta),
 * clubbali.co.id/bookengine (Hawaii Resort), serta status "unavailable" untuk properti tanpa engine publik yang bisa
 * dirayapi (My Pisita, Aston, Mambruk). Berkas ditulis lib/market/competitor-official-rates-refresh.ts.
 *
 * Harga riset tanpa tanggal menginap di hotel-room-types.data.json tidak lagi dipakai sebagai tarif situs resmi (laporan
 * pemilik 27 Nov 2026): tarif resmi hanya dari engine yang dibaca untuk malam yang sama dengan OTA.
 *
 * Modul ini murni (tanpa berkas data dan tanpa jaringan) supaya penyegaran bisa berjalan sebelum berkas pertama ada;
 * pemuat berkas repo ada di competitor-official-rates-data.ts.
 */
import { z } from "zod";
import { cheapestDipOffers, type DipSearchResponse } from "./dip-booking-engine";
import type { OfficialRoomRate, StayKey } from "./official-room-rates";

const STAYS: StayKey[] = ["weekday", "weekend"];
const STAY_LABEL: Record<StayKey, string> = { weekday: "Hari biasa", weekend: "Akhir pekan" };
export const DIP_ENGINE_LABEL = "Booking engine resmi be.dip.id";
export const JAYAKARTA_ENGINE_LABEL = "Booking engine resmi Jayakarta";
export const CLUBBALI_ENGINE_LABEL = "Booking engine resmi Club Bali (Hawaii Resort)";
export const COMPETITOR_OFFICIAL_RATES_COMMENT =
  "Tarif kamar booking engine resmi kompetitor pada tanggal lapisan OTA. Ditulis lib/market/competitor-official-rates-refresh.ts; jangan disunting tangan.";

export const competitorEngineSchema = z.enum([
  "be.dip.id",
  "jayakarta-booking",
  "clubbali-bookengine",
  "unavailable",
]);
export type CompetitorOfficialEngine = z.infer<typeof competitorEngineSchema>;

const isoDate = z.iso.date();
const stayRateSchema = z.object({
  checkIn: isoDate,
  checkOut: isoDate,
  price: z.number().int().positive().nullable(),
  breakfastIncluded: z.boolean().nullable(),
  ratePlan: z.string().min(1).nullable(),
  ratePlanId: z.string().min(1).nullable(),
  mealPlanCode: z.null(),
  roomsLeft: z.number().int().nonnegative().nullable(),
  unavailableReason: z.string().min(1).nullable(),
  sourceUrl: z.url(),
});
const hotelSchema = z.object({
  hotelId: z.string().min(1),
  engine: competitorEngineSchema,
  sourceLabel: z.string().min(1),
  bookUrl: z.url(),
  unavailableReason: z.string().min(1).nullable().optional(),
  otaUnavailableReason: z.string().min(1).nullable().optional(),
  rooms: z.array(z.object({ roomName: z.string().min(1), engineRoomName: z.string().min(1), weekday: stayRateSchema, weekend: stayRateSchema })),
  unmappedEngineRooms: z.array(z.object({ engineRoomName: z.string().min(1), reason: z.string().min(1) })),
  catalogRoomsWithoutEngineRoom: z.array(z.string().min(1)),
});
export const competitorOfficialRatesFileSchema = z.object({
  $comment: z.string().min(1),
  observedAt: z.iso.datetime(),
  checkInWeekday: isoDate,
  checkInWeekend: isoDate,
  datesFrom: z.string().min(1),
  hotels: z.array(hotelSchema),
});
export type CompetitorOfficialRatesFile = z.infer<typeof competitorOfficialRatesFileSchema>;
type CompetitorStayRate = z.infer<typeof stayRateSchema>;
type CompetitorHotel = z.infer<typeof hotelSchema>;

/** Keterkaitan antarkolom yang tidak bisa dinyatakan per kolom; tiap butir = satu pelanggaran. */
function invariantProblems(file: CompetitorOfficialRatesFile): string[] {
  const problems: string[] = [];
  const expected: Record<StayKey, string> = { weekday: file.checkInWeekday, weekend: file.checkInWeekend };
  for (const hotel of file.hotels) {
    if (hotel.engine === "unavailable") {
      if (!hotel.unavailableReason) problems.push(`${hotel.hotelId}: engine 'unavailable' wajib memuat unavailableReason`);
      if (hotel.rooms.length) problems.push(`${hotel.hotelId}: engine 'unavailable' tidak boleh memuat tarif kamar`);
      continue;
    }
    const names = hotel.rooms.map((r) => r.roomName);
    if (new Set(names).size !== names.length) problems.push(`${hotel.hotelId}: nama kamar katalog ganda`);
    for (const room of hotel.rooms)
      for (const s of STAYS) {
        const stay = room[s];
        if (stay.checkIn !== expected[s]) problems.push(`${hotel.hotelId}/${room.roomName}: check-in ${s} ${stay.checkIn}, permintaan ${expected[s]}`);
        if ((stay.price === null) === (stay.unavailableReason === null)) problems.push(`${hotel.hotelId}/${room.roomName}: ${s} harus berisi harga atau alasan tidak tersedia, tidak keduanya`);
        if (stay.price !== null && (!stay.ratePlan || !stay.ratePlanId || stay.breakfastIncluded === null)) {
          problems.push(`${hotel.hotelId}/${room.roomName}: harga ${s} tanpa rate plan atau status sarapan`);
        }
      }
  }
  return problems;
}

/** Validasi berkas data; galat menyebut kolom yang rusak supaya data rusak tidak pernah tampil. */
export function parseCompetitorOfficialRatesFile(raw: unknown): CompetitorOfficialRatesFile {
  const parsed = competitorOfficialRatesFileSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(akar)"}: ${issue.message}`);
    throw new Error(`competitor-official-rates.data.json tidak sah: ${issues.slice(0, 8).join("; ")}`);
  }
  const problems = invariantProblems(parsed.data);
  if (problems.length) throw new Error(`competitor-official-rates.data.json tidak sah: ${problems.slice(0, 8).join("; ")}`);
  return parsed.data;
}

// ---------- Pengurai murni engine kompetitor ----------

export interface ParsedEngineOffer {
  engineRoomName: string;
  price: number;
  breakfastIncluded: boolean;
  ratePlan: string;
  ratePlanId: string;
  roomsLeft: number | null;
  sourceUrl: string;
}

export interface ParsedEngineStayResult {
  offers: ParsedEngineOffer[];
  unavailable: { engineRoomName: string; reason: string }[];
}

const jayakartaOfferDetailSchema = z.object({
  date_stay: z.string().min(10),
  breakfast: z.union([z.number(), z.boolean()]).optional(),
  room_tax_services: z.string().optional(),
});

const jayakartaOfferSchema = z.object({
  offers_id: z.union([z.string(), z.number()]).optional(),
  rate_plan_id: z.union([z.string(), z.number()]).optional(),
  name: z.string().min(1),
  price: z.number(),
  end_price: z.number().optional(),
  tax: z.number().optional(),
  service_charge: z.number().optional(),
  breakfast: z.union([z.number(), z.boolean()]).optional(),
  available_room: z.number().optional(),
  has_discount_member: z.boolean().optional(),
  minimum_stays: z.number().optional(),
  details: z.array(jayakartaOfferDetailSchema).optional(),
});

const jayakartaResponseSchema = z.object({
  currency: z.string().min(1),
  tax: z.string().optional(),
  param: z.object({
    id: z.string().min(1),
    checkin: z.string().min(10),
    checkout: z.string().min(10),
    adults: z.number().optional(),
  }),
  room: z.array(
    z.object({
      room_id: z.string().min(1),
      name: z.string().min(1),
      room_av: z.string(),
      available_room: z.number().optional(),
      offers: z.array(jayakartaOfferSchema).optional(),
    }),
  ),
});

/**
 * Mengurai jawaban JSON `POST /api/v2/offers/room` dari booking engine Jayakarta Group (Marbella MPCA & Jayakarta JYVA).
 * Hanya menerima tarif publik non-member untuk menginap 1 malam (minimum_stays <= 1) dalam mata uang IDR termasuk pajak.
 */
export function parseJayakartaRoomOffers(
  raw: unknown,
  ctx: { hotelCode: string; checkIn: string; checkOut: string; sourceUrl: string },
): ParsedEngineStayResult {
  const parsed = jayakartaResponseSchema.safeParse(raw);
  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "(akar)"))];
    throw new Error(`jawaban Jayakarta tidak sesuai skema (${paths.slice(0, 6).join(", ")})`);
  }
  const data = parsed.data;
  if (data.currency.toUpperCase() !== "IDR") {
    throw new Error(`mata uang Jayakarta ${data.currency}, diminta IDR`);
  }
  if (data.param.id.toUpperCase() !== ctx.hotelCode.toUpperCase()) {
    throw new Error(`kode hotel Jayakarta ${data.param.id}, diminta ${ctx.hotelCode}`);
  }
  if (data.param.checkin.slice(0, 10) !== ctx.checkIn || data.param.checkout.slice(0, 10) !== ctx.checkOut) {
    throw new Error(`tanggal Jayakarta ${data.param.checkin}–${data.param.checkout}, diminta ${ctx.checkIn}–${ctx.checkOut}`);
  }

  const offers: ParsedEngineOffer[] = [];
  const unavailable: { engineRoomName: string; reason: string }[] = [];

  for (const room of data.room) {
    const engineRoomName = room.name.trim();
    const roomAv = room.room_av.toLowerCase();
    const roomLeft = typeof room.available_room === "number" ? room.available_room : null;
    const rawOffers = room.offers ?? [];

    if (roomAv !== "available" || (roomLeft !== null && roomLeft < 1) || !rawOffers.length) {
      unavailable.push({
        engineRoomName,
        reason: `Kamar habis atau tidak tersedia di booking engine untuk check-in ${ctx.checkIn}`,
      });
      continue;
    }

    const candidates: ParsedEngineOffer[] = [];
    for (const o of rawOffers) {
      if (o.has_discount_member) continue;
      if (typeof o.minimum_stays === "number" && o.minimum_stays > 1) continue;
      const left = typeof o.available_room === "number" ? o.available_room : roomLeft;
      if (left !== null && left < 1) continue;
      if (o.details?.length && !o.details.some((d) => d.date_stay.slice(0, 10) === ctx.checkIn)) continue;

      const baseAmount = typeof o.end_price === "number" && o.end_price > 0 ? o.end_price : o.price;
      const taxExtra = (typeof o.tax === "number" && o.tax > 0 ? o.tax : 0) + (typeof o.service_charge === "number" && o.service_charge > 0 ? o.service_charge : 0);
      const total = Math.round(baseAmount + taxExtra);
      if (!Number.isFinite(total) || total <= 0) continue;

      const detailBf = o.details?.find((d) => d.date_stay.slice(0, 10) === ctx.checkIn)?.breakfast;
      const rawBf = o.breakfast !== undefined ? o.breakfast : detailBf;
      const breakfastIncluded = rawBf === true || rawBf === 1;
      const ratePlanId = String(o.offers_id ?? o.rate_plan_id ?? o.name).trim();

      candidates.push({
        engineRoomName,
        price: total,
        breakfastIncluded,
        ratePlan: o.name.trim(),
        ratePlanId,
        roomsLeft: left !== null ? Math.max(0, Math.round(left)) : null,
        sourceUrl: ctx.sourceUrl,
      });
    }

    candidates.sort((a, b) => a.price - b.price || a.ratePlanId.localeCompare(b.ratePlanId));
    if (candidates.length) {
      offers.push(candidates[0]);
    } else {
      unavailable.push({
        engineRoomName,
        reason: `Hanya tersedia paket minimal >1 malam atau tarif khusus member untuk check-in ${ctx.checkIn}`,
      });
    }
  }

  return { offers, unavailable };
}

export interface ClubBaliRoomCard {
  roomName: string;
  unitCode: string;
  basePrice: number | null;
  available: boolean;
}

/** Mengurai kartu kamar pada halaman hasil tanggal `clubbali.co.id/bookengine/index.asp?HWA`. */
export function parseClubBaliIndexCards(html: string): ClubBaliRoomCard[] {
  const cards: ClubBaliRoomCard[] = [];
  const blockRe = /<div[^>]*cycle-thumbnail[^>]*>([\s\S]*?)<\/button>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(html)) !== null) {
    const block = match[1];
    const nameMatch = block.match(/<font[^>]*>([\s\S]*?)<\/font>/i);
    const codeMatch = block.match(/unitpilih['"]\)\.value=['"]([^'"]+)['"]/i);
    if (!nameMatch || !codeMatch) continue;
    const roomName = nameMatch[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    const unitCode = codeMatch[1].trim();
    if (!roomName || !unitCode) continue;
    const fullyBooked = /FULLY\s*BOOK/i.test(block);
    const priceMatch = block.match(/IDR\.?\s*([\d.,]+)/i);
    const basePrice = !fullyBooked && priceMatch ? Number(priceMatch[1].replace(/[.,]/g, "")) : null;
    cards.push({
      roomName,
      unitCode,
      basePrice: basePrice && Number.isFinite(basePrice) && basePrice > 0 ? basePrice : null,
      available: !fullyBooked && Boolean(basePrice && basePrice > 0),
    });
  }
  return cards;
}

const MONTHS_EN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** Format tanggal input form Club Bali (`1 December, 2026`). */
export function formatClubBaliDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS_EN[m - 1]}, ${y}`;
}

export interface ClubBaliPackageSummary {
  grandTotal: number;
  breakfastIncluded: boolean;
  discountLabel: string | null;
}

/**
 * Mengurai ringkasan tagihan `clubbali.co.id/bookengine/booking_package.asp` (Grand Total setelah diskon langsung + Tax & Service).
 * Memverifikasi tanggal check-in dan check-out pada ringkasan agar harga malam lain tidak pernah tercampur.
 */
export function parseClubBaliPackageSummary(text: string, checkIn: string, checkOut: string): ClubBaliPackageSummary {
  const normalized = text.replace(/\u00a0/g, " ");
  const expectedRange = `${formatClubBaliDate(checkIn)} - ${formatClubBaliDate(checkOut)}`;
  if (!normalized.toLowerCase().includes(expectedRange.toLowerCase())) {
    throw new Error(`ringkasan Club Bali tidak memuat tanggal ${expectedRange}`);
  }
  const totalMatch = normalized.match(/Grand\s+Total[\s\r\n]+IDR\.?\s*([\d.,]+)/i);
  if (!totalMatch) {
    throw new Error(`Grand Total Club Bali tidak terbaca untuk ${expectedRange}`);
  }
  const grandTotal = Number(totalMatch[1].replace(/[.,]/g, ""));
  if (!Number.isFinite(grandTotal) || grandTotal <= 0) {
    throw new Error(`Grand Total Club Bali tidak sah: ${totalMatch[1]}`);
  }
  const discountMatch = normalized.match(/(Discount\s+\d+%)/i);
  // Di Club Bali, sarapan adalah add-on berbayar (IDR 90,000/pax) kecuali dinyatakan termasuk gratis tanpa biaya tambahan.
  const hasPaidBreakfastAddon = /BreakFast[\s\r\n]+IDR\.?\s*[\d.,]+/i.test(normalized);
  const hasFreeBreakfast = /(?:free\s+breakfast|breakfast\s+included|termasuk\s+sarapan)/i.test(normalized);
  return {
    grandTotal,
    breakfastIncluded: !hasPaidBreakfastAddon && hasFreeBreakfast,
    discountLabel: discountMatch ? discountMatch[1].trim() : null,
  };
}

// ---------- Pembentuk berkas data multi-engine ----------

export interface CompetitorEngineRead {
  hotelId: string;
  engine?: "be.dip.id";
  bookUrl: string;
  /** Nama tipe kamar hotel ini di hotel-room-types.data.json. */
  catalogRooms: string[];
  aliases?: Readonly<Record<string, string>>;
  /** Jawaban engine per jenis hari, atau pesan galat bila engine gagal dibaca. */
  responses: Record<StayKey, DipSearchResponse | { error: string }>;
}

export interface CompetitorParsedEngineRead {
  hotelId: string;
  engine: "jayakarta-booking" | "clubbali-bookengine";
  sourceLabel: string;
  bookUrl: string;
  catalogRooms: string[];
  aliases?: Readonly<Record<string, string>>;
  stays: Record<StayKey, ParsedEngineStayResult | { error: string }>;
}

export interface CompetitorUnavailableRead {
  hotelId: string;
  engine: "unavailable";
  sourceLabel: string;
  bookUrl: string;
  catalogRooms: string[];
  unavailableReason: string;
  otaUnavailableReason?: string | null;
}

export type CompetitorMultiEngineRead = CompetitorEngineRead | CompetitorParsedEngineRead | CompetitorUnavailableRead;

const normalizeRoomName = (name: string) => name.toLowerCase().replace(/\s+/g, " ").trim();
const nextDay = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
};

function resolveCatalogName(
  engineRoomName: string,
  catalogByKey: Map<string, string>,
  aliasByKey: Map<string, string>,
): string | undefined {
  const key = normalizeRoomName(engineRoomName);
  return catalogByKey.get(key) ?? aliasByKey.get(key);
}

function buildActiveHotelEntry(input: {
  hotelId: string;
  engine: Exclude<CompetitorOfficialEngine, "unavailable">;
  sourceLabel: string;
  bookUrl: string;
  catalogRooms: string[];
  aliases?: Readonly<Record<string, string>>;
  checkIns: Record<StayKey, string>;
  stays: Record<StayKey, ParsedEngineStayResult | { error: string }>;
}): CompetitorHotel {
  const catalogByKey = new Map(input.catalogRooms.map((name) => [normalizeRoomName(name), name]));
  const aliasByKey = new Map<string, string>();
  for (const [from, to] of Object.entries(input.aliases ?? {})) {
    const exactCatalog = catalogByKey.get(normalizeRoomName(to));
    if (!exactCatalog) throw new Error(`${input.hotelId}: alias "${from}" menunjuk "${to}" yang tidak ada di katalog kamar`);
    aliasByKey.set(normalizeRoomName(from), exactCatalog);
  }

  const engineNames = new Set(
    STAYS.flatMap((s) => {
      const res = input.stays[s];
      if ("error" in res) return [];
      return [...res.offers.map((o) => o.engineRoomName), ...res.unavailable.map((u) => u.engineRoomName)];
    }),
  );

  const rooms: CompetitorHotel["rooms"] = [];
  const unmappedEngineRooms: CompetitorHotel["unmappedEngineRooms"] = [];
  const mappedNames = new Set<string>();

  for (const engineRoomName of engineNames) {
    const roomName = resolveCatalogName(engineRoomName, catalogByKey, aliasByKey);
    if (!roomName) {
      unmappedEngineRooms.push({ engineRoomName, reason: "nama tipe tidak ada di katalog hotel-room-types.data.json" });
      continue;
    }
    if (mappedNames.has(roomName)) continue;
    mappedNames.add(roomName);

    const stay = (s: StayKey): CompetitorStayRate => {
      const base = { checkIn: input.checkIns[s], checkOut: nextDay(input.checkIns[s]), mealPlanCode: null, sourceUrl: input.bookUrl };
      const result = input.stays[s];
      if ("error" in result) {
        return {
          ...base,
          price: null,
          breakfastIncluded: null,
          ratePlan: null,
          ratePlanId: null,
          roomsLeft: null,
          unavailableReason: `Engine ${input.engine} gagal dibaca: ${result.error}`,
        };
      }
      const offer = result.offers.find((o) => normalizeRoomName(o.engineRoomName) === normalizeRoomName(engineRoomName));
      if (!offer) {
        const reason =
          result.unavailable.find((u) => normalizeRoomName(u.engineRoomName) === normalizeRoomName(engineRoomName))?.reason ??
          `Kamar tidak tampil di engine untuk check-in ${input.checkIns[s]}`;
        return { ...base, price: null, breakfastIncluded: null, ratePlan: null, ratePlanId: null, roomsLeft: null, unavailableReason: reason };
      }
      return {
        ...base,
        price: offer.price,
        breakfastIncluded: offer.breakfastIncluded,
        ratePlan: offer.ratePlan,
        ratePlanId: offer.ratePlanId,
        roomsLeft: offer.roomsLeft,
        unavailableReason: null,
        sourceUrl: offer.sourceUrl || input.bookUrl,
      };
    };

    rooms.push({ roomName, engineRoomName, weekday: stay("weekday"), weekend: stay("weekend") });
  }

  return {
    hotelId: input.hotelId,
    engine: input.engine,
    sourceLabel: input.sourceLabel,
    bookUrl: input.bookUrl,
    rooms,
    unmappedEngineRooms,
    catalogRoomsWithoutEngineRoom: input.catalogRooms.filter((name) => !mappedNames.has(name)),
  };
}

/** Jawaban engine kedua tanggal -> isi competitor-official-rates.data.json (belum ditulis; pemanggil yang menulis). */
export function buildCompetitorOfficialRatesFile(input: {
  observedAt: string;
  checkInWeekday: string;
  checkInWeekend: string;
  datesFrom: string;
  adults: number;
  hotels: CompetitorMultiEngineRead[];
  now: Date;
}): CompetitorOfficialRatesFile {
  const checkIns: Record<StayKey, string> = { weekday: input.checkInWeekday, weekend: input.checkInWeekend };
  const hotels: CompetitorHotel[] = input.hotels.map((read) => {
    if (read.engine === "unavailable") {
      return {
        hotelId: read.hotelId,
        engine: "unavailable",
        sourceLabel: read.sourceLabel,
        bookUrl: read.bookUrl,
        unavailableReason: read.unavailableReason,
        ...(read.otaUnavailableReason ? { otaUnavailableReason: read.otaUnavailableReason } : {}),
        rooms: [],
        unmappedEngineRooms: [],
        catalogRoomsWithoutEngineRoom: [...read.catalogRooms],
      };
    }
    if ("stays" in read) {
      return buildActiveHotelEntry({
        hotelId: read.hotelId,
        engine: read.engine,
        sourceLabel: read.sourceLabel,
        bookUrl: read.bookUrl,
        catalogRooms: read.catalogRooms,
        aliases: read.aliases,
        checkIns,
        stays: read.stays,
      });
    }
    // Jalur be.dip.id (kompatibel penuh dengan CompetitorEngineRead lama).
    const stays = Object.fromEntries(
      STAYS.map((s) => {
        const res = read.responses[s];
        if ("error" in res) return [s, { error: res.error }];
        const dip = cheapestDipOffers(res, { checkIn: checkIns[s], adults: input.adults, rooms: 1 }, input.now);
        const mapped: ParsedEngineStayResult = {
          offers: dip.offers.map((o) => ({
            engineRoomName: o.engineRoomName,
            price: o.price,
            breakfastIncluded: o.breakfastIncluded,
            ratePlan: o.ratePlan,
            ratePlanId: o.ratePlanId,
            roomsLeft: o.roomsLeft,
            sourceUrl: read.bookUrl,
          })),
          unavailable: dip.unavailable,
        };
        return [s, mapped];
      }),
    ) as Record<StayKey, ParsedEngineStayResult | { error: string }>;

    return buildActiveHotelEntry({
      hotelId: read.hotelId,
      engine: "be.dip.id",
      sourceLabel: DIP_ENGINE_LABEL,
      bookUrl: read.bookUrl,
      catalogRooms: read.catalogRooms,
      aliases: read.aliases,
      checkIns,
      stays,
    });
  });

  return {
    $comment: COMPETITOR_OFFICIAL_RATES_COMMENT,
    observedAt: input.observedAt,
    checkInWeekday: input.checkInWeekday,
    checkInWeekend: input.checkInWeekend,
    datesFrom: input.datesFrom,
    hotels,
  };
}

const isTransientReadFailureReason = (reason: string | null | undefined): boolean =>
  Boolean(reason && /^Engine\s+[\w.-]+\s+gagal dibaca:/i.test(reason));

const hasPricedRoom = (hotel: CompetitorHotel): boolean =>
  hotel.rooms.some((r) => r.weekday.price !== null || r.weekend.price !== null);

/**
 * Mencegah galat jaringan sementara menimpa data hari/hotel yang sebelumnya sehat pada tanggal check-in yang sama.
 * Jika suatu hotel/hari di `next` gagal dibaca sementara dan `previous` memiliki data sehat untuk tanggal check-in
 * yang persis sama, data sehat sebelumnya dipertahankan dan dicatat di `preserved`.
 */
export function mergePreservingHealthyOfficialRates(
  next: CompetitorOfficialRatesFile,
  previous: CompetitorOfficialRatesFile | null,
): { file: CompetitorOfficialRatesFile; preserved: string[] } {
  if (!previous) return { file: next, preserved: [] };
  const preserved: string[] = [];

  const hotels = next.hotels.map((hotel) => {
    if (hotel.engine === "unavailable") return hotel;
    const prevHotel = previous.hotels.find((h) => h.hotelId === hotel.hotelId && h.engine === hotel.engine);
    if (!prevHotel || !hasPricedRoom(prevHotel)) return hotel;

    const sameDates =
      prevHotel.rooms.length > 0 &&
      prevHotel.rooms.every((r) => r.weekday.checkIn === next.checkInWeekday && r.weekend.checkIn === next.checkInWeekend);

    if (!hasPricedRoom(hotel) && sameDates) {
      preserved.push(`${hotel.hotelId}: data sehat sebelumnya dipertahankan (${next.checkInWeekday} / ${next.checkInWeekend})`);
      return prevHotel;
    }

    const prevByRoom = new Map(prevHotel.rooms.map((r) => [r.roomName, r]));
    let restoredAnyStay = false;
    const rooms = hotel.rooms.map((room) => {
      const prevRoom = prevByRoom.get(room.roomName);
      if (!prevRoom) return room;
      const merged = { ...room };
      for (const s of STAYS) {
        const curStay = room[s];
        const prevStay = prevRoom[s];
        if (
          curStay.price === null &&
          isTransientReadFailureReason(curStay.unavailableReason) &&
          prevStay.price !== null &&
          prevStay.checkIn === curStay.checkIn
        ) {
          merged[s] = prevStay;
          restoredAnyStay = true;
        }
      }
      return merged;
    });

    if (restoredAnyStay) {
      preserved.push(`${hotel.hotelId}: tarif hari yang sehat sebelumnya dipertahankan saat sebagian hari gagal dibaca`);
    }
    return { ...hotel, rooms };
  });

  return { file: { ...next, hotels }, preserved };
}

function agreed<T>(values: T[]): T | null {
  return values.length && values.every((v) => v === values[0]) ? values[0] : null;
}

/** Tarif resmi per tipe kamar satu hotel dalam bentuk lapisan situs resmi matriks; [] bila hotel tidak dibaca. */
export function competitorOfficialRoomRatesOf(file: CompetitorOfficialRatesFile, hotelId: string): OfficialRoomRate[] {
  const hotel = file.hotels.find((h) => h.hotelId === hotelId);
  if (!hotel || hotel.engine === "unavailable") return [];
  return hotel.rooms.map((room) => {
    const priced = STAYS.filter((s) => room[s].price !== null);
    const plans = priced.map((s) => room[s].ratePlan as string);
    return {
      hotelId: hotel.hotelId,
      roomName: room.roomName,
      engineRoomName: room.engineRoomName,
      weekdayPrice: room.weekday.price,
      weekendPrice: room.weekend.price,
      checkInWeekday: room.weekday.checkIn,
      checkInWeekend: room.weekend.checkIn,
      breakfastIncluded: agreed(priced.map((s) => room[s].breakfastIncluded)),
      ratePlan: agreed(plans) ?? (plans.length ? priced.map((s) => `${STAY_LABEL[s]}: ${room[s].ratePlan}`).join(" · ") : null),
      sourceLabel: hotel.sourceLabel,
      sourceUrl: room[priced[0] ?? "weekday"].sourceUrl,
      observedAt: file.observedAt,
      weekday: room.weekday,
      weekend: room.weekend,
    };
  });
}

/** Alasan faktual mengapa tarif situs resmi kompetitor tidak tersedia; null bila hotel punya engine aktif. */
export function competitorOfficialUnavailableReasonOf(
  file: CompetitorOfficialRatesFile,
  hotelId: string,
  roomName?: string,
): string | null {
  const hotel = file.hotels.find((h) => h.hotelId === hotelId);
  if (!hotel) return null;
  if (hotel.engine === "unavailable") return hotel.unavailableReason ?? null;
  if (roomName && hotel.catalogRoomsWithoutEngineRoom.includes(roomName)) {
    return "Tipe kamar ini tidak ditawarkan di booking engine situs resmi";
  }
  return null;
}

/** Alasan faktual bila kompetitor tidak mempublikasikan tarif OTA (mis. My Pisita status hubungi properti). */
export function competitorOtaUnavailableReasonOf(file: CompetitorOfficialRatesFile, hotelId: string): string | null {
  const hotel = file.hotels.find((h) => h.hotelId === hotelId);
  return hotel?.otaUnavailableReason ?? null;
}
