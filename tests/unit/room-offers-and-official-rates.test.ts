import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { transformSync } from "esbuild";
import {
  buildRoomRateData,
  classifyRoomOfferPageState,
  isHeadingVisible,
  PRICE_MODE_BUTTON_SELECTOR,
  PRICE_MODE_CLOSE_LABELS,
  type HotelCrawl,
} from "../../src/lib/market/room-offers";
import {
  buildCompetitorOfficialRatesFile,
  CLUBBALI_ENGINE_LABEL,
  competitorOfficialRoomRatesOf,
  competitorOfficialUnavailableReasonOf,
  competitorOtaUnavailableReasonOf,
  JAYAKARTA_ENGINE_LABEL,
  mergePreservingHealthyOfficialRates,
  parseClubBaliIndexCards,
  parseClubBaliPackageSummary,
  parseCompetitorOfficialRatesFile,
  parseJayakartaRoomOffers,
  type CompetitorMultiEngineRead,
  type CompetitorParsedEngineRead,
} from "../../src/lib/market/competitor-official-rates";
import {
  buildHotelRoomSubRows,
  filterFreshResortSnapshots,
  type MatrixPriceSnapshot,
} from "../../src/lib/market/competitor-matrix";
import { getHotelRoomTypes } from "../../src/lib/market/hotel-room-types";
import { TOTAL_PER_NIGHT_MODE } from "../../src/lib/market/google-hotel-rate";

test("room-offers: mendeteksi 'Call or visit website for rates and availability' dan menolak heading All options tersembunyi", () => {
  const hiddenHeading = {
    textContent: "All options",
    checkVisibility: () => false,
    offsetParent: null,
  };
  const visibleHeading = {
    textContent: "All options",
    checkVisibility: () => true,
    offsetParent: {},
  };
  const fallbackVisible = {
    textContent: "All options",
    offsetParent: {},
  };
  const fallbackHidden = {
    textContent: "All options",
    offsetParent: null,
  };

  assert.equal(isHeadingVisible(hiddenHeading), false);
  assert.equal(isHeadingVisible(visibleHeading), true);
  assert.equal(isHeadingVisible(fallbackVisible), true);
  assert.equal(isHeadingVisible(fallbackHidden), false);

  const pisitaBody = "My Pisita Anyer Resort\nContact this property\nCall or visit website for rates and availability";
  assert.equal(classifyRoomOfferPageState(pisitaBody, false), "contact_property");
  assert.equal(classifyRoomOfferPageState("Call or visit website for rates and availability", false), "contact_property");
  assert.equal(classifyRoomOfferPageState(pisitaBody, true), "offers");

  assert.match(PRICE_MODE_BUTTON_SELECTOR, /Price displayed/);
  assert.ok(PRICE_MODE_CLOSE_LABELS.cancel.includes("Cancel"));
  assert.ok(PRICE_MODE_CLOSE_LABELS.apply.includes("Done"));
  assert.equal(TOTAL_PER_NIGHT_MODE, "displayNightlyFullPrice");
});

