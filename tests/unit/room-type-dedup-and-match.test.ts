/**
 * Tes regresi untuk pencocokan tipe kamar (Studio vs eksplisit Bedroom), deduplikasi conflictNote,
 * penyaringan heading kamar bogus, deteksi fakta kotor pada penyegaran dinamis, dan ketahanan jaringan robots.txt.
 *
 * Jalankan:
 * python3 .agents/scripts/resource_guard.py --profile light -- node --env-file-if-exists=.env.development.local node_modules/tsx/dist/cli.mjs --test tests/unit/room-type-dedup-and-match.test.ts
 */
import assert from "node:assert/strict";
import { getDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import test from "node:test";
import {
  dedupeRoomConflictNote,
  getHotelRoomTypes,
  HOTEL_ROOM_TYPES,
  isBogusRoomTypeName,
  mergeRoomTypeLayers,
  parseStoredRoomType,
  resolveRoomTypeSpec,
  type HotelRoomTypeSpec,
} from "../../src/lib/market/hotel-room-types";
import { isCrawlAllowed } from "../../src/lib/market/official-pages";
import {
  mergeOfficialAndOtaRoomTypes,
  parseVerifiedRoomTypes,
  refreshDynamicRoomTypes,
  storedRoomFactNeedsCleanup,
} from "../../src/lib/market/refresh-room-types";
import { bestMatchingRoomIndex } from "../../src/lib/market/room-name-match";

const hawaii = getHotelRoomTypes("hawaii_anyer")!;
const marbella = getHotelRoomTypes("marbella")!;
const mambruk = getHotelRoomTypes("mambruk")!;
const jayakarta = getHotelRoomTypes("jayakarta")!;
const nemuru = getHotelRoomTypes("nemuru_palazo")!;

test("bestMatchingRoomIndex membedakan Studio vs eksplisit One/1 Bedroom dan tetap cocok untuk kasus sah", () => {
  const onlyStudios = hawaii.roomTypes.filter((rt) => /studio/i.test(rt.name));
  assert.equal(onlyStudios.length, 2);

  // One/1 Bedroom tidak boleh pernah menempel ke Studio (termasuk nama gabungan tiket.com "1-Bedroom ... - Standard Studio").
  assert.equal(bestMatchingRoomIndex("One Bedroom Standard", onlyStudios), -1);
  assert.equal(bestMatchingRoomIndex("One Bedroom Deluxe", onlyStudios), -1);
  assert.equal(bestMatchingRoomIndex("1 Bedroom Deluxe", onlyStudios), -1);
  assert.equal(bestMatchingRoomIndex("1-Bedroom Standard - Standard Studio", onlyStudios), -1);
  assert.equal(bestMatchingRoomIndex("1-Bedroom Deluxe - Presidential Suite with View", onlyStudios), -1);
  assert.equal(bestMatchingRoomIndex("1BR Deluxe", onlyStudios), -1);

  // Sebaliknya, Studio tidak boleh menempel ke daftar yang hanya berisi One/Two Bedroom.
  const onlyExplicitBedrooms = hawaii.roomTypes.filter((rt) => /bedroom/i.test(rt.name));
  assert.equal(bestMatchingRoomIndex("Studio Standard", onlyExplicitBedrooms), -1);
  assert.equal(bestMatchingRoomIndex("Studio Deluxe", onlyExplicitBedrooms), -1);
  assert.equal(bestMatchingRoomIndex("Standard Studio", onlyExplicitBedrooms), -1);

  // Dengan katalog lengkap Hawaii (7 kamar), masing-masing masuk ke baris yang tepat.
  const nameAt = (ev: string) => {
    const idx = bestMatchingRoomIndex(ev, hawaii.roomTypes);
    return idx >= 0 ? hawaii.roomTypes[idx].name : null;
  };
  assert.equal(nameAt("1-Bedroom Standard - Standard Studio"), "One Bedroom Standard");
  assert.equal(nameAt("1-Bedroom Deluxe - Standard Studio"), "One Bedroom Deluxe");
  assert.equal(nameAt("1 Bedroom Deluxe"), "One Bedroom Deluxe");
  assert.equal(nameAt("1BR Deluxe"), "One Bedroom Deluxe");
  assert.equal(nameAt("Studio Deluxe Room"), "Studio Deluxe");
  assert.equal(nameAt("Standard Studio"), "Studio Standard");
  assert.equal(nameAt("2 Bedroom Standard"), "Two Bedroom Standard");

  // Kasus valid lama lintas hotel tetap utuh.
  assert.equal(marbella.roomTypes[bestMatchingRoomIndex("Studio", marbella.roomTypes)]?.name, "Studio Room");
  assert.equal(mambruk.roomTypes[bestMatchingRoomIndex("Two-Bedroom Villa", mambruk.roomTypes)]?.name, "Villa");
  assert.equal(jayakarta.roomTypes[bestMatchingRoomIndex("Suite", jayakarta.roomTypes)]?.name, "Boutique Suite");
  assert.equal(
    nemuru.roomTypes[bestMatchingRoomIndex("TOWN HOUSE ONE BEDROOM", nemuru.roomTypes)]?.name,
    "Town House 1 Bed Room - King Bed",
  );
  assert.equal(
    nemuru.roomTypes[
      bestMatchingRoomIndex("2-Bedroom Townhouse Villa - 1-Bedroom Town House Villa", nemuru.roomTypes)
    ]?.name,
    "Town House 2 Bed Room - King Bed",
  );
});

test("dedupeRoomConflictNote membuang pengulangan kalimat/klausul identik, mempertahankan tanda baca URL/kurung, dan idempoten", () => {
  // Reproduksi persis catatan tercemar 4x dari DB Marbella Deluxe Suite.
  const marbellaDup = [
    'Dipakai data situs resmi (nama di tiket.com "Double or Twin Deluxe Suite with Garden View - Double or Twin Studio with Garden View" vs resmi "Deluxe Suite").',
    'Dipakai data situs resmi (nama di tiket.com "Double or Twin Deluxe Suite with Garden View - Double or Twin Studio with Garden View" vs resmi "Deluxe Suite").',
    'Dipakai data situs resmi (nama di tiket.com "Double or Twin Deluxe Suite with Garden View - Double or Twin Studio with Garden View" vs resmi "Deluxe Suite").',
    'Dipakai data situs resmi (nama di tiket.com "Double or Twin Deluxe Suite with Garden View - Double or Twin Studio with Garden View" vs resmi "Deluxe Suite").',
  ].join(" ");
  const marbellaClean = dedupeRoomConflictNote(marbellaDup);
  assert.equal(
    marbellaClean,
    'Dipakai data situs resmi (nama di tiket.com "Double or Twin Deluxe Suite with Garden View - Double or Twin Studio with Garden View" vs resmi "Deluxe Suite").',
  );
  assert.equal(dedupeRoomConflictNote(marbellaClean), marbellaClean);

  // Reproduksi catatan tercemar 10x dari DB Hawaii Studio Deluxe (memuat duplikasi + salah tempel 1BR ke Studio).
  const hawaiiStudioDeluxeDup =
    'Dipakai data situs resmi (nama di Agoda "Studio Deluxe Room" vs resmi "Studio Deluxe"). ' +
    'Dipakai data situs resmi (nama di Agoda "1 Bedroom Deluxe" vs resmi "Studio Deluxe"). ' +
    'Dipakai data situs resmi (nama di tiket.com "1-Bedroom Deluxe - Standard Studio" vs resmi "Studio Deluxe"). ' +
    'Dipakai data situs resmi (nama di Agoda "Studio Deluxe Room" vs resmi "Studio Deluxe"). ' +
    'Dipakai data situs resmi (nama di Agoda "1 Bedroom Deluxe" vs resmi "Studio Deluxe").';
  assert.equal(
    dedupeRoomConflictNote(hawaiiStudioDeluxeDup),
    'Dipakai data situs resmi (nama di Agoda "Studio Deluxe Room" vs resmi "Studio Deluxe").',
  );

  // Reproduksi catatan Mambruk Superior (4 variasi sah digabung satu kalimat tanpa mengulang awalan).
  const mambrukDup =
    'Dipakai data situs resmi (nama di Hotels.com "Superior Twin" vs resmi "Superior"). ' +
    'Dipakai data situs resmi (nama di Hotels.com "Superior Double" vs resmi "Superior"). ' +
    'Dipakai data situs resmi (nama di Hotels.com "Superior Twin" vs resmi "Superior"). ' +
    'Dipakai data situs resmi (nama di Booking.com "Superior Room" vs resmi "Superior").';
  const mambrukClean = dedupeRoomConflictNote(mambrukDup);
  assert.equal(
    mambrukClean,
    'Dipakai data situs resmi (nama di Hotels.com "Superior Twin" vs resmi "Superior"; nama di Hotels.com "Superior Double" vs resmi "Superior"; nama di Booking.com "Superior Room" vs resmi "Superior").',
  );
  assert.equal(dedupeRoomConflictNote(mambrukClean), mambrukClean);

  // Kalimat prosa dengan URL, koma desimal, tanda kurung bersarang, dan titik dalam kutipan nama kamar tetap utuh.
  const nestedNote =
    "OTA umumnya menggabungkan studio di ~29 m²; dipakai luas resmi 22,5 m² dari hawaiiresortanyer.com/room/studio-standard/. " +
    'Dipakai data situs resmi (Smart TV di Booking.com (Ada) vs resmi (Tidak); nama di Agoda "1 Bedroom Town House Villa." vs resmi "Town House 1 Bed Room - King Bed"). ' +
    "Dipakai data situs resmi (Smart TV di Booking.com (Ada) vs resmi (Tidak)).";
  const nestedClean = dedupeRoomConflictNote(nestedNote);
  assert.equal(
    nestedClean,
    "OTA umumnya menggabungkan studio di ~29 m²; dipakai luas resmi 22,5 m² dari hawaiiresortanyer.com/room/studio-standard/. " +
      'Dipakai data situs resmi (Smart TV di Booking.com (Ada) vs resmi (Tidak); nama di Agoda "1 Bedroom Town House Villa." vs resmi "Town House 1 Bed Room - King Bed").',
  );

  assert.equal(dedupeRoomConflictNote(null), null);
  assert.equal(dedupeRoomConflictNote("   "), null);
});

test("resolveRoomTypeSpec dan parseStoredRoomType menjaga conflictNote bebas duplikasi dan mergeRoomTypeLayers tidak menelan One Bedroom Hawaii", () => {
  const official: Partial<HotelRoomTypeSpec> = {
    name: "Deluxe Suite",
    category: "suite",
    bedrooms: 1,
    areaSqm: 56,
    sourcePriority: "official",
    sourceLabel: "Situs resmi marbellaplaceanyer.com",
    sourceUrl: "https://marbellaplaceanyer.com/room/deluxe-suite/",
    observedAt: "2026-11-30",
    conflictNote: null,
  };
  const ota: Partial<HotelRoomTypeSpec> = {
    name: "Double or Twin Deluxe Suite with Garden View",
    weekdayPrice: 643500,
    sourcePriority: "ota",
    sourceLabel: "tiket.com",
    sourceUrl: "https://www.google.com/travel/hotels",
    observedAt: "2026-11-30",
  };

  let current = resolveRoomTypeSpec(official, ota);
  const firstNote = current.conflictNote;
  assert.ok(firstNote && firstNote.includes("tiket.com"));
  for (let i = 0; i < 5; i++) {
    current = resolveRoomTypeSpec(current, ota);
  }
  assert.equal(current.conflictNote, firstNote, "pemanggilan berulang resolveRoomTypeSpec tidak boleh menggandakan conflictNote");

  // parseStoredRoomType membersihkan catatan 10x duplikat langsung saat dibaca dari DB lama dan membuang heading bogus.
  const legacyRoom = parseStoredRoomType(
    {
      name: "Studio Deluxe",
      category: "standard",
      bedrooms: 1,
      areaSqm: 29.25,
      sourcePriority: "official",
      sourceLabel: "Situs resmi hawaiiresortanyer.com",
      sourceUrl: "https://hawaiiresortanyer.com/room/studio-deluxe/",
      observedAt: "2026-11-25",
      conflictNote:
        'Dipakai data situs resmi (nama di Agoda "Studio Deluxe Room" vs resmi "Studio Deluxe"). '.repeat(8),
    },
    "https://hawaiiresortanyer.com/",
    "2026-11-25",
  );
  assert.ok(legacyRoom);
  assert.equal(
    legacyRoom.conflictNote,
    'Dipakai data situs resmi (nama di Agoda "Studio Deluxe Room" vs resmi "Studio Deluxe").',
  );
  assert.equal(
    parseStoredRoomType(
      { name: "Room Suite", sourcePriority: "official", sourceUrl: "https://hawaiiresortanyer.com/suites/" },
      "https://hawaiiresortanyer.com/",
      "2026-11-25",
    ),
    null,
  );
  assert.equal(
    parseStoredRoomType(
      {
        name: "3 and 4 Bedrooms Garden Cottages",
        sourcePriority: "official",
        sourceUrl: "https://jayakartagroup.com/affiliated/view/9",
      },
      "https://jayakartagroup.com/affiliated/view/9",
      "2026-11-25",
    ),
    null,
  );

  // mergeRoomTypeLayers terhadap DB Hawaii yang hanya punya Studio tetap memulihkan One Bedroom Standard & Deluxe dari baseline.
  const freshOnlyStudio = hawaii.roomTypes.filter((rt) => /studio/i.test(rt.name));
  const merged = mergeRoomTypeLayers(hawaii.roomTypes, freshOnlyStudio);
  assert.equal(merged.length, 7);
  assert.ok(merged.some((rt) => rt.name === "One Bedroom Standard"));
  assert.ok(merged.some((rt) => rt.name === "One Bedroom Deluxe"));
});

test("parseVerifiedRoomTypes menyaring heading generik/gabungan bogus dan mergeOfficialAndOtaRoomTypes tidak salah tempel Studio vs 1BR", () => {
  assert.equal(isBogusRoomTypeName("Room Suite"), true);
  assert.equal(isBogusRoomTypeName("Rooms & Suites"), true);
  assert.equal(isBogusRoomTypeName("3 and 4 Bedrooms Garden Cottages"), true);
  assert.equal(isBogusRoomTypeName("2-3 Bedroom Villa"), true);
  assert.equal(isBogusRoomTypeName("3 dan 4 Kamar Tidur"), true);
  assert.equal(isBogusRoomTypeName("Suite"), false);
  assert.equal(isBogusRoomTypeName("Villa"), false);
  assert.equal(isBogusRoomTypeName("Studio Room"), false);
  assert.equal(isBogusRoomTypeName("One Bedroom Standard"), false);
  assert.equal(isBogusRoomTypeName("Presidential Suites"), false);

  const pageText = [
    "Room Suite - Explore our rooms and suites at Hawaii Anyer.",
    "3 and 4 Bedrooms Garden Cottages - Spacious family cottages near the beach.",
    "Studio Standard - 22.5 m² - 1 Queen Bed with sofa bed.",
    "One Bedroom Standard - 51.75 m² - Separate master bedroom and living area.",
  ].join("\n");

  const aiJson = JSON.stringify({
    roomTypes: [
      {
        name: "Room Suite",
        category: "suite",
        bedrooms: null,
        areaSqm: null,
        quote: "Room Suite - Explore our rooms and suites at Hawaii Anyer.",
      },
      {
        name: "3 and 4 Bedrooms Garden Cottages",
        category: "cottage",
        bedrooms: 3,
        areaSqm: null,
        quote: "3 and 4 Bedrooms Garden Cottages - Spacious family cottages near the beach.",
      },
      {
        name: "Studio Standard",
        category: "standard",
        bedrooms: 1,
        areaSqm: 22.5,
        quote: "Studio Standard - 22.5 m² - 1 Queen Bed with sofa bed.",
      },
      {
        name: "One Bedroom Standard",
        category: "suite",
        bedrooms: 1,
        areaSqm: 51.75,
        quote: "One Bedroom Standard - 51.75 m² - Separate master bedroom and living area.",
      },
    ],
  });

  const parsed = parseVerifiedRoomTypes(aiJson, pageText, "https://hawaiiresortanyer.com/suites/", "Situs resmi", "2026-11-30");
  assert.deepEqual(
    parsed.roomTypes.map((rt) => rt.name),
    ["Studio Standard", "One Bedroom Standard"],
  );
  assert.equal(parsed.rejected.length, 2);
  assert.deepEqual(
    parsed.rejected.map((r) => r.name),
    ["Room Suite", "3 and 4 Bedrooms Garden Cottages"],
  );

  // mergeOfficialAndOtaRoomTypes memasangkan "1-Bedroom Standard - Standard Studio" ke One Bedroom Standard, bukan Studio Standard.
  const merged = mergeOfficialAndOtaRoomTypes(parsed.roomTypes, [
    {
      name: "1-Bedroom Standard - Standard Studio",
      weekdayPrice: 950000,
      sourcePriority: "ota",
      sourceLabel: "tiket.com",
      sourceUrl: "https://www.google.com/travel/hotels",
      observedAt: "2026-11-30",
    },
  ]);
  const studio = merged.find((rt) => rt.name === "Studio Standard");
  const oneBr = merged.find((rt) => rt.name === "One Bedroom Standard");
  assert.equal(studio?.weekdayPrice, null);
  assert.equal(studio?.conflictNote, null);
  assert.equal(oneBr?.weekdayPrice, 950000);
});

test("refreshDynamicRoomTypes mendeteksi fakta kotor agar tidak dilewati sebagai segar dan bebas duplikasi lintas siklus", async () => {
  const pollutedValue = {
    hotelId: "hawaii_anyer",
    roomTypes: [
      {
        name: "Room Suite",
        category: "suite",
        sourcePriority: "official",
        sourceLabel: "Situs resmi",
        sourceUrl: "https://hawaiiresortanyer.com/suites/",
        observedAt: "2026-11-29",
        conflictNote: null,
      },
      {
        name: "Studio Deluxe",
        category: "standard",
        bedrooms: 1,
        areaSqm: 29.25,
        sourcePriority: "official",
        sourceLabel: "Situs resmi",
        sourceUrl: "https://hawaiiresortanyer.com/room/studio-deluxe/",
        observedAt: "2026-11-29",
        conflictNote:
          'Dipakai data situs resmi (nama di Agoda "Studio Deluxe Room" vs resmi "Studio Deluxe"). '.repeat(3).trim(),
      },
    ],
  };
  assert.equal(storedRoomFactNeedsCleanup(pollutedValue), true);

  const cleanValue = {
    hotelId: "hawaii_anyer",
    roomTypes: [
      {
        name: "Studio Deluxe",
        category: "standard",
        bedrooms: 1,
        areaSqm: 29.25,
        sourcePriority: "official",
        sourceLabel: "Situs resmi",
        sourceUrl: "https://hawaiiresortanyer.com/room/studio-deluxe/",
        observedAt: "2026-11-29",
        conflictNote: 'Dipakai data situs resmi (nama di Agoda "Studio Deluxe Room" vs resmi "Studio Deluxe").',
      },
    ],
  };
  assert.equal(storedRoomFactNeedsCleanup(cleanValue), false);

  const now = new Date("2026-11-30T12:00:00.000Z");
  let storedFact: { id: string; competitorId: string; observedAt: Date; version: number; sourceUrl: string; value: unknown } = {
    id: "fact-hw",
    competitorId: "comp-hw",
    // Baru 1 hari (< staleAfterDays=7), tetapi tercemar -> wajib diproses, tidak dilewati!
    observedAt: new Date("2026-11-29T12:00:00.000Z"),
    version: 5,
    sourceUrl: "https://hawaiiresortanyer.com/suites/",
    value: pollutedValue,
  };

  const client = {
    competitor: {
      findMany: async () => [
        {
          id: "comp-hw",
          name: "Hawaii Resort Family Suites Anyer",
          placeId: "hawaii_anyer",
          category: "resort",
          websiteUrl: "https://hawaiiresortanyer.com/",
        },
      ],
    },
    competitorFact: {
      findMany: async () => [storedFact],
      findUnique: async () => ({ id: storedFact.id, version: storedFact.version }),
      updateMany: async ({ data }: { data: { value: unknown; sourceUrl: string; observedAt: Date } }) => {
        storedFact = {
          ...storedFact,
          version: storedFact.version + 1,
          sourceUrl: data.sourceUrl,
          observedAt: data.observedAt,
          value: data.value,
        };
        return { count: 1 };
      },
      create: async () => {
        throw new Error("harus updateMany");
      },
    },
    competitorPriceSnapshot: {
      findMany: async () => [
        {
          competitorId: "comp-hw",
          roomName: "Studio Deluxe Room",
          price: 750000,
          checkIn: new Date("2026-12-01T00:00:00.000Z"),
          source: "Agoda",
          sourceUrl: "https://www.google.com/travel/hotels",
          observedAt: now,
        },
      ],
    },
  };

  const pageHtml = `<html><body><p>${"Studio Deluxe - 29.25 m² - Private balcony and sofa bed at Hawaii Resort Family Suites Anyer. ".repeat(3)}</p></body></html>`;
  const gen = async () =>
    JSON.stringify({
      roomTypes: [
        {
          name: "Studio Deluxe",
          category: "standard",
          bedrooms: 1,
          areaSqm: 29.25,
          areaLabel: "29,25 m²",
          quote: "Studio Deluxe - 29.25 m² - Private balcony and sofa bed at Hawaii Resort Family Suites Anyer.",
        },
      ],
    });

  // Putaran 1: tidak boleh dilewati sebagai segar karena fakta lama tercemar.
  const run1 = await refreshDynamicRoomTypes({
    staleAfterDays: 7,
    force: false,
    now,
    recordRun: false,
    client: client as never,
    checkRobots: async () => true,
    fetchPage: async (url) => ({ url, html: pageHtml }),
    generate: gen,
  });
  assert.equal(run1.freshSkipped, 0, "fakta dengan duplikasi/heading bogus tidak boleh dilewati sebagai segar");
  assert.equal(run1.updated, 1);

  const afterRun1 = (storedFact.value as { roomTypes: HotelRoomTypeSpec[] }).roomTypes;
  assert.equal(afterRun1.some((rt) => rt.name === "Room Suite"), false, "heading bogus lama wajib terbuang");
  const note1 = afterRun1.find((rt) => rt.name === "Studio Deluxe")?.conflictNote ?? null;
  assert.equal(note1, 'Dipakai data situs resmi (nama di Agoda "Studio Deluxe Room" vs resmi "Studio Deluxe").');

  // Putaran 2 (force: false): sekarang sudah bersih dan segar -> dilewati!
  const run2 = await refreshDynamicRoomTypes({
    staleAfterDays: 7,
    force: false,
    now,
    recordRun: false,
    client: client as never,
    checkRobots: async () => true,
    fetchPage: async (url) => ({ url, html: pageHtml }),
    generate: gen,
  });
  assert.equal(run2.freshSkipped, 1, "fakta yang sudah bersih dan baru wajib dilewati");

  // Putaran 3 (force: true): re-run paksa tidak menggandakan conflictNote lintas siklus.
  const run3 = await refreshDynamicRoomTypes({
    staleAfterDays: 7,
    force: true,
    now,
    recordRun: false,
    client: client as never,
    checkRobots: async () => true,
    fetchPage: async (url) => ({ url, html: pageHtml }),
    generate: gen,
  });
  assert.equal(run3.updated, 1);
  const afterRun3 = (storedFact.value as { roomTypes: HotelRoomTypeSpec[] }).roomTypes;
  assert.equal(afterRun3.find((rt) => rt.name === "Studio Deluxe")?.conflictNote, note1);
});

test("hotel-room-types.data.json bersih dari duplikasi catatan dan heading bogus untuk Hawaii dan Jayakarta", () => {
  for (const hotel of HOTEL_ROOM_TYPES) {
    for (const rt of hotel.roomTypes) {
      assert.equal(isBogusRoomTypeName(rt.name), false, `${hotel.hotelId}: nama bogus ${rt.name}`);
      if (rt.conflictNote) {
        const normalized = rt.conflictNote.replace(/\s+/g, " ").trim();
        assert.equal(dedupeRoomConflictNote(normalized), normalized, `${hotel.hotelId}/${rt.name}: conflictNote terduplikasi`);
      }
    }
  }
  assert.ok(hawaii.roomTypes.some((rt) => rt.name === "One Bedroom Standard"));
  assert.ok(hawaii.roomTypes.some((rt) => rt.name === "One Bedroom Deluxe"));
  assert.equal(hawaii.roomTypes.some((rt) => /room\s+suite/i.test(rt.name)), false);
  assert.equal(jayakarta.roomTypes.some((rt) => /3\s+and\s+4\s+bedrooms/i.test(rt.name)), false);
  assert.equal(jayakarta.roomTypes.length, 3);
});

test("isCrawlAllowed menerapkan timeout AbortSignal, ipv4/autoSelectFamily, retry 2x galat transien, dan gagal cepat untuk TLS", async () => {
  let attempts = 0;
  let sawSignal = false;
  const okAfterRetries = await isCrawlAllowed("https://nemuru-retry-test.example/pallazo.html", {
    bypassCache: true,
    fetchImpl: (async (_url, init) => {
      attempts++;
      if (init?.signal) sawSignal = true;
      if (attempts === 1) throw new TypeError("fetch failed");
      if (attempts === 2) {
        const err = new TypeError("fetch failed") as TypeError & { cause?: { code: string } };
        err.cause = { code: "ETIMEDOUT" };
        throw err;
      }
      return new Response("User-agent: *\nAllow: /\n", { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(okAfterRetries, true);
  assert.equal(attempts, 3, "1 percobaan awal + 2 retry untuk galat transien");
  assert.equal(sawSignal, true, "wajib mengirim AbortSignal.timeout");
  assert.ok(getDefaultAutoSelectFamilyAttemptTimeout() >= 2_000, "autoSelectFamilyAttemptTimeout minimal 2000 ms");

  // Bila seluruh retry habis, wajib melempar galat (Zero Fallback: tidak dianggap izin).
  let exhaustedAttempts = 0;
  await assert.rejects(
    () =>
      isCrawlAllowed("https://nemuru-fail-test.example/pallazo.html", {
        bypassCache: true,
        fetchImpl: (async () => {
          exhaustedAttempts++;
          const err = new Error("read ECONNRESET") as Error & { code?: string };
          err.code = "ECONNRESET";
          throw err;
        }) as typeof fetch,
      }),
    /ECONNRESET/,
  );
  assert.equal(exhaustedAttempts, 3, "harus mencoba 1 + 2 retry sebelum melempar");

  // Galat sertifikat TLS permanen tidak diulang sia-sia.
  let tlsAttempts = 0;
  await assert.rejects(
    () =>
      isCrawlAllowed("https://tls-broken-test.example/page", {
        bypassCache: true,
        fetchImpl: (async () => {
          tlsAttempts++;
          const err = new TypeError("fetch failed") as TypeError & { cause?: { code: string } };
          err.cause = { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" };
          throw err;
        }) as typeof fetch,
      }),
    /fetch failed/,
  );
  assert.equal(tlsAttempts, 1, "galat TLS permanen gagal cepat tanpa retry");
});
