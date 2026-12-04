import assert from "node:assert/strict";
import test from "node:test";
import {
  loadBoundedInstagramFallbackPosts,
  loadPlaceSpecsMap,
  MAX_IG_FALLBACK_CANDIDATES_PER_COMPETITOR,
  pickInstagramFallbackPhotos,
  resolvePlacePhotoUrls,
  type InstagramFallbackPost,
} from "../../src/lib/market/place-specs";
import { db } from "../../src/lib/db";
import { loadGalleryByOutlet } from "../../src/lib/market/gallery-outlets";
import type { GalleryPhoto } from "../../src/lib/market/competitor-gallery";

const NOW_MS = Date.parse("2026-12-02T00:00:00Z");
const LIVE_OE = Math.floor(Date.parse("2026-12-05T00:00:00Z") / 1000).toString(16);
const EXPIRED_OE = Math.floor(Date.parse("2026-11-28T00:00:00Z") / 1000).toString(16);

const igUrl = (shortcode: string) => `https://www.instagram.com/starqueen2236/p/${shortcode}/`;
const cdnUrl = (oe: string, file = "photo.jpg") => `https://instagram.fcgk33-1.fna.fbcdn.net/v/${file}?oe=${oe}`;

test("pickInstagramFallbackPhotos: memilih foto ruang/venue IG hidup di atas postingan orang/dancer/kedaluwarsa", () => {
  const posts: InstagramFallbackPost[] = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      title: "Sexy Friday Party with Fdj @abc 'n Sexy Dancer from Petra Management",
      description: JSON.stringify({
        platform: "instagram",
        postType: "feed",
        caption: "Sexy Friday Party with Fdj @abc 'n Sexy Dancer from Petra Management",
      }),
      sourceUrl: igUrl("BglGXjLBVSB"),
      imageUrl: cdnUrl(LIVE_OE, "dancer.jpg"),
      capturedAt: new Date("2026-12-01T10:00:00Z"),
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      title: "Santai dulu kita with @teddymaulana07",
      description: JSON.stringify({
        platform: "instagram",
        postType: "feed",
        caption: "Santai dulu kita with @teddymaulana07",
      }),
      sourceUrl: igUrl("BgjZiTCB5qS"),
      imageUrl: cdnUrl(LIVE_OE, "people.jpg"),
      capturedAt: new Date("2026-12-01T10:00:00Z"),
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      title: "This is my room",
      description: JSON.stringify({
        platform: "instagram",
        postType: "feed",
        caption: "This is my room\n#starqueen #karaoke #cilegon",
      }),
      sourceUrl: igUrl("BggsZVLhkUW"),
      imageUrl: cdnUrl(LIVE_OE, "room.jpg"),
      capturedAt: new Date("2026-12-01T10:00:00Z"),
    },
    {
      id: "44444444-4444-4444-8444-444444444444",
      title: "VIP karaoke lounge interior",
      description: JSON.stringify({
        platform: "instagram",
        postType: "feed",
        caption: "VIP karaoke lounge interior",
      }),
      sourceUrl: igUrl("BggsZVLhkUX"),
      imageUrl: cdnUrl(EXPIRED_OE, "old.jpg"),
      capturedAt: new Date("2026-11-20T10:00:00Z"),
    },
  ];

  const picked = pickInstagramFallbackPhotos(posts, { nowMs: NOW_MS });
  assert.equal(picked.length, 2, "hanya memilih foto venue/interior tanpa noise dancer/orang");
  assert.equal(picked[0].postId, "33333333-3333-4333-8333-333333333333", "foto CDN hidup tampil pertama");
  assert.equal(
    picked[0].proxyUrl,
    "/api/market-intelligence/social-thumbnail?id=33333333-3333-4333-8333-333333333333",
  );
  assert.equal(picked[0].postUrl, igUrl("BggsZVLhkUW"));
  assert.equal(picked[0].observedAt, "2026-12-01");
  assert.equal(picked[1].postId, "44444444-4444-4444-8444-444444444444");
});