test("room-offers: hasil kompilasi esbuild (keepNames: true) bebas __name di seluruh callback browser page.evaluate/waitForFunction", () => {
  const sourcePath = path.resolve(process.cwd(), "src/lib/market/room-offers.ts");
  const { code } = transformSync(readFileSync(sourcePath, "utf8"), {
    loader: "ts",
    format: "cjs",
    keepNames: true,
    target: "node20",
  });
  const callRe = /\bpage\.(?:waitForFunction|evaluate|\$\$eval)\s*\(/g;
  const violations: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = callRe.exec(code)) !== null) {
    let depth = 1;
    let i = match.index + match[0].length;
    while (i < code.length && depth > 0) {
      const ch = code[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      i++;
    }
    const callBody = code.slice(match.index, i);
    if (/__name\s*\(/.test(callBody)) {
      violations.push(callBody.slice(0, 220).replace(/\s+/g, " "));
    }
  }
  assert.deepEqual(
    violations,
    [],
    `callback browser tidak boleh mengandung __name() setelah kompilasi tsx/esbuild: ${violations.join(" | ")}`,
  );
});

test("room-offers: buildRoomRateData mengumpulkan .rooms dari extraNights dengan checkIn asli, deduplikasi termurah, dan catat contact_property", () => {
  const dates = {
    weekday: { checkin: "2026-12-01" },
    weekend: { checkin: "2026-12-05" },
  };
  const stayNights = [
    { checkin: "2026-12-01" },
    { checkin: "2026-12-02" },
    { checkin: "2026-12-03" },
    { checkin: "2026-12-04" },
    { checkin: "2026-12-05" },
  ];
  const crawls: HotelCrawl[] = [
    {
      hotelId: "sanghyang",
      weekday: {
        url: "https://www.google.com/travel/hotels/entity/sanghyang/prices",
        offers: [{ provider: "Booking.com", price: 420_000 }],
        rooms: [
          { provider: "Booking.com", room: "Sanghyang Deluxe", detail: "Room only", price: 420_000 },
          { provider: "Booking.com", room: "Sanghyang Deluxe", detail: "Breakfast included", price: 520_000 },
        ],
      },
      weekend: {
        url: "https://www.google.com/travel/hotels/entity/sanghyang/prices",
        offers: [{ provider: "Agoda", price: 890_000 }],
        rooms: [{ provider: "Agoda", room: "Sanghyang Deluxe", detail: "Breakfast included", price: 890_000 }],
      },
      nights: [],
    },
    {
      hotelId: "aston_anyer",
      weekday: {
        url: "https://www.google.com/travel/hotels/entity/aston/prices",
        offers: [{ provider: "Agoda", price: 1_250_000 }],
        rooms: [{ provider: "Agoda", room: "Superior", detail: "Room only", price: 1_250_000 }],
      },
      weekend: {
        url: "https://www.google.com/travel/hotels/entity/aston/prices",
        offers: [{ provider: "Agoda", price: 1_850_000 }],
        rooms: [{ provider: "Agoda", room: "Superior", detail: "Breakfast included", price: 1_850_000 }],
      },
      nights: [
        {
          checkin: "2026-12-02",
          offers: [{ provider: "Agoda", price: 1_200_000 }],
          rooms: [
            { provider: "Booking.com", room: "Deluxe Premier", detail: "Room only", price: 1_500_000 },
            { provider: "Booking.com", room: "Aquavillas", detail: "Breakfast included", price: 4_200_000 },
          ],
        },
        {
          checkin: "2026-12-03",
          offers: [{ provider: "Agoda", price: 1_180_000 }],
          rooms: [
            { provider: "Booking.com", room: "Deluxe Premier", detail: "Room only", price: 1_350_000 },
          ],
        },
        {
          checkin: "2026-12-04", // Jumat = weekend
          offers: [{ provider: "Hotels.com", price: 1_900_000 }],
          rooms: [
            { provider: "Hotels.com", room: "Honeymoon Villa", detail: "Breakfast included", price: 6_500_000 },
          ],
        },
      ],
    },
    {
      hotelId: "my_pisita_anyer",
      weekday: null,
      weekend: null,
      nights: [],
      unavailableStatus: "contact_property",
      unavailableReason: "My Pisita Anyer Resort tidak mempublikasikan tarif OTA di Google Travel (hubungi properti)",
    },
  ];

  const data = buildRoomRateData(crawls, dates, new Date("2026-11-30T05:00:00Z"), stayNights);

  // Sanghyang tetap menjaga varian dengan & tanpa sarapan untuk kamar + penyedia + hari yang sama
  const shDeluxe = data.evidence.filter((e) => e.hotelId === "sanghyang" && e.stay === "weekday" && e.roomType === "Sanghyang Deluxe");
  assert.equal(shDeluxe.length, 2, "varian dengan dan tanpa sarapan sama-sama dipertahankan");

  // Aston mendapat Deluxe Premier (termurah Rp 1.350.000 dari 2026-12-03, bukan Rp 1.500.000), Aquavillas, dan Honeymoon Villa (weekend 2026-12-04)
  const astonDp = data.evidence.filter((e) => e.hotelId === "aston_anyer" && e.roomType === "Deluxe Premier");
  assert.equal(astonDp.length, 1, "Deluxe Premier terdeduplikasi ke satu penawaran termurah per (room, provider, stay, breakfast)");
  assert.equal(astonDp[0].price, 1_350_000);
  assert.equal(astonDp[0].checkIn, "2026-12-03");
  assert.equal(astonDp[0].stay, "weekday");

  const astonAqua = data.evidence.find((e) => e.hotelId === "aston_anyer" && e.roomType === "Aquavillas");
  assert.ok(astonAqua);
  assert.equal(astonAqua.checkIn, "2026-12-02");
  assert.equal(astonAqua.stay, "weekday");

  const astonHv = data.evidence.find((e) => e.hotelId === "aston_anyer" && e.roomType === "Honeymoon Villa");
  assert.ok(astonHv);
  assert.equal(astonHv.checkIn, "2026-12-04");
  assert.equal(astonHv.stay, "weekend");

  // My Pisita tercatat jujur di unavailableHotels
  const pisitaUnavail = data.unavailableHotels.find((u) => u.hotelId === "my_pisita_anyer");
  assert.ok(pisitaUnavail);
  assert.equal(pisitaUnavail.status, "contact_property");
  assert.match(pisitaUnavail.reason, /Google Travel|hubungi properti/i);
});

test("competitor-official-rates: mengurai Jayakarta Group (Marbella & Jayakarta) dengan membuang tarif member/min-stay > 1", () => {
  const samplePayload = {
    currency: "IDR",
    tax: "Include",
    param: { checkin: "2026-12-01", checkout: "2026-12-02", id: "MPCA", adults: 2 },
    room: [
      {
        room_id: "STOO",
        name: "STUDIO ROOM",
        room_av: "available",
        available_room: 8,
        offers: [
          {
            offers_id: "MEM1",
            rate_plan_id: "MEM",
            name: "Member Exclusive",
            price: 399_000,
            end_price: 399_000,
            tax: 0,
            service_charge: 0,
            breakfast: 0,
            available_room: 8,
            has_discount_member: true,
            minimum_stays: 1,
            details: [{ date_stay: "2026-12-01", breakfast: 0, room_tax_services: "Include" }],
          },
          {
            offers_id: "ROO",
            rate_plan_id: "ROO",
            name: "Room Only",
            price: 445_500,
            end_price: 445_500,
            tax: 0,
            service_charge: 0,
            breakfast: 0,
            available_room: 8,
            has_discount_member: false,
            minimum_stays: 1,
            details: [{ date_stay: "2026-12-01", breakfast: 0, room_tax_services: "Include" }],
          },
          {
            offers_id: "BAR",
            rate_plan_id: "BAR",
            name: "Bed & Breakfast",
            price: 544_500,
            end_price: 544_500,
            tax: 0,
            service_charge: 0,
            breakfast: 1,
            available_room: 8,
            has_discount_member: false,
            minimum_stays: 1,
            details: [{ date_stay: "2026-12-01", breakfast: 1, room_tax_services: "Include" }],
          },
          {
            offers_id: "LONG",
            rate_plan_id: "LONG",
            name: "3D2N Deal",
            price: 400_000,
            end_price: 400_000,
            tax: 0,
            service_charge: 0,
            breakfast: 1,
            available_room: 8,
            has_discount_member: false,
            minimum_stays: 2,
            details: [{ date_stay: "2026-12-01", breakfast: 1, room_tax_services: "Include" }],
          },
        ],
      },
      {
        room_id: "MAST",
        name: "MASTER SUITE",
        room_av: "unavailable",
        available_room: 0,
        offers: [],
      },
      {
        room_id: "PSSS",
        name: "PRESIDENTIAL SUITE",
        room_av: "available",
        available_room: 1,
        offers: [
          {
            offers_id: "BAR",
            rate_plan_id: "BAR",
            name: "Bed & Breakfast",
            price: 2_772_000,
            end_price: 2_772_000,
            tax: 0,
            service_charge: 0,
            breakfast: 1,
            available_room: 1,
            has_discount_member: false,
            minimum_stays: 1,
            details: [{ date_stay: "2026-12-01", breakfast: 1, room_tax_services: "Include" }],
          },
        ],
      },
    ],
  };

  const parsed = parseJayakartaRoomOffers(samplePayload, {
    hotelCode: "MPCA",
    checkIn: "2026-12-01",
    checkOut: "2026-12-02",
    sourceUrl: "https://booking.jayakartahotelsresorts.com/en/offers?hotel=MPCA&checkin=2026-12-01&checkout=2026-12-02&adults=2",
  });
  const studio = parsed.offers.find((o) => o.engineRoomName === "STUDIO ROOM");
  assert.ok(studio);
  assert.equal(studio.price, 445_500, "tarif member dan min-stay 2 malam diabaikan");
  assert.equal(studio.breakfastIncluded, false);
  assert.equal(studio.ratePlan, "Room Only");
  assert.equal(studio.roomsLeft, 8);

  const pres = parsed.offers.find((o) => o.engineRoomName === "PRESIDENTIAL SUITE");
  assert.ok(pres);
  assert.equal(pres.price, 2_772_000);
  assert.equal(pres.breakfastIncluded, true);

  const master = parsed.unavailable.find((u) => u.engineRoomName === "MASTER SUITE");
  assert.ok(master);
  assert.match(master.reason, /habis|tidak tersedia/i);
});

test("competitor-official-rates: mengurai Club Bali index cards dan Grand Total billing summary (termasuk diskon & pajak)", () => {
  const indexHtml = `
    <div class="center external cycle-thumbnail adv-custom-pager">
      <font style="color:#00618f">Studio Standard</font>
      <div itemprop="description">IDR. 650,000</div>
      <button onclick="document.getElementById('unitpilih').value='S';document.DateSelect.action='booking_package.asp';document.DateSelect.submit();">Select</button>
    </div>
    <div class="center external cycle-thumbnail adv-custom-pager">
      <font style="color:#00618f">One Bedroom Standard</font>
      <div itemprop="description">FULLY BOOK</div>
      <button onclick="document.getElementById('unitpilih').value='1';">Select</button>
    </div>
  `;
  const cards = parseClubBaliIndexCards(indexHtml);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0], { roomName: "Studio Standard", unitCode: "S", basePrice: 650_000, available: true });
  assert.deepEqual(cards[1], { roomName: "One Bedroom Standard", unitCode: "1", basePrice: null, available: false });

  const pkgText = `
    PACKAGE INCLUDE
    BreakFast
    IDR 90,000/pax, per night
    BILLING SUMMARY
    1 December, 2026 - 2 December, 2026
    1 night.
    Studio Standard
    IDR. 650,000
    Subtotal
    IDR 650,000
    Discount 10%
    IDR 65,000
    Tax & Service
    IDR 122,850
    Grand Total
    IDR 707,850
  `;
  const summary = parseClubBaliPackageSummary(pkgText, "2026-12-01", "2026-12-02");
  assert.equal(summary.grandTotal, 707_850);
  assert.equal(summary.breakfastIncluded, false);
  assert.equal(summary.discountLabel, "Discount 10%");
});

