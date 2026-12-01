import { describe, expect, it } from "vitest";
import {
  containsRupiahLeak,
  createFallbackContentDraft,
  generateSocialContentDrafts,
  type ContentDraftInput,
} from "./ai-content-generator";

const INPUT: ContentDraftInput = {
  competitorName: "Aston Anyer Beach Hotel",
  promoTitle: "Year-End Staycation 25% OFF",
  promoCategory: "Potongan harga",
  counterStrategy: "Balas dengan paket nilai tambah Hot Spring Aquamedic tanpa memotong harga",
  outletName: "Kamar & Resort",
  previousHeadlines: ["Satu-satunya Natural Hot Spring di Anyer", "POV: Liburan Anti-Mainstream di Anyer"],
};

const VHP_INTERNAL_INPUT: ContentDraftInput = {
  promoTitle: "Bundling Sore Ikan Bakar Kecap & Es Kelapa",
  promoCategory: "Dorong menu kurang laku",
  counterStrategy: "Paketkan menu kurang laku bersama hidangan seafood favorit dermaga untuk kunjungan sore hari biasa",
  outletName: "Sunset Grill",
  vhpContext: {
    focusKind: "menu-lambat",
    itemName: "Ikan Bakar Kecap",
    insight: "Baru terjual 3 porsi dalam 90 hari terakhir, cocok dipaketkan dengan Cumi Goreng Tepung (18% kontribusi porsi)",
  },
  previousHeadlines: ["Makan Sore di Dermaga Sunset Grill"],
};

const reply = (headline: string) =>
  JSON.stringify({
    reels: { format: "reels", headline, hook3Sec: "Hook — baru", visualDirection: "Dermaga sore", caption: "Sunset di dermaga — lalu berendam air panas", audioRecommendation: "Akustik", callToAction: "Pesan lewat WhatsApp", hashtags: ["#Anyer"] },
    tiktok: { format: "tiktok", headline: `${headline} (TikTok)`, hookPOV: "POV", storyline: ["Buka pintu kamar", "Makan di dermaga"], caption: "Santai — tanpa ribet", soundTrend: "Tren", callToAction: "Cek tautan", hashtags: ["#Anyer"] },
  });

describe("generateSocialContentDrafts", () => {
  it("meminta versi baru yang berbeda dari draf sebelumnya dan membersihkan em dash dari draf", async () => {
    let prompt = "";
    const bundle = await generateSocialContentDrafts(INPUT, {
      generate: async (p) => {
        prompt = p;
        return reply("Sore Hangat di Dermaga Sanghyang");
      },
    });
    expect(prompt).toContain("Satu-satunya Natural Hot Spring di Anyer");
    expect(prompt).toMatch(/harus berbeda dari draf sebelumnya/);
    expect(bundle.reels.headline).toBe("Sore Hangat di Dermaga Sanghyang");
    expect(bundle.reels.caption).toBe("Sunset di dermaga, lalu berendam air panas");
    expect(JSON.stringify(bundle)).not.toContain("—");
  });

  it("mendukung mode promo internal berbasis VHP tanpa competitorName dan menjaga bebas rupiah serta bebas nama mesin AI", async () => {
    let prompt = "";
    const bundle = await generateSocialContentDrafts(VHP_INTERNAL_INPUT, {
      generate: async (p) => {
        prompt = p;
        return reply("Paket Sore Dermaga Sunset Grill");
      },
    });
    expect(prompt).toContain("Ikan Bakar Kecap");
    expect(prompt).toContain("menu-lambat");
    expect(prompt).not.toMatch(/carousel/i);
    expect(prompt).not.toContain("Nama Kompetitor: undefined");
    expect(bundle.vhpContext?.itemName).toBe("Ikan Bakar Kecap");
    expect(bundle.competitorContext.competitorName).toBe("");
    expect(bundle.reels.headline).toBe("Paket Sore Dermaga Sunset Grill");
    expect("carousel" in bundle).toBe(false);
    expect(JSON.stringify(bundle)).not.toMatch(/—|gemini|chatgpt|openai|claude|flash-lite/i);
  });

  it("mengganti draf yang membocorkan nama mesin AI atau nominal omset rupiah dengan fallback patuh", async () => {
    const leakyReply = JSON.stringify({
      reels: {
        format: "reels",
        headline: "Disusun oleh Gemini untuk kejar omset Rp 50.000.000",
        hook3Sec: "Halo",
        visualDirection: "Dermaga",
        caption: "Promo spesial dari Gemini",
        audioRecommendation: "Akustik",
        callToAction: "DM kami",
        hashtags: ["#Anyer"],
      },
      tiktok: {
        format: "tiktok",
        headline: "POV Sore di Sunset Grill",
        hookPOV: "POV sore santai di dermaga",
        storyline: ["Lihat sunset"],
        caption: "Makan sore hangat di dermaga",
        soundTrend: "Akustik",
        callToAction: "Cek bio",
        hashtags: ["#Anyer"],
      },
    });
    const bundle = await generateSocialContentDrafts(VHP_INTERNAL_INPUT, {
      generate: async () => leakyReply,
    });
    expect(bundle.reels.headline).not.toMatch(/gemini|omset|rp\s*50/i);
    expect(bundle.reels.headline).toContain("Ikan Bakar Kecap");
    expect(bundle.tiktok.headline).toBe("POV Sore di Sunset Grill");
  });

  it("mendeteksi kebocoran nominal rupiah atau angka omset pada konteks VHP", () => {
    expect(containsRupiahLeak("Omset bulan ini Rp 120.000.000")).toBe(true);
    expect(containsRupiahLeak("Target IDR 45.000")).toBe(true);
    expect(containsRupiahLeak("Penjualan 15 juta per bulan")).toBe(true);
    expect(containsRupiahLeak("Terjual 14 porsi dalam 90 hari (18% kontribusi)")).toBe(false);
    expect(containsRupiahLeak("Okupansi 62% dari 28 malam terdata")).toBe(false);

    const fallback = createFallbackContentDraft(VHP_INTERNAL_INPUT);
    expect(JSON.stringify(fallback)).not.toContain("—");
    expect(JSON.stringify(fallback)).not.toMatch(/gemini|chatgpt|openai|claude/i);
  });

  it("galat AI dilaporkan apa adanya, tidak diganti template yang sama setiap klik", async () => {
    await expect(
      generateSocialContentDrafts(INPUT, { generate: () => Promise.reject(new Error("429 RESOURCE_EXHAUSTED per day")) }),
    ).rejects.toThrow(/per day/);
    await expect(generateSocialContentDrafts(INPUT, { generate: async () => "bukan JSON" })).rejects.toThrow(/tidak terbaca sebagai draf konten/);
  });
});
