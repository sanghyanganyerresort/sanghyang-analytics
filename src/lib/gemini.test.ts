import { afterEach, describe, expect, it, vi } from "vitest";
import {
  aiConfig,
  AiServiceUnavailableError,
  buildInteraction,
  generateWithRetry,
  getAiCircuitBreakerReason,
  isPermanentAiError,
  jedaDari,
  pesanGalatAi,
  pesanKuota,
  readInteraction,
  resetAiCircuitBreaker,
} from "./gemini";

afterEach(() => {
  resetAiCircuitBreaker();
});

const ENV = { GEMINI_API_KEY: "kunci-uji", PRIMARY_MODEL: "gemini-4-hydrogen", PRIMARY_THINKING_LEVEL: "xhigh" };
/** Ringkasan Knowledge Graph pengganti untuk tes; yang asli dibangun dari basis data (knowledge-graph/ai-grounding.ts). */
const GROUNDING = async () => "KONTEKS KNOWLEDGE GRAPH SANGHYANG (uji)";
const CONFIG = { apiKey: "kunci-uji", model: "gemini-4-hydrogen", thinkingLevel: "xhigh" as const };

describe("aiConfig", () => {
  it("mengambil model dan thinking level dari env", () => {
    expect(aiConfig(ENV)).toEqual(CONFIG);
    expect(aiConfig({ ...ENV, PRIMARY_THINKING_LEVEL: " XHIGH " }).thinkingLevel).toBe("xhigh");
  });

  it("tanpa PRIMARY_MODEL gagal, tidak memakai model cadangan maupun GEMINI_MODEL lama", () => {
    expect(() => aiConfig({ ...ENV, PRIMARY_MODEL: "" })).toThrow(/PRIMARY_MODEL/);
    expect(() => aiConfig({ GEMINI_API_KEY: "kunci-uji", GEMINI_MODEL: "gemini-3.5-flash-lite", PRIMARY_THINKING_LEVEL: "xhigh" })).toThrow(
      /PRIMARY_MODEL/,
    );
  });

  it("thinking level mengikuti env: tingkat yang dikenal diterima, kosong atau asing ditolak", () => {
    const flashLite = { ...ENV, PRIMARY_MODEL: "gemini-3.5-flash-lite", PRIMARY_THINKING_LEVEL: "low" };
    expect(aiConfig(flashLite)).toEqual({ apiKey: "kunci-uji", model: "gemini-3.5-flash-lite", thinkingLevel: "low" });
    for (const level of ["minimal", "medium", "high", "xhigh"]) {
      expect(aiConfig({ ...ENV, PRIMARY_THINKING_LEVEL: level }).thinkingLevel).toBe(level);
    }
    expect(() => aiConfig({ ...ENV, PRIMARY_THINKING_LEVEL: "" })).toThrow(/PRIMARY_THINKING_LEVEL/);
    expect(() => aiConfig({ ...ENV, PRIMARY_THINKING_LEVEL: "ultra" })).toThrow(/PRIMARY_THINKING_LEVEL/);
  });

  it("thinking level dari env dikirim apa adanya ke Interactions API", () => {
    const { request } = buildInteraction({ contents: "halo" }, { apiKey: "k", model: "gemini-3.5-flash-lite", thinkingLevel: "low" });
    expect(request.model).toBe("gemini-3.5-flash-lite");
    expect(request.generation_config.thinking_level).toBe("low");
  });

  it("tanpa GEMINI_API_KEY gagal", () => {
    expect(() => aiConfig({ ...ENV, GEMINI_API_KEY: "" })).toThrow(/GEMINI_API_KEY/);
  });
});