test("competitor-official-rates: skema multi-engine + unavailable + mergePreservingHealthyOfficialRates tidak menimpa data sehat", () => {
  const marbellaCatalog = getHotelRoomTypes("marbella")!.roomTypes.map((r) => r.name);
  const hawaiiCatalog = getHotelRoomTypes("hawaii_anyer")!.roomTypes.map((r) => r.name);

  const healthyReads: CompetitorMultiEngineRead[] = [
    {
      hotelId: "marbella",
      engine: "jayakarta-booking",
      sourceLabel: JAYAKARTA_ENGINE_LABEL,
      bookUrl: "https://booking.jayakartahotelsresorts.com/en/offers?hotel=MPCA",
      catalogRooms: marbellaCatalog,
      aliases: { "PRESIDENTIAL SUITE": "Four Bedroom Suite" },
      stays: {
        weekday: {
          offers: [
            {
              engineRoomName: "STUDIO ROOM",
              price: 445_500,
              breakfastIncluded: false,
              ratePlan: "Room Only",
              ratePlanId: "ROO",
              roomsLeft: 8,
              sourceUrl: "https://booking.jayakartahotelsresorts.com/en/offers?hotel=MPCA&checkin=2026-12-01&checkout=2026-12-02&adults=2",
            },
          ],
          unavailable: [{ engineRoomName: "MASTER SUITE", reason: "Kamar habis untuk check-in 2026-12-01" }],
        },
        weekend: {
          offers: [
            {
              engineRoomName: "STUDIO ROOM",
              price: 552_420,
              breakfastIncluded: false,
              ratePlan: "Room Only",
              ratePlanId: "ROO",
              roomsLeft: 5,
              sourceUrl: "https://booking.jayakartahotelsresorts.com/en/offers?hotel=MPCA&checkin=2026-12-05&checkout=2026-12-06&adults=2",
            },
          ],
          unavailable: [{ engineRoomName: "MASTER SUITE", reason: "Kamar habis untuk check-in 2026-12-05" }],
        },
      },
    },
    {
      hotelId: "hawaii_anyer",
      engine: "clubbali-bookengine",
      sourceLabel: CLUBBALI_ENGINE_LABEL,
      bookUrl: "https://clubbali.co.id/bookengine/index.asp?HWA",
      catalogRooms: hawaiiCatalog,
      stays: {
        weekday: {
          offers: [
            {
              engineRoomName: "Studio Standard",
              price: 707_850,
              breakfastIncluded: false,
              ratePlan: "Room Only (incl. pajak & layanan)",
              ratePlanId: "S",
              roomsLeft: null,
              sourceUrl: "https://clubbali.co.id/bookengine/index.asp?HWA",
            },
          ],
          unavailable: [],
        },
        weekend: {
          offers: [
            {
              engineRoomName: "Studio Standard",
              price: 707_850,
              breakfastIncluded: false,
              ratePlan: "Room Only (incl. pajak & layanan)",
              ratePlanId: "S",
              roomsLeft: null,
              sourceUrl: "https://clubbali.co.id/bookengine/index.asp?HWA",
            },
          ],
          unavailable: [],
        },
      },
    },
    {
      hotelId: "my_pisita_anyer",
      engine: "unavailable",
      sourceLabel: "Situs resmi pisitahotelanyer.com",
      bookUrl: "https://pisitahotelanyer.com/",
      catalogRooms: getHotelRoomTypes("my_pisita_anyer")!.roomTypes.map((r) => r.name),
      unavailableReason: "Reservasi situs resmi hanya via WhatsApp; tidak ada booking engine publik",
      otaUnavailableReason: "Properti tidak mempublikasikan tarif OTA di Google Travel (hubungi properti langsung)",
    },
    {
      hotelId: "aston_anyer",
      engine: "unavailable",
      sourceLabel: "Situs resmi Aston Anyer",
      bookUrl: "https://www.astonhotelsinternational.com/en/hotel/view/3/aston-anyer-beach-hotel",
      catalogRooms: getHotelRoomTypes("aston_anyer")!.roomTypes.map((r) => r.name),
      unavailableReason: "Booking engine situs resmi melarang pembacaan tarif otomatis",
    },
  ];

  const prev = parseCompetitorOfficialRatesFile(
    buildCompetitorOfficialRatesFile({
      observedAt: "2026-11-30T04:00:00.000Z",
      checkInWeekday: "2026-12-01",
      checkInWeekend: "2026-12-05",
      datesFrom: "lib/market/resort-room-rates.data.json (uji)",
      adults: 2,
      hotels: healthyReads,
      now: new Date("2026-11-30T04:00:00.000Z"),
    }),
  );

  assert.equal(competitorOfficialRoomRatesOf(prev, "marbella")[0].weekdayPrice, 445_500);
  assert.equal(competitorOfficialRoomRatesOf(prev, "hawaii_anyer")[0].weekdayPrice, 707_850);
  assert.match(competitorOfficialUnavailableReasonOf(prev, "my_pisita_anyer") ?? "", /WhatsApp/);
  assert.match(competitorOtaUnavailableReasonOf(prev, "my_pisita_anyer") ?? "", /Google Travel/);
  assert.match(competitorOfficialUnavailableReasonOf(prev, "aston_anyer") ?? "", /melarang pembacaan/);
  assert.equal(competitorOfficialUnavailableReasonOf(prev, "marbella"), null);

  // Simulasi run berikutnya pada tanggal yang sama: Marbella weekend kena galat jaringan sementara, Hawaii gagal total.
  const marbellaHealthy = healthyReads[0] as CompetitorParsedEngineRead;
  const hawaiiHealthy = healthyReads[1] as CompetitorParsedEngineRead;
  const degradedReads: CompetitorMultiEngineRead[] = [
    {
      ...marbellaHealthy,
      stays: {
        weekday: marbellaHealthy.stays.weekday,
        weekend: { error: "Navigation timeout 45000ms" },
      },
    },
    {
      ...hawaiiHealthy,
      stays: {
        weekday: { error: "net::ERR_CONNECTION_TIMED_OUT" },
        weekend: { error: "net::ERR_CONNECTION_TIMED_OUT" },
      },
    },
    healthyReads[2],
    healthyReads[3],
  ];

  const nextBroken = parseCompetitorOfficialRatesFile(
    buildCompetitorOfficialRatesFile({
      observedAt: "2026-11-30T06:00:00.000Z",
      checkInWeekday: "2026-12-01",
      checkInWeekend: "2026-12-05",
      datesFrom: "lib/market/resort-room-rates.data.json (uji)",
      adults: 2,
      hotels: degradedReads,
      now: new Date("2026-11-30T06:00:00.000Z"),
    }),
  );

  const merged = mergePreservingHealthyOfficialRates(nextBroken, prev);
  const validMerged = parseCompetitorOfficialRatesFile(merged.file);
  assert.ok(merged.preserved.length >= 2, "kedua hotel yang kena galat sementara dipertahankan dari data sehat");
  assert.equal(competitorOfficialRoomRatesOf(validMerged, "marbella")[0].weekendPrice, 552_420, "weekend Marbella sehat tidak tertimpa galat jaringan");
  assert.equal(competitorOfficialRoomRatesOf(validMerged, "hawaii_anyer")[0].weekdayPrice, 707_850, "Hawaii sehat tidak tertimpa galat jaringan");
});