test("pickInstagramFallbackPhotos: menolak URL TikTok dan menduplikasi shortcode hanya sekali", () => {
  const posts: InstagramFallbackPost[] = [
    {
      id: "55555555-5555-4555-8555-555555555555",
      title: "Karaoke room tour",
      description: null,
      sourceUrl: "https://www.tiktok.com/@demo/video/7654321098765432109",
      imageUrl: cdnUrl(LIVE_OE, "tt.jpg"),
      capturedAt: new Date("2026-12-01T10:00:00Z"),
    },
    {
      id: "66666666-6666-4666-8666-666666666666",
      title: "Interior lounge karaoke",
      description: null,
      sourceUrl: igUrl("BggsZVLhkUW"),
      imageUrl: cdnUrl(LIVE_OE, "a.jpg"),
      capturedAt: new Date("2026-12-01T11:00:00Z"),
    },
    {
      id: "77777777-7777-4777-8777-777777777777",
      title: "Interior lounge karaoke duplikat",
      description: null,
      sourceUrl: igUrl("BggsZVLhkUW"),
      imageUrl: cdnUrl(LIVE_OE, "b.jpg"),
      capturedAt: new Date("2026-12-01T09:00:00Z"),
    },
  ];

  const picked = pickInstagramFallbackPhotos(posts, { nowMs: NOW_MS });
  assert.equal(picked.length, 1);
  assert.equal(picked[0].postId, "66666666-6666-4666-8666-666666666666");
});

test("resolvePlacePhotoUrls: memprioritaskan galeri relevan, lalu otomatis fallback ke Instagram saat semua foto Maps tidak relevan", () => {
  const irrelevantMapsPhoto: GalleryPhoto = {
    url: "https://lh3.googleusercontent.com/gps-cs-s/warteg=s1200",
    category: "restoran-outlet",
    caption: "Etalase kaca berisi makanan",
    outlet: null,
    sourceType: "Google Maps",
    sourceUrl: "https://www.google.com/maps/place/example",
    capturedAt: "2026-11-09",
    relevant: false,
    irrelevantReason: "Etalase makanan bergaya warung tidak mewakili klub dan karaoke",
  };
  const officialPhoto: GalleryPhoto = {
    url: "https://sanghyang.com/assets/entertainment/dbar/entertainment-dbar-corridor-01-1920.webp",
    category: "fasilitas",
    caption: "D'Bar & Karaoke - Lorong ruang karaoke",
    outlet: "D'Bar & Karaoke",
    sourceType: "situs resmi",
    sourceUrl: "https://sanghyang.com/dbar/",
    capturedAt: "2026-12-02",
    relevant: true,
  };
  const igPosts: InstagramFallbackPost[] = [
    {
      id: "88888888-8888-4888-8888-888888888888",
      title: "This is my room #karaoke",
      description: null,
      sourceUrl: igUrl("BggsZVLhkUW"),
      imageUrl: cdnUrl(LIVE_OE, "room.jpg"),
      capturedAt: new Date("2026-12-01T10:00:00Z"),
    },
  ];

  // Kasus 1: galeri punya foto resmi relevan meski visualInsight null -> pakai galeri resmi (bukan Instagram).
  const fromOfficial = resolvePlacePhotoUrls({
    galleryPhotos: [officialPhoto],
    visualPhotoUrls: null,
    instagramPosts: igPosts,
    nowMs: NOW_MS,
  });
  assert.equal(fromOfficial.origin, "gallery");
  assert.deepEqual(fromOfficial.photoUrls, [officialPhoto.url]);

  // Kasus 2: semua foto Google Maps tidak relevan -> otomatis fallback ke Instagram.
  const fromInstagram = resolvePlacePhotoUrls({
    galleryPhotos: [irrelevantMapsPhoto],
    visualPhotoUrls: null,
    instagramPosts: igPosts,
    nowMs: NOW_MS,
  });
  assert.equal(fromInstagram.origin, "instagram");
  assert.deepEqual(fromInstagram.photoUrls, [
    "/api/market-intelligence/social-thumbnail?id=88888888-8888-4888-8888-888888888888",
  ]);
  assert.equal(fromInstagram.instagramPicked.length, 1);
});