describe("buildInteraction", () => {
  it("teks biasa: model dari konfigurasi, store false, xhigh, token keluaran minimal 16.384, tanpa temperature", () => {
    const { request, options } = buildInteraction({ contents: "halo" }, CONFIG);
    expect(request).toEqual({
      model: "gemini-4-hydrogen",
      input: "halo",
      store: false,
      generation_config: { max_output_tokens: 16_384, thinking_level: "xhigh" },
    });
    expect(JSON.stringify(request)).not.toContain("temperature");
    expect(options).toEqual({ retries: { strategy: "none" } });
  });

  it("teks dan gambar inlineData menjadi masukan bertipe, JSON lewat response_format", () => {
    const signal = new AbortController().signal;
    const { request, options } = buildInteraction(
      {
        contents: [{ role: "user", parts: [{ text: "baca foto" }, { inlineData: { data: "QUJD", mimeType: "image/webp" } }] }],
        config: { responseMimeType: "application/json", maxOutputTokens: 32_768, abortSignal: signal },
      },
      CONFIG,
    );
    expect(request.input).toEqual([
      { type: "text", text: "baca foto" },
      { type: "image", data: "QUJD", mime_type: "image/webp" },
    ]);
    // Interactions API menolak response_mime_type tanpa response_format (invalid_request, uji nyata 26 Nov 2026).
    expect(request.response_format).toEqual({ type: "text", mime_type: "application/json" });
    expect(request).not.toHaveProperty("response_mime_type");
    expect(request.generation_config).toEqual({ max_output_tokens: 32_768, thinking_level: "xhigh" });
    expect(options.fetch_options?.signal).toBe(signal);
  });
});

describe("readInteraction", () => {
  it("memakai output_text bila ada, lalu memetakan status ke finishReason", () => {
    const done = readInteraction({ status: "completed", output_text: "Serang", usage: { total_tokens: 209 } });
    expect(done.text).toBe("Serang");
    expect(done.candidates[0]?.finishReason).toBe("STOP");
    expect(readInteraction({ status: "incomplete", output_text: "{\"items\":[" }).candidates[0]?.finishReason).toBe("MAX_TOKENS");
  });

  it("tanpa output_text menggabungkan teks langkah model_output dan melewati langkah thought", () => {
    const raw = {
      status: "completed",
      steps: [
        { type: "thought", content: [{ type: "text", text: "bukan jawaban" }] },
        { type: "model_output", content: [{ type: "text", text: "Ser" }, { type: "text", text: "ang" }] },
      ],
    };
    expect(readInteraction(raw).text).toBe("Serang");
  });
});

describe("jedaDari", () => {
  it("mengikuti retryDelay dari Google, termasuk bentuk 'retry in', dengan batas 65 detik", () => {
    expect(jedaDari('{"retryDelay": "8s"}', 0, () => 0)).toBe(8_500);
    expect(jedaDari("Please retry in 39.5s.", 0, () => 0)).toBe(40_000);
    expect(jedaDari('{"retryDelay": "300s"}', 0, () => 0)).toBe(65_000);
  });
});