test("competitor-matrix: filterFreshResortSnapshots mempertahankan snapshot per-kamar <=7 hari walau ada crawl baru, dan membuang Market rate lama", () => {
  const snaps: MatrixPriceSnapshot[] = [
    {
      competitorId: "aston",
      roomName: "Deluxe Premier",
      packageName: "Termasuk sarapan",
      price: 1_450_000,
      checkIn: new Date("2026-12-02T00:00:00.000Z"),
      source: "Booking.com",
      sourceUrl: "https://www.google.com/travel/hotels",
      observedAt: new Date("2026-11-26T04:00:00.000Z"), // 4 hari sebelum crawlDate 2026-11-30 -> SEGAR!
    },
    {
      competitorId: "aston",
      roomName: "Aquavillas",
      packageName: "Termasuk sarapan",
      price: 4_100_000,
      checkIn: new Date("2026-12-02T00:00:00.000Z"),
      source: "Booking.com",
      sourceUrl: "https://www.google.com/travel/hotels",
      observedAt: new Date("2026-11-20T04:00:00.000Z"), // 10 hari sebelum crawlDate -> BASI!
    },
    {
      competitorId: "aston",
      roomName: "Market rate",
      packageName: "Google Hotels · Total per malam",
      price: 1_199_000,
      checkIn: new Date("2026-12-02T00:00:00.000Z"),
      source: "Google Hotels",
      sourceUrl: "https://www.google.com/travel/hotels",
      observedAt: new Date("2026-11-28T04:00:00.000Z"), // Market rate lama -> DIBUANG!
    },
    {
      competitorId: "aston",
      roomName: "Market rate",
      packageName: "Google Hotels · Total per malam",
      price: 1_210_000,
      checkIn: new Date("2026-12-02T00:00:00.000Z"),
      source: "Google Hotels",
      sourceUrl: "https://www.google.com/travel/hotels",
      observedAt: new Date("2026-11-30T04:00:00.000Z"), // Market rate hari ini -> DIPERTAHANKAN!
    },
  ];

  const kept = filterFreshResortSnapshots(snaps, {
    usesCrawlEvidence: true,
    crawlDate: "2026-11-30",
    firstCheckIn: "2026-12-01",
    lastCheckIn: "2026-12-14",
  });

  assert.equal(kept.length, 2);
  assert.ok(kept.some((s) => s.roomName === "Deluxe Premier" && s.price === 1_450_000), "snapshot per kamar <=7 hari dipertahankan");
  assert.ok(kept.some((s) => s.roomName === "Market rate" && s.price === 1_210_000), "Market rate hari ini dipertahankan");
  assert.ok(!kept.some((s) => s.roomName === "Aquavillas"), "snapshot per kamar >7 hari dibuang");
  assert.ok(!kept.some((s) => s.price === 1_199_000), "Market rate lama dibuang");
});