test("Integrasi DB lokal: Star Queen bebas foto warteg, memakai foto Instagram otomatis, dan D'Bar hanya berisi kompetitor sesuai", async () => {
  const [specsMap, dbarMap, galleryByOutlet] = await Promise.all([
    loadPlaceSpecsMap(),
    loadPlaceSpecsMap("dbar"),
    loadGalleryByOutlet(),
  ]);

  const starQueen = specsMap.get("star_queen_restoran_n_karaoke_cilegon");
  assert.ok(starQueen, "Star Queen ada di peta spesifikasi");
  assert.ok(starQueen.visual, "Star Queen tetap punya visual dari fallback Instagram otomatis");
  assert.ok(starQueen.visual.photoUrls.length > 0, "Star Queen punya minimal 1 foto dari Instagram");
  assert.ok(
    starQueen.visual.photoUrls.every((u) => u.startsWith("/api/market-intelligence/social-thumbnail?id=")),
    `foto Star Queen harus lewat proxy thumbnail Instagram, bukan foto warteg: ${JSON.stringify(starQueen.visual.photoUrls)}`,
  );
  assert.ok(
    !starQueen.visual.photoUrls.some((u) => u.includes("ANWiy9QDySnytv52z1xT")),
    "foto etalase warteg Star Queen tidak boleh tampil",
  );
  assert.equal(starQueen.visual.ambience, null, "deskripsi keliru 'Kasual dan tradisional' harus hilang");

  // Galeri publik per outlet juga otomatis memakai fallback Instagram untuk Star Queen.
  const sqGallery = galleryByOutlet.dbar.find((p) => p.placeId === "star_queen_restoran_n_karaoke_cilegon");
  assert.ok(sqGallery, "Star Queen ada di galeri D'Bar");
  assert.ok(
    sqGallery.photos.some((p) => p.sourceType === "Instagram" && p.url.startsWith("/api/market-intelligence/social-thumbnail?id=")),
    "galeri Star Queen memakai fallback foto Instagram",
  );

  // Outlet Sanghyang & venue resmi Mambruk/Marbella kini memiliki foto resmi.
  for (const pid of [
    "sunset_grill_sanghyang",
    "dbistro_sanghyang",
    "dbar_sanghyang",
    "dragon_beach_club_sanghyang",
    "dspa_sanghyang",
    "campo_del_sol_pool_bar_marbella",
    "infinity_restaurant_mambruk",
    "lighthouse_mambruk",
  ]) {
    const spec = specsMap.get(pid);
    assert.ok(spec, `${pid} harus ada di specsMap`);
    assert.ok((spec.visual?.photoUrls.length ?? 0) > 0, `${pid} harus memiliki foto resmi terverifikasi`);
  }

  // D'Bar & Karaoke bebas dari lounge teh siang, pool bar kolam renang, dan teras rooftop outdoor.
  for (const mismatched of [
    "sarasa_lounge_novus_jiva",
    "the_bellezza_pool_bar",
    "campo_del_sol_pool_bar_marbella",
    "upper_circle_novus",
  ]) {
    assert.equal(dbarMap.has(mismatched), false, `${mismatched} tidak boleh lagi masuk pembanding D'Bar & Karaoke`);
  }
});

test("loadBoundedInstagramFallbackPosts: membatasi jumlah kandidat IG per kompetitor dan memangkas payload description di SQL", async () => {
  assert.ok(MAX_IG_FALLBACK_CANDIDATES_PER_COMPETITOR >= 30 && MAX_IG_FALLBACK_CANDIDATES_PER_COMPETITOR <= 100);
  const myPisita = await db.competitor.findFirst({
    where: { placeId: "my_pisita_anyer" },
    select: { id: true },
  });
  assert.ok(myPisita, "my_pisita_anyer tersedia di DB lokal untuk uji batas egress");

  const limit = 20;
  const bounded = await loadBoundedInstagramFallbackPosts([myPisita.id], limit);
  const posts = bounded.get(myPisita.id) ?? [];
  assert.equal(posts.length, limit, `kueri harus membatasi tepat ${limit} postingan terbaru, bukan menarik seluruh 267 arsip`);
  for (const post of posts) {
    assert.ok((post.description?.length ?? 0) <= 500, "description JSON harus dipangkas hanya memuat cuplikan caption di PostgreSQL");
  }
});