describe("generateWithRetry", () => {
  const penuh = (status: number, message: string) => Object.assign(new Error(message), { status });

  it("batas per menit: menunggu lalu mencoba lagi dengan model yang sama", async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(penuh(429, '{"error":{"status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"2s"}]}}'))
      .mockResolvedValueOnce({ status: "completed", output_text: "ok" });
    const sleep = vi.fn().mockResolvedValue(undefined);
    const res = await generateWithRetry({ contents: "halo" }, { create, sleep, env: ENV, grounding: GROUNDING });
    expect(res.text).toBe("ok");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls.map(([request]) => request.model)).toEqual(["gemini-4-hydrogen", "gemini-4-hydrogen"]);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(2_500);
  });

  it("server sibuk (503) juga ditunggu lalu dicoba lagi", async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(penuh(503, "This model is currently experiencing high demand."))
      .mockResolvedValueOnce({ status: "completed", output_text: "ok" });
    const sleep = vi.fn().mockResolvedValue(undefined);
    await expect(generateWithRetry({ contents: "halo" }, { create, sleep, env: ENV, grounding: GROUNDING })).resolves.toMatchObject({ text: "ok" });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("kuota harian habis: langsung dilempar tanpa menunggu dan tanpa ganti model", async () => {
    const create = vi.fn().mockRejectedValue(penuh(429, "Quota exceeded for metric GenerateRequestsPerDay"));
    const sleep = vi.fn();
    await expect(generateWithRetry({ contents: "halo" }, { create, sleep, env: ENV, grounding: GROUNDING })).rejects.toThrow(/PerDay/);
    expect(create).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("kuota harian dengan tulisan 'per day' (Interactions API) juga langsung dilempar dan diberi pesan harian", async () => {
    const pesan =
      "429 Rate limit exceeded for model gemini-4-hydrogen (limit: 20 requests per day on Free Tier). Please retry in 19h30m53s or upgrade your tier.";
    const create = vi.fn().mockRejectedValue(penuh(429, pesan));
    const sleep = vi.fn();
    await expect(generateWithRetry({ contents: "halo" }, { create, sleep, env: ENV, grounding: GROUNDING })).rejects.toThrow(/per day/);
    expect(create).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(pesanKuota(pesan)).toBe("Jatah harian AI sudah habis. Coba lagi besok siang.");
  });

  it("galat permintaan (400) tidak dicoba ulang", async () => {
    const create = vi.fn().mockRejectedValue(penuh(400, "Invalid argument"));
    const sleep = vi.fn();
    await expect(generateWithRetry({ contents: "halo" }, { create, sleep, env: ENV, grounding: GROUNDING })).rejects.toThrow(/Invalid/);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("setelah percobaan habis tetap model yang sama sampai akhir, lalu galatnya dilempar", async () => {
    const create = vi.fn().mockRejectedValue(penuh(429, '{"retryDelay":"1s"}'));
    const sleep = vi.fn().mockResolvedValue(undefined);
    await expect(generateWithRetry({ contents: "halo" }, { create, sleep, env: ENV, tries: 3, grounding: GROUNDING })).rejects.toThrow();
    expect(create).toHaveBeenCalledTimes(3);
    expect(new Set(create.mock.calls.map(([request]) => request.model))).toEqual(new Set(["gemini-4-hydrogen"]));
  });

  it("timeout transien internal dicoba ulang satu kali, sedangkan abortSignal pemanggil langsung berhenti", async () => {
    const timeoutErr = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    const createOk = vi
      .fn()
      .mockRejectedValueOnce(timeoutErr)
      .mockResolvedValueOnce({ status: "completed", output_text: "pulih" });
    const sleep = vi.fn().mockResolvedValue(undefined);
    const res = await generateWithRetry({ contents: "halo" }, { create: createOk, sleep, env: ENV, grounding: GROUNDING });
    expect(res.text).toBe("pulih");
    expect(createOk).toHaveBeenCalledTimes(2);

    // Timeout berturut-turut dibatasi maksimal 1 retry (total 2 panggilan) agar tidak membakar 4 x 90 dtk.
    const createAlwaysTimeout = vi.fn().mockRejectedValue(timeoutErr);
    await expect(
      generateWithRetry({ contents: "halo" }, { create: createAlwaysTimeout, sleep, env: ENV, tries: 4, grounding: GROUNDING }),
    ).rejects.toThrow(/timeout/i);
    expect(createAlwaysTimeout).toHaveBeenCalledTimes(2);

    // Bila abortSignal milik pemanggil sendiri yang membatalkan, jangan dicoba ulang.
    const controller = new AbortController();
    controller.abort();
    const createCallerAbort = vi.fn().mockRejectedValue(timeoutErr);
    await expect(
      generateWithRetry(
        { contents: "halo", config: { abortSignal: controller.signal } },
        { create: createCallerAbort, sleep, env: ENV, grounding: GROUNDING },
      ),
    ).rejects.toThrow(/timeout/i);
    expect(createCallerAbort).toHaveBeenCalledTimes(1);
  });
});

describe("generateWithRetry: Knowledge Graph di setiap panggilan AI (keputusan pemilik 27 Nov 2026)", () => {
  const ok = () => vi.fn().mockResolvedValue({ status: "completed", output_text: "ok" });

  it("ringkasan graf dikirim di instruksi sistem, sebelum instruksi milik pemanggil", async () => {
    const create = ok();
    await generateWithRetry({ contents: "Klasifikasikan promo ini", config: { systemInstruction: "Jawab dalam JSON." } }, { create, env: ENV, grounding: GROUNDING });
    expect(create.mock.calls[0]?.[0].system_instruction).toBe("KONTEKS KNOWLEDGE GRAPH SANGHYANG (uji)\n\nJawab dalam JSON.");
  });

  it("panggilan tanpa instruksi sistem tetap membawa ringkasan graf", async () => {
    const create = ok();
    await generateWithRetry({ contents: "halo" }, { create, env: ENV, grounding: GROUNDING });
    expect(create.mock.calls[0]?.[0].system_instruction).toBe("KONTEKS KNOWLEDGE GRAPH SANGHYANG (uji)");
  });

  it("prompt yang sudah memuat konteks graf lengkap (knowledgeGraph: 'included') tidak dikirimi ringkasan kedua", async () => {
    const create = ok();
    const grounding = vi.fn(GROUNDING);
    await generateWithRetry({ contents: "konteks graf outlet...", knowledgeGraph: "included" }, { create, env: ENV, grounding });
    expect(grounding).not.toHaveBeenCalled();
    expect(create.mock.calls[0]?.[0].system_instruction).toBeUndefined();
  });

  it("graf yang gagal dibangun membuat panggilan AI gagal, bukan berjalan tanpa graf", async () => {
    const create = ok();
    const grounding = () => Promise.reject(new Error("basis data tidak tersambung"));
    await expect(generateWithRetry({ contents: "halo" }, { create, env: ENV, grounding })).rejects.toThrow(/basis data tidak tersambung/);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("generateWithRetry: fail-fast HTTP 403/401, URL #project-unavailable, dan circuit breaker permanen", () => {
  const REAL_403_MSG =
    "403 The Gemini API free tier is not available for this project. To use the Gemini API, please set up billing to upgrade to the paid tier at https://aistudio.google.com/billing. For more information, see https://aistudio.google.com/docs/troubleshooting#project-unavailable.";

  it("HTTP 403 permission_denied yang memuat URL #project-unavailable TIDAK dicoba ulang (0 sleep, 1 panggilan)", async () => {
    const sdkErr = Object.assign(new Error(REAL_403_MSG), {
      status: 403,
      statusCode: 403,
      error: { message: REAL_403_MSG, code: "permission_denied" },
    });
    const create = vi.fn().mockRejectedValue(sdkErr);
    const sleep = vi.fn();

    await expect(generateWithRetry({ contents: "halo" }, { create, sleep, env: ENV, grounding: GROUNDING })).rejects.toThrow(/403/);
    expect(create).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(isPermanentAiError(sdkErr)).toBe(true);
  });

  it("HTTP 401/404 dan API_KEY_INVALID tidak dicoba ulang", async () => {
    for (const [status, msg] of [
      [401, "401 API_KEY_INVALID: API key not valid"],
      [404, "404 model not found"],
    ] as const) {
      const err = Object.assign(new Error(msg), { statusCode: status });
      const create = vi.fn().mockRejectedValue(err);
      const sleep = vi.fn();
      await expect(generateWithRetry({ contents: "halo" }, { create, sleep, env: ENV, grounding: GROUNDING })).rejects.toThrow();
      expect(create).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    }
  });

  it("jedaDari tidak menganggap URL #project-unavailable sebagai 503 (tetap dasar 2000ms)", () => {
    expect(jedaDari(REAL_403_MSG, 0, () => 0)).toBe(2_000);
    expect(jedaDari("503 UNAVAILABLE high demand", 0, () => 0)).toBe(5_000);
  });

  it("circuit breaker per-(apiKey, model): memutus panggilan beruntun tanpa memukul create/grounding, pulih saat kunci diganti atau TTL habis", async () => {
    let clock = 1_000_000;
    const now = () => clock;
    const sdkErr = Object.assign(new Error(REAL_403_MSG), { status: 403 });
    const create = vi.fn().mockRejectedValue(sdkErr);
    const grounding = vi.fn(GROUNDING);

    // Panggilan pertama: memukul create -> gagal 403 -> breaker terbuka
    await expect(
      generateWithRetry({ contents: "uji 1" }, { create, grounding, env: ENV, useCircuitBreaker: true, now }),
    ).rejects.toThrow(/403/);
    expect(create).toHaveBeenCalledTimes(1);
    expect(grounding).toHaveBeenCalledTimes(1);
    expect(getAiCircuitBreakerReason(ENV, now)).toBeTruthy();

    // Panggilan kedua dengan kunci & model sama: fail-fast <1ms, TIDAK memanggil create maupun grounding!
    await expect(
      generateWithRetry({ contents: "uji 2" }, { create, grounding, env: ENV, useCircuitBreaker: true, now }),
    ).rejects.toBeInstanceOf(AiServiceUnavailableError);
    expect(create).toHaveBeenCalledTimes(1);
    expect(grounding).toHaveBeenCalledTimes(1);

    // Kunci API baru tidak terpengaruh breaker kunci lama
    const newEnv = { ...ENV, GEMINI_API_KEY: "kunci-baru-berbayar" };
    const createOk = vi.fn().mockResolvedValue({ status: "completed", output_text: "berhasil" });
    const resNewKey = await generateWithRetry({ contents: "uji kunci baru" }, { create: createOk, grounding, env: newEnv, useCircuitBreaker: true, now });
    expect(resNewKey.text).toBe("berhasil");
    expect(createOk).toHaveBeenCalledTimes(1);

    // Setelah TTL breaker (5 menit) lewat, kunci lama otomatis diuji ulang tanpa restart proses
    clock += 5 * 60 * 1000 + 1;
    expect(getAiCircuitBreakerReason(ENV, now)).toBeNull();
    const resRecovered = await generateWithRetry({ contents: "uji pulih" }, { create: createOk, grounding, env: ENV, useCircuitBreaker: true, now });
    expect(resRecovered.text).toBe("berhasil");
  });

  it("HTTP 400 Invalid argument tidak memicu circuit breaker proses untuk permintaan valid berikutnya", async () => {
    const err400 = Object.assign(new Error("400 Invalid argument"), { status: 400 });
    const create = vi
      .fn()
      .mockRejectedValueOnce(err400)
      .mockResolvedValueOnce({ status: "completed", output_text: "ok" });
    await expect(
      generateWithRetry({ contents: "prompt rusak" }, { create, grounding: GROUNDING, env: ENV, useCircuitBreaker: true }),
    ).rejects.toThrow(/Invalid/);
    expect(getAiCircuitBreakerReason(ENV)).toBeNull();
    expect(isPermanentAiError(err400)).toBe(false);

    const res = await generateWithRetry({ contents: "prompt valid" }, { create, grounding: GROUNDING, env: ENV, useCircuitBreaker: true });
    expect(res.text).toBe("ok");
  });

  it("pesanGalatAi menerjemahkan 403 free-tier/billing dan 401 tanpa nama mesin AI maupun URL billing Google", () => {
    const billingMsg = pesanGalatAi(REAL_403_MSG);
    expect(billingMsg).toBeTruthy();
    expect(billingMsg).not.toMatch(/gemini|flash-lite|aistudio\.google\.com/i);

    const authMsg = pesanGalatAi("401 UNAUTHENTICATED: API_KEY_INVALID");
    expect(authMsg).toBeTruthy();
    expect(authMsg).not.toMatch(/gemini|aistudio/i);

    const bare403 = pesanGalatAi("403 Forbidden");
    expect(bare403).toBeTruthy();
    expect(isPermanentAiError(new Error("403 Forbidden"))).toBe(true);

    const zeroLimit = pesanGalatAi("429 Quota exceeded for metric generate_content_free_tier_requests, limit: 0");
    expect(zeroLimit).toMatch(/paket gratis tidak tersedia|penagihan/i);
    expect(isPermanentAiError(new Error("429 generate_content_free_tier_requests, limit: 0"))).toBe(true);

    // Pesan kuota tetap diteruskan seperti pesanKuota
    expect(pesanGalatAi("429 GenerateRequestsPerDay")).toBe("Jatah harian AI sudah habis. Coba lagi besok siang.");
    expect(pesanGalatAi("random network error")).toBeUndefined();
  });

  it("pesanGalatAi & generateWithRetry menangani CreateInteractionClientError (tanpa prefix 403 di message), AiServiceUnavailableError, free_tier_input_token_count limit:0, 404 model, dan RequestTimeoutError", async () => {
    // 1. Bentuk asli CreateInteractionClientError dari @google/genai: message hanya err.error.message tanpa "403"
    const realSdk403 = Object.assign(new Error("The caller does not have permission"), {
      name: "CreateInteractionClientError",
      statusCode: 403,
      error: { code: "permission_denied", message: "The caller does not have permission" },
    });
    const translated403 = pesanGalatAi(realSdk403);
    expect(translated403).toBeTruthy();
    expect(translated403).toMatch(/ditolak|kunci API|izin/i);
    expect(translated403).not.toMatch(/caller does not have permission/i);

    // 2. AiServiceUnavailableError dari circuit breaker tetap menghasilkan pesan aman (tidak undefined di summarizeOne)
    const breakerErr = new AiServiceUnavailableError(
      "Layanan analisis otomatis menolak proyek API saat ini (paket gratis tidak tersedia; aktifkan penagihan atau ganti kunci API).",
      { status: 403 },
    );
    expect(pesanGalatAi(breakerErr)).toBe(breakerErr.message);

    // 3. Metrik free_tier non-requests (mis. free_tier_input_token_count, limit: 0) dianggap non-retryable & permanen
    const tokenZeroErr = Object.assign(
      new Error("429 Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0"),
      { statusCode: 429 },
    );
    expect(isPermanentAiError(tokenZeroErr)).toBe(true);
    const tokenZeroMsg = pesanGalatAi(tokenZeroErr);
    expect(tokenZeroMsg).toMatch(/paket gratis tidak tersedia|penagihan/i);
    const createZero = vi.fn().mockRejectedValue(tokenZeroErr);
    const sleepZero = vi.fn();
    await expect(
      generateWithRetry({ contents: "halo" }, { create: createZero, sleep: sleepZero, env: ENV, grounding: GROUNDING }),
    ).rejects.toThrow(/free_tier_input_token_count/);
    expect(createZero).toHaveBeenCalledTimes(1);
    expect(sleepZero).not.toHaveBeenCalled();

    // 4. HTTP 404 model tidak ditemukan memicu circuit breaker per-(apiKey, model) tanpa membocorkan nama model
    const err404 = Object.assign(new Error("models/gemini-3.5-flash-lite is not found for API version v1beta"), {
      statusCode: 404,
      error: { code: "not_found", message: "models/gemini-3.5-flash-lite is not found" },
    });
    expect(isPermanentAiError(err404)).toBe(true);
    const msg404 = pesanGalatAi(err404);
    expect(msg404).toBeTruthy();
    expect(msg404).not.toMatch(/gemini|flash-lite/i);
    const create404 = vi.fn().mockRejectedValue(err404);
    await expect(
      generateWithRetry({ contents: "uji 404" }, { create: create404, grounding: GROUNDING, env: ENV, useCircuitBreaker: true }),
    ).rejects.toThrow(/not found/);
    expect(getAiCircuitBreakerReason(ENV)).toBeTruthy();
    // Model berbeda tidak terblokir breaker model 404
    expect(getAiCircuitBreakerReason({ ...ENV, PRIMARY_MODEL: "model-lain-valid" })).toBeNull();

    // 5. RequestTimeoutError dari @google/genai (Speakeasy HTTPClient) diperlakukan sebagai timeout internal (retry 1x)
    resetAiCircuitBreaker();
    const reqTimeout = Object.assign(new Error("Request timed out"), { name: "RequestTimeoutError" });
    const createTimeout = vi
      .fn()
      .mockRejectedValueOnce(reqTimeout)
      .mockResolvedValueOnce({ status: "completed", output_text: "pulih-timeout" });
    const sleepTimeout = vi.fn().mockResolvedValue(undefined);
    const resTimeout = await generateWithRetry(
      { contents: "uji timeout" },
      { create: createTimeout, sleep: sleepTimeout, env: ENV, grounding: GROUNDING },
    );
    expect(resTimeout.text).toBe("pulih-timeout");
    expect(createTimeout).toHaveBeenCalledTimes(2);
    expect(sleepTimeout).toHaveBeenCalledTimes(1);
  });
});