test("competitor-matrix: buildHotelRoomSubRows memakai ev.checkIn asli dari extraNights dan meneruskan officialUnavailableReason + otaUnavailableReason", () => {
  const pisita = getHotelRoomTypes("my_pisita_anyer")!;
  const rows = buildHotelRoomSubRows({
    roomTypes: pisita.roomTypes,
    evidence: [],
    evidenceCheckIn: { weekday: "2026-12-01", weekend: "2026-12-05" },
    snapshots: [],
    propertyRange: null,
    officialObservedLimit: null,
    officialRates: [],
    officialUnavailableReason: "Reservasi situs resmi hanya via WhatsApp; tidak ada booking engine publik",
    otaUnavailableReason: "Properti tidak mempublikasikan tarif OTA di Google Travel (hubungi properti langsung)",
    crawlDate: "2026-11-30",
    ratesObservedAt: "2026-11-30",
    windowFirstCheckIn: "2026-12-01",
    windowLastCheckIn: "2026-12-14",
    entityBaseUrl: null,
    websiteUrl: "https://pisitahotelanyer.com/",
    mapsUrl: null,
  });

  assert.equal(rows.length, 6);
  for (const rt of rows) {
    assert.match(rt.officialUnavailableReason ?? "", /WhatsApp/);
    assert.match(rt.otaUnavailableReason ?? "", /Google Travel/);
  }

  const aston = getHotelRoomTypes("aston_anyer")!;
  const astonRows = buildHotelRoomSubRows({
    roomTypes: aston.roomTypes,
    evidence: [
      {
        hotelId: "aston_anyer",
        stay: "weekday",
        provider: "Booking.com",
        roomType: "Deluxe Premier",
        kind: "standard",
        price: 1_350_000,
        breakfast: false,
        checkIn: "2026-12-03",
      },
    ],
    evidenceCheckIn: { weekday: "2026-12-01", weekend: "2026-12-05" },
    snapshots: [],
    propertyRange: null,
    officialObservedLimit: null,
    officialRates: [],
    officialUnavailableReason: "Booking engine situs resmi melarang pembacaan tarif otomatis",
    otaUnavailableReason: null,
    crawlDate: "2026-11-30",
    ratesObservedAt: "2026-11-30",
    windowFirstCheckIn: "2026-12-01",
    windowLastCheckIn: "2026-12-14",
    entityBaseUrl: null,
    websiteUrl: null,
    mapsUrl: null,
  });
  const dp = astonRows.find((r) => r.name === "Deluxe Premier");
  assert.ok(dp?.otaLowest);
  assert.equal(dp.otaLowest.weekdayPrice, 1_350_000);
  assert.equal(dp.otaLowest.weekdayCheckIn, "2026-12-03", "check-in asli dari extraNights dipertahankan");
  assert.match(dp.officialUnavailableReason ?? "", /melarang pembacaan/);
});
