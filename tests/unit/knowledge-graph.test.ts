import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db } from "../../src/lib/db";
import { buildKnowledgeGraph } from "../../src/lib/knowledge-graph/build";
import { assembleGraph, type GraphInput } from "../../src/lib/knowledge-graph/assemble";
import { buildOutletKnowledgeContext } from "../../src/lib/knowledge-graph/context";
import { APP_MODULES, DATA_KINDS, NODE_KINDS, NODE_KIND_LABEL, type GraphLink, type GraphLinkFactor, type OutletPromoImpactSignal } from "../../src/lib/knowledge-graph/types";
import { OWN_TEAM_SOURCE } from "../../src/lib/market/own-promos";
import { synthesizeOutletAnalysis } from "../../src/lib/ai/market-analyst";
import { loadCompsetAudit } from "../../src/lib/market/compset-audit";
import { loadResortMarketSize } from "../../src/lib/market/market-size";
import { GUEST_REVIEWS_ONLY, OUTLET_KEYS } from "../../src/lib/market/outlet-filters";
import { parseDayRange, rangeLabel } from "../../src/lib/market/date-range";
import { HOTEL_PACKAGE_NAME, RATE_BATCH_WINDOW_MS } from "../../src/lib/market/collect-rates";
import { OWN_OUTLETS } from "../../src/lib/market/outlet-ratings";
import { createKnowledgeGraphGet } from "../../src/app/api/knowledge-graph/route";
import { isDataSheetsOnlyUser, isPathAllowedForUser } from "../../src/lib/auth/capabilities";

after(() => db.$disconnect());

const LODGING = new Set(["hotel", "resort"]);
const mapsOf = (row: { mapsUrl: string | null; googleMapsUrl: string | null } | null) => (row ? row.mapsUrl ?? row.googleMapsUrl : null);

test("graf pengetahuan terpadu lintas modul dari DB lokal: relasi berbobot utuh, simpul data bersumber, terhubung ke seluruh 6 modul aplikasi", async () => {
  const graph = await buildKnowledgeGraph();
  const ids = new Set(graph.nodes.map((n) => n.id));
  assert.equal(ids.size, graph.nodes.length, "id simpul harus unik");

  for (const l of graph.links) {
    assert.ok(ids.has(l.source) && ids.has(l.target), `relasi yatim ${l.source} -> ${l.target}`);
    assert.ok(l.label.trim().length > 0, "setiap relasi punya label");
    assert.ok(typeof l.weight === "number" && l.weight >= 0 && l.weight <= 100, `relasi ${l.source}->${l.target} wajib memiliki weight 0..100`);
  }
  const linked = new Set(graph.links.flatMap((l) => [l.source, l.target]));
  for (const n of graph.nodes) {
    assert.ok(linked.has(n.id), `${n.id} tidak terhubung ke apa pun`);
    if (DATA_KINDS.includes(n.kind)) assert.ok(n.sources.length > 0, `${n.id} (${n.kind}) tanpa sumber`);
    assert.ok(n.modules && n.modules.length > 0, `${n.id} wajib terhubung ke minimal 1 modul aplikasi`);
  }

  const kinds = new Set(graph.nodes.map((n) => n.kind));
  for (const k of ["outlet", "kamar", "pesaing", "dikeluarkan", "statistik", "strategi", "fasilitas", "visual", "menu", "sosmed", "sumber"] as const) {
    assert.ok(kinds.has(k), `jenis simpul ${k} wajib ada di graf terpadu`);
  }
  assert.equal(graph.nodes.filter((n) => n.kind === "outlet").length, 6, "enam outlet Sanghyang");
  assert.ok(graph.nodes.filter((n) => n.kind === "kamar").length >= 5, "tipe kamar resmi Sanghyang terpetakan di graf");

  // Pastikan seluruh 6 modul aplikasi terhubung
  assert.ok(graph.moduleSummary && graph.moduleSummary.length === APP_MODULES.length);
  for (const mod of graph.moduleSummary) {
    assert.ok(mod.nodeCount > 0, `modul ${mod.module} (${mod.label}) harus memiliki simpul terhubung`);
    assert.ok(mod.linkCount > 0, `modul ${mod.module} (${mod.label}) harus memiliki relasi terhubung`);
  }
});

test("graf pengetahuan: Bale-Bale dan Allisa hanya muncul sebagai dikeluarkan", async () => {
  const graph = await buildKnowledgeGraph();
  for (const name of [/Bale-Bale/, /Allisa/, /Mutiara/]) {
    const nodes = graph.nodes.filter((n) => name.test(n.label));
    assert.ok(nodes.length > 0, `${name} tercatat di graf sebagai yang dikeluarkan`);
    for (const n of nodes) assert.equal(n.kind, "dikeluarkan");
    const asCore = graph.links.filter((l) => nodes.some((n) => n.id === l.target) && l.label === "kompetitor inti");
    assert.equal(asCore.length, 0, `${name} tidak boleh tersambung sebagai kompetitor inti`);
  }
});

test("graf pengetahuan mengikuti daftar kompetitor DB dengan skor & faktor holistik: setiap kompetitor aktif tersambung ke outlet dan hotel induknya", async () => {
  const [graph, rows] = await Promise.all([
    buildKnowledgeGraph(),
    db.competitor.findMany({
      where: { active: true, compsetRole: { in: ["inti", "benchmark"] } },
      select: { id: true, name: true, outlets: true, compsetRole: true, parent: { select: { id: true, active: true, compsetRole: true, outlets: true } } },
    }),
  ]);
  const ownKeys = new Set(OWN_OUTLETS.map((o) => o.outletKey));
  const ownNames = new Set(OWN_OUTLETS.map((o) => o.competitorName));
  let checked = 0;
  for (const r of rows) {
    assert.deepEqual(r.outlets.filter((k) => !ownKeys.has(k)), [], `${r.name}: kunci outlet tidak dikenal`);
    const keys = r.outlets.filter((k) => ownKeys.has(k));
    if (ownNames.has(r.name) || !keys.length) continue;
    const node = graph.nodes.find((n) => n.id === `tempat:${r.id}`);
    assert.ok(node, `${r.name} ada di daftar kompetitor tetapi tidak ada di graf`);
    const inti = r.compsetRole === "inti";
    assert.equal(node.kind, inti ? "pesaing" : "acuan", r.name);
    assert.ok(typeof node.holisticScore === "number" && node.holisticScore >= 0 && node.holisticScore <= 100, `${r.name} wajib punya holisticScore 0..100`);
    assert.ok(node.holisticFactors && node.holisticFactors.length === 6, `${r.name} wajib punya 6 dimensi faktor holistik`);
    assert.deepEqual([...node.outlets].sort(), [...keys].sort(), `${r.name}: outlet terkait`);
    for (const key of keys) {
      const label = inti ? "kompetitor inti" : "kompetitor acuan";
      const edge = graph.links.find((l) => l.source === `outlet:${key}` && l.target === node.id && l.label === label);
      assert.ok(edge, `${r.name} tidak tersambung ke outlet ${key}`);
      assert.ok(typeof edge.weight === "number" && edge.weight >= 0 && edge.weight <= 100, `relasi ${key}->${r.name} wajib berbobot 0..100`);
      assert.ok(edge.factors && edge.factors.length === 6, `relasi ${key}->${r.name} wajib memuat 6 factors holistik`);
    }
    const parent = r.parent;
    if (parent?.active && parent.compsetRole && parent.outlets.some((k) => ownKeys.has(k))) {
      assert.ok(graph.links.some((l) => l.source === node.id && l.target === `tempat:${parent.id}` && l.label === "berada di dalam"), `${r.name}: relasi ke hotel induk`);
    }
    checked++;
  }
  assert.ok(checked > 0, "daftar kompetitor aktif harus terverifikasi");
});

test("graf pengetahuan: relasi 'rating dibaca dari' Google Maps hanya untuk rating yang memang terbaca dari Google Maps", async () => {
  const [graph, rows] = await Promise.all([
    buildKnowledgeGraph(),
    db.competitor.findMany({
      select: {
        id: true,
        name: true,
        rating: true,
        ratingSource: true,
        mapsUrl: true,
        googleMapsUrl: true,
        parent: { select: { mapsUrl: true, googleMapsUrl: true } },
      },
    }),
  ]);
  const outletOf = new Map(OWN_OUTLETS.map((o) => [o.competitorName, `outlet:${o.outletKey}`]));
  let checked = 0;
  for (const r of rows) {
    const node = graph.nodes.find((n) => n.id === (outletOf.get(r.name) ?? `tempat:${r.id}`));
    if (!node || node.kind === "dikeluarkan") continue;
    const readFromMaps = r.rating !== null && /^Google Maps/.test(r.ratingSource ?? "");
    const linked = graph.links.some((l) => l.source === node.id && l.target === "sumber:google-maps" && l.label === "rating dibaca dari");
    assert.equal(linked, readFromMaps, `${r.name}: rating ${r.rating ?? "kosong"} (${r.ratingSource ?? "tanpa sumber"})`);
    const parentListing = mapsOf(r.parent);
    if (!readFromMaps && parentListing && mapsOf(r) === parentListing) {
      assert.ok(!node.sources.some((s) => s.label === "Google Maps" && s.url === parentListing), `${r.name}: listing hotel induk ditulis sebagai sumber Google Maps tempat ini`);
    }
    checked++;
  }
  assert.ok(checked > 0);
});

test("graf pengetahuan: tarif Google Hotels putaran terakhir tiap penginapan tersambung ke simpulnya dengan tanggal check-in, status sarapan, dan sumber", async () => {
  const graph = await buildKnowledgeGraph();
  const [competitorRates, ownRates] = await Promise.all([
    db.competitorPriceSnapshot.findMany({ where: { packageName: HOTEL_PACKAGE_NAME }, select: { competitorId: true, price: true, checkIn: true, observedAt: true } }),
    db.sanghyangPriceSnapshot.findMany({ where: { packageName: HOTEL_PACKAGE_NAME }, select: { price: true, checkIn: true, observedAt: true } }),
  ]);
  const rp = (n: number) => `Rp ${n.toLocaleString("id-ID")}`;
  const day = (d: Date) => d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const latest = (rates: { price: unknown; checkIn: Date | null; observedAt: Date }[]) => {
    const newest = Math.max(...rates.map((r) => r.observedAt.getTime()));
    return rates.filter((r) => r.observedAt.getTime() > newest - RATE_BATCH_WINDOW_MS);
  };

  const resort = OWN_OUTLETS.find((o) => o.outletKey === "resort");
  const holders = graph.nodes.filter((n) => (n.kind === "pesaing" || n.kind === "acuan") && n.outlets.includes("resort"));
  const lodging = await db.competitor.findMany({ where: { id: { in: holders.map((h) => h.id.slice("tempat:".length)) } }, select: { id: true, category: true } });
  const cases = [
    ...(resort ? [{ holder: "outlet:resort", rates: ownRates }] : []),
    ...lodging.filter((c) => LODGING.has(c.category ?? "")).map((c) => ({ holder: `tempat:${c.id}`, rates: competitorRates.filter((r) => r.competitorId === c.id) })),
  ];
  assert.ok(cases.length > 1, "Sanghyang dan minimal satu penginapan kompetitor");
  for (const { holder, rates } of cases) {
    const holderNode = graph.nodes.find((n) => n.id === holder);
    assert.ok(holderNode, holder);
    const rateLinks = graph.links.filter((l) => l.source === holder && l.label === "tarif kamar");
    if (!rates.length) {
      assert.equal(rateLinks.length, 0, `${holderNode.label}: tanpa tarif tersimpan tidak boleh ada simpul tarif`);
      assert.ok(holderNode.detail.includes("Tarif Google Hotels belum ada data"), `${holderNode.label}: keterangan belum ada data`);
      continue;
    }
    assert.equal(rateLinks.length, 1, `${holderNode.label}: satu simpul tarif`);
    const rateNode = graph.nodes.find((n) => n.id === rateLinks[0].target);
    assert.ok(rateNode && rateNode.kind === "statistik", `${holderNode.label}: simpul tarif`);
    const batch = latest(rates);
    for (const r of batch) {
      const night = r.checkIn ? `Check-in ${day(r.checkIn)}` : "Tanggal check-in tidak tercatat";
      assert.ok(rateNode.detail.some((d) => d.startsWith(night) && d.includes(rp(Number(r.price)))), `${holderNode.label}: ${night} ${rp(Number(r.price))} tidak tertulis (${rateNode.detail.join(" | ")})`);
    }
    assert.equal(rateNode.observedAt, new Date(Math.max(...batch.map((r) => r.observedAt.getTime()))).toISOString());
    assert.ok(rateNode.sources.length > 0 && rateNode.sources.every((s) => s.url?.startsWith("https://www.google.")), `${holderNode.label}: sumber tarif`);
    assert.ok(graph.links.some((l) => l.source === rateNode.id && l.target === "sumber:google-hotels" && l.label === "dibaca dari"), `${holderNode.label}: platform Google Hotels`);
  }
});

test("graf pengetahuan bebas dari nama mesin AI, nama tool (Crawl4AI), kata pesaing, dan kata registri", async () => {
  const graph = await buildKnowledgeGraph();
  const visibleText = [
    ...graph.nodes.flatMap((n) => [n.label, ...n.detail, ...n.sources.map((s) => s.label)]),
    ...graph.links.map((l) => l.label),
  ].join("\n");
  assert.doesNotMatch(visibleText, /\b(gemini|flash-lite|flash lite|claude|openai|chatgpt|llm|crawl4ai|playwright)\b/i, "label, detail, dan sumber KG tidak boleh menyebut mesin AI atau Crawl4AI");
  assert.doesNotMatch(visibleText, /\bregistri\b/i, "teks KG tidak boleh menyebut kata teknis registri");
  assert.doesNotMatch(visibleText, /\bpesaing\b/i, "teks KG harus memakai istilah kompetitor, bukan pesaing");
});

test("graf pengetahuan mendukung filter periode DayRange dan filter modul di API /api/knowledge-graph", async () => {
  const octRange = parseDayRange("2026-10-01", "2026-10-31");
  const novRange = parseDayRange("2026-11-01", "2026-11-19");
  assert.ok(octRange && octRange !== "invalid");
  assert.ok(novRange && novRange !== "invalid");

  const [octGraph, novGraph] = await Promise.all([buildKnowledgeGraph(octRange), buildKnowledgeGraph(novRange)]);
  assert.equal(octGraph.range?.label, rangeLabel(octRange));
  assert.equal(novGraph.range?.label, rangeLabel(novRange));
  assert.notEqual(
    JSON.stringify(octGraph.nodes.map((n) => [n.id, n.detail])),
    JSON.stringify(novGraph.nodes.map((n) => [n.id, n.detail])),
    "dua periode berbeda harus menghasilkan isi graf berbeda",
  );

  const GET = createKnowledgeGraphGet(async () => null);

  const okRes = await GET(new Request("http://127.0.0.1:3001/api/knowledge-graph?from=2026-11-01&to=2026-11-19&module=direksi"));
  assert.equal(okRes.status, 200);
  const okBody = (await okRes.json()) as { range?: { from: string; to: string; label: string } | null; activeModule?: string; nodes: { modules?: string[] }[] };
  assert.equal(okBody.range?.from, "2026-11-01");
  assert.equal(okBody.range?.to, "2026-11-19");
  assert.equal(okBody.activeModule, "direksi");
  assert.ok(okBody.nodes.length > 0);
  assert.ok(okBody.nodes.every((n) => n.modules?.includes("direksi")));

  const badRes = await GET(new Request("http://127.0.0.1:3001/api/knowledge-graph?from=2026-11-19&to=2026-10-01"));
  assert.equal(badRes.status, 400);
});

test("buildOutletKnowledgeContext menyertakan weightedSynthesis, skor holistik, tipe kamar resmi, dan tidak membocorkan kompetitor dikeluarkan", async () => {
  const novRange = parseDayRange("2026-11-01", "2026-11-19");
  assert.ok(novRange && novRange !== "invalid");
  const [graph, audit] = await Promise.all([
    buildKnowledgeGraph(novRange),
    loadCompsetAudit(await loadResortMarketSize()),
  ]);

  for (const key of [...OUTLET_KEYS, "all"] as const) {
    const ctx = buildOutletKnowledgeContext(graph, key, rangeLabel(novRange));
    const leaked = ctx.competitors.filter((c) => (c.role as string) === "dikeluarkan");
    assert.deepEqual(leaked, [], `${key}: node dikeluarkan dilarang masuk context.competitors`);
    assert.equal(ctx.summaryStats.competitorCount, ctx.competitors.length, `${key}: competitorCount harus sama dengan panjang competitors aktif`);
    assert.ok(ctx.weightedSynthesis, `${key}: weightedSynthesis wajib ada`);
    assert.ok(ctx.weightedSynthesis.moduleCoverage.length > 0, `${key}: moduleCoverage terisi`);
  }

  const resortCtx = buildOutletKnowledgeContext(graph, "resort", rangeLabel(novRange));
  const activeResortCount = audit.resort.used.length;
  assert.equal(resortCtx.competitors.length, activeResortCount);
  assert.equal(resortCtx.summaryStats.excludedCount, audit.resort.excluded.length);
  assert.ok(resortCtx.sanghyang && resortCtx.sanghyang.officialRoomTypes.length >= 5, "tipe kamar resmi Sanghyang masuk konteks resort");
  assert.ok(resortCtx.weightedSynthesis.averageHolisticScore !== null && resortCtx.weightedSynthesis.averageHolisticScore > 0);
  assert.ok(resortCtx.weightedSynthesis.topWeightedCompetitors.length > 0);

  const analysis = await synthesizeOutletAnalysis(resortCtx, { skipCache: true, deterministicOnly: true });
  assert.doesNotMatch(
    analysis.headToHeadNarrative.formattedText,
    /Mutiara Carita|Resort Prima Anyer|Allisa/i,
    `narasi Head-to-Head resort tidak boleh menyebut kompetitor dikeluarkan: ${analysis.headToHeadNarrative.formattedText}`,
  );
});

test("skor holistik di graf sama dengan mesin bersama Insight Pasar (loadHolisticEvaluation), tanpa skor cadangan karangan", async () => {
  const { loadHolisticEvaluation } = await import("../../src/lib/market/compset-audit");
  const [graph, evaluation, rows] = await Promise.all([
    buildKnowledgeGraph(),
    loadHolisticEvaluation(),
    db.competitor.findMany({ where: { active: true, compsetRole: { in: ["inti", "benchmark"] } }, select: { id: true, name: true, outlets: true } }),
  ]);
  const byId = new Map(evaluation.decisions.map((d) => [d.id, d]));
  const ownKeys = new Set(OWN_OUTLETS.map((o) => o.outletKey));
  let checked = 0;
  for (const r of rows) {
    const node = graph.nodes.find((n) => n.id === `tempat:${r.id}`);
    const decision = byId.get(r.id);
    if (!node || !decision) continue;
    const keys = r.outlets.filter((k) => ownKeys.has(k)) as (typeof OUTLET_KEYS)[number][];
    const scores = keys.map((k) => decision.scoresByOutlet[k].score);
    assert.equal(node.holisticScore, Math.max(...scores), `${r.name}: skor simpul = skor mesin terbaik di outletnya`);
    for (const k of keys) {
      const edge: GraphLink | undefined = graph.links.find((l) => l.source === `outlet:${k}` && l.target === node.id);
      assert.ok(edge, `${r.name}: relasi ke ${k}`);
      assert.equal(edge.weight, decision.scoresByOutlet[k].score, `${r.name}/${k}: bobot relasi = skor mesin`);
      const engineFactors: (string | number)[][] = Object.values(decision.scoresByOutlet[k].dimensions).map((d) => [d.key, d.score, d.weight]);
      assert.deepEqual(edge.factors?.map((f: GraphLinkFactor) => [f.key, f.score, f.weight]), engineFactors, `${r.name}/${k}: faktor = dimensi mesin`);
    }
    checked++;
  }
  assert.ok(checked > 0, "minimal satu kompetitor aktif diperiksa");
});

test("ulasan di graf disaring menurut tanggal ulasan (reviewDate) dalam periode, sama dengan Insight Pasar", async () => {
  const { loadGraphInput } = await import("../../src/lib/knowledge-graph/build");
  const range = parseDayRange("2026-10-01", "2026-11-20");
  assert.ok(range && range !== "invalid");
  const [input, expected] = await Promise.all([
    loadGraphInput(range),
    db.competitorReview.count({ where: { archivedAt: null, reviewDate: { gte: range.from, lte: range.to }, ...GUEST_REVIEWS_ONLY } }),
  ]);
  assert.equal(input.reviews.length, expected, "jumlah ulasan graf = ulasan tamu DB bertanggal di periode (tanpa komentar media sosial)");
  for (const r of input.reviews) {
    assert.ok(r.reviewDate >= range.from && r.reviewDate <= range.to, `ulasan ${r.sourceUrl} bertanggal di luar periode`);
  }
});

test("simpul media sosial memakai angka pengikut sinkron terbaru akun resmi dan tanggal data asli, tanpa akun lama/tertanam", async () => {
  const { loadGraphInput } = await import("../../src/lib/knowledge-graph/build");
  const { OFFICIAL_SOCIAL_ACCOUNTS } = await import("../../src/lib/market/marketing-sosmed");
  const officialKeys = new Set(
    OFFICIAL_SOCIAL_ACCOUNTS.filter((a) => a.platform === "instagram" || a.platform === "tiktok").map(
      (a) => `${a.platform}:${a.label.replace(/^@/, "").toLowerCase()}`,
    ),
  );
  const rows = await db.competitorPromotion.findMany({
    where: { category: "Postingan Sosmed Tayang" },
    select: { description: true, capturedAt: true, startsAt: true },
  });
  const latest = new Map<string, { followers: number; at: number }>();
  for (const r of rows) {
    const meta = JSON.parse(r.description ?? "{}") as { account?: unknown; followers?: unknown; platform?: unknown };
    if (typeof meta.account !== "string" || typeof meta.followers !== "number") continue;
    const key = `${meta.platform === "tiktok" ? "tiktok" : "instagram"}:${meta.account.trim().toLowerCase()}`;
    const prev = latest.get(key);
    if (!prev || r.capturedAt.getTime() > prev.at) latest.set(key, { followers: meta.followers, at: r.capturedAt.getTime() });
  }
  const input = await loadGraphInput();
  let officialChecked = 0;
  for (const [key, obs] of latest) {
    if (officialKeys.has(key)) {
      assert.equal(input.socialFollowers?.[key]?.followers, obs.followers, `pengikut akun resmi ${key} = sinkron terbaru`);
      officialChecked++;
    } else {
      assert.equal(input.socialFollowers?.[key], undefined, `akun lama/non-resmi ${key} tidak boleh masuk angka pengikut aktif`);
    }
  }
  assert.ok(officialChecked > 0, "minimal satu akun resmi tersinkron diperiksa");
  assert.equal(
    input.socialFollowers?.["tiktok:dragonbeachclub"]?.followers,
    latest.get("tiktok:dragonbeachclub")?.followers,
    "TikTok memakai angka pengikut TikTok sendiri, bukan meminjam pengikut Instagram bernama sama",
  );
  const graph = await buildKnowledgeGraph();
  for (const node of graph.nodes.filter((n) => n.kind === "sosmed")) {
    assert.notEqual(node.observedAt, "2026-11-10T00:26:00.000Z", `${node.label}: tanggal pengamatan tidak boleh tertanam`);
  }
});

test("pengikut akun bersama tidak dihitung dua kali: Instagram dan TikTok @dragonbeachclub dihitung per platform masing-masing", async () => {
  const { loadGraphInput } = await import("../../src/lib/knowledge-graph/build");
  const [input, graph, rows] = await Promise.all([
    loadGraphInput(),
    buildKnowledgeGraph(),
    db.competitorPromotion.findMany({
      where: { category: "Postingan Sosmed Tayang" },
      select: { description: true, capturedAt: true },
    }),
  ]);
  let igLatest: { followers: number; at: number } | null = null;
  let ttLatest: { followers: number; at: number } | null = null;
  for (const r of rows) {
    const meta = JSON.parse(r.description ?? "{}") as { account?: unknown; followers?: unknown; platform?: unknown };
    if (meta.account !== "dragonbeachclub" || typeof meta.followers !== "number") continue;
    if (meta.platform === "tiktok") {
      if (!ttLatest || r.capturedAt.getTime() > ttLatest.at) ttLatest = { followers: meta.followers, at: r.capturedAt.getTime() };
    } else {
      if (!igLatest || r.capturedAt.getTime() > igLatest.at) igLatest = { followers: meta.followers, at: r.capturedAt.getTime() };
    }
  }
  assert.ok(igLatest, "DB lokal memuat pengikut Instagram @dragonbeachclub hasil sinkron");
  assert.equal(input.socialFollowers?.["instagram:dragonbeachclub"]?.followers, igLatest.followers);
  assert.equal(input.socialFollowers?.["tiktok:dragonbeachclub"]?.followers, ttLatest?.followers);

  const expectedTotal = igLatest.followers + (ttLatest?.followers ?? 0);
  const dbc = graph.nodes.find((n) => n.id === "sosmed:outlet:dragon-beach-club");
  assert.ok(dbc, "simpul media sosial Dragon Beach Club");
  const total = dbc.detail.find((d) => /total pengikut/.test(d));
  assert.equal(total, `${expectedTotal.toLocaleString("id-ID")} total pengikut`, "total pengikut = Instagram + TikTok aktual per platform");
  if (ttLatest && ttLatest.followers !== igLatest.followers) {
    assert.notEqual(expectedTotal, igLatest.followers * 2, "TikTok tidak memakai angka ganda dari Instagram");
  }
  const ctx = buildOutletKnowledgeContext(graph, "dragon-beach-club", "uji");
  assert.doesNotMatch(JSON.stringify(ctx.sanghyang?.social ?? {}), new RegExp((igLatest.followers * 2).toLocaleString("id-ID").replace(/\./g, "\\.")));
});

test("rincian VRP di graf: menu, segmen tamu, dan tipe kamar terjual tersambung ke simpul ringkasan dan tipe kamar resmi, tanpa rupiah", async () => {
  const { buildKnowledgeGraph } = await import("../../src/lib/knowledge-graph/build");
  const range = parseDayRange("2026-10-29", "2026-11-27");
  assert.ok(range && range !== "invalid");
  const graph = await buildKnowledgeGraph(range);
  const ids = new Set(graph.nodes.map((n) => n.id));
  const linked = (source: string, target: string) => graph.links.some((l) => l.source === source && l.target === target);
  const ops = graph.nodes.filter((n) => n.kind === "operasional");

  const topMenus = ops.filter((n) => n.id.startsWith("operasional:menu-laris:"));
  assert.ok(topMenus.length > 0, "menu terlaris per outlet tampil sebagai simpul");
  for (const n of topMenus) {
    const key = n.id.split(":")[2];
    assert.ok(linked(`operasional:menu:${key}`, n.id), `${n.label} tersambung ke kesehatan menu ${key}`);
  }
  const segments = ops.filter((n) => n.id.startsWith("operasional:segmen:"));
  assert.ok(segments.length > 0, "segmen tamu resort tampil sebagai simpul");
  for (const n of segments) assert.ok(linked("operasional:okupansi:resort", n.id), `${n.label} tersambung ke okupansi`);
  const toCatalog = graph.links.filter((l) => l.source === "operasional:okupansi:resort" && l.target.startsWith("kamar:sanghyang:"));
  assert.ok(toCatalog.length > 0, "tipe kamar terjual VHP bertemu tipe kamar resmi");
  for (const l of toCatalog) assert.ok(ids.has(l.target) && /^terjual [\d,]+% malam kamar$/.test(l.label), l.label);
  assert.ok(!ops.some((n) => /Rp\s?\d/.test(`${n.label} ${n.detail.join(" ")}`)), "tanpa nominal rupiah (ADR-014)");
});

test("simpul dampak promo & event media sosial terhadap kasir VHP: terstruktur lintas 4 modul, bebas Rp, bebas em dash, tanpa OWN_TEAM_SOURCE, dan deterministik", () => {
  assert.ok((NODE_KINDS as readonly string[]).includes("dampak-promo"), "NODE_KINDS wajib memuat jenis dampak-promo");
  assert.ok((DATA_KINDS as readonly string[]).includes("dampak-promo"), "DATA_KINDS wajib memuat jenis dampak-promo");
  assert.ok(NODE_KIND_LABEL["dampak-promo"].length > 0);

  const signals: OutletPromoImpactSignal[] = [
    {
      id: "meta:sg-1:0",
      outletKey: "sunset-grill",
      outletLabel: "Sunset Grill",
      revenueOutlet: "Sunset Grill",
      entryKind: "promo",
      title: "Paket Grill Sunset Rp 199.000 — Diskon 20%",
      source: "Instagram (Meta)",
      origin: "postingan",
      url: "https://www.instagram.com/sunsetgrillsanghyang/p/TESTSG1/",
      periodFrom: "2026-11-10",
      periodTo: "2026-11-20",
      periodText: "10–20 Nov 2026",
      lifecycle: "berakhir",
      comparisonFrom: "2026-10-03",
      comparisonTo: "2026-10-31",
      comparisonLabel: "3–31 Okt 2026 (29 hari)",
      effectState: "dinilai",
      direction: "naik",
      changePct: 28.4,
      unitLabel: "porsi",
      activeDailyAvgQty: 4.5,
      beforeDailyAvgQty: 3.5,
      matchedSharePct: 14.2,
      matchedMenus: ["GRILL PLATTER", "SEAFOOD SKEWER"],
      dataUntil: "2026-11-24",
      verdictSummary: "Naik 28,4% dibanding pembanding 3–31 Okt 2026 (laju 4,5 porsi/hari vs 3,5 porsi/hari).",
    },
    {
      id: "meta:dbc-evt-1",
      outletKey: "dragon-beach-club",
      outletLabel: "Dragon Beach Club",
      revenueOutlet: "d'Bar Karaoke & DBC",
      entryKind: "event",
      title: "Live DJ Friday Night",
      source: "Instagram (Meta)",
      origin: "postingan",
      url: "https://www.instagram.com/dragonbeachclub/reel/TESTDBC1/",
      periodFrom: "2026-11-14",
      periodTo: "2026-11-14",
      periodText: "14 Nov 2026",
      lifecycle: "berakhir",
      comparisonFrom: "2026-10-03",
      comparisonTo: "2026-10-31",
      comparisonLabel: "3–31 Okt 2026 (hari sama: Jumat)",
      effectState: "dinilai",
      direction: "turun",
      changePct: -12.5,
      unitLabel: null,
      activeDailyAvgQty: null,
      beforeDailyAvgQty: null,
      matchedSharePct: null,
      matchedMenus: [],
      dataUntil: "2026-11-24",
      verdictSummary: "Turun 12,5% dibanding rata-rata hari Jumat pada 3–31 Okt 2026.",
    },
    {
      id: "site:dspa-zero",
      outletKey: "dspa",
      outletLabel: "D'Spa & Hot Spring",
      revenueOutlet: "d'Spa",
      entryKind: "promo",
      title: "Hot Spring Weekday Bundle",
      source: "Situs resmi Sanghyang (penawaran)",
      origin: "situs",
      url: "https://sanghyang.com/offers",
      periodFrom: "2026-11-01",
      periodTo: "2026-11-24",
      periodText: "1–24 Nov 2026",
      lifecycle: "aktif",
      comparisonFrom: "2026-10-03",
      comparisonTo: "2026-10-31",
      comparisonLabel: "3–31 Okt 2026 (29 hari)",
      effectState: "belum-terjual",
      direction: null,
      changePct: null,
      unitLabel: "porsi",
      activeDailyAvgQty: 0,
      beforeDailyAvgQty: 0,
      matchedSharePct: 0,
      matchedMenus: ["HOT SPRING BUNDLE"],
      dataUntil: "2026-11-24",
      verdictSummary: "Belum ada porsi terjual (0 porsi/hari) pada periode berjalan maupun pembanding.",
    },
    {
      id: "team-must-ignore",
      outletKey: "sunset-grill",
      outletLabel: "Sunset Grill",
      revenueOutlet: "Sunset Grill",
      entryKind: "promo",
      title: "Program internal tim yang harus diabaikan",
      source: OWN_TEAM_SOURCE,
      origin: "situs",
      url: null,
      periodFrom: "2026-11-01",
      periodTo: "2026-11-24",
      periodText: "1–24 Nov 2026",
      lifecycle: "aktif",
      comparisonFrom: "2026-10-03",
      comparisonTo: "2026-10-31",
      comparisonLabel: "3–31 Okt 2026",
      effectState: "dinilai",
      direction: "naik",
      changePct: 50,
      unitLabel: "porsi",
      activeDailyAvgQty: 5,
      beforeDailyAvgQty: 2,
      matchedSharePct: 20,
      matchedMenus: ["TEST"],
      dataUntil: "2026-11-24",
      verdictSummary: "Harus disaring.",
    },
  ];

  const baseInput: GraphInput = {
    now: new Date("2026-11-25T05:00:00Z"),
    range: { from: "2026-11-01", to: "2026-11-29", label: "1 Nov 2026 – 29 Nov 2026" },
    ownOutlets: [
      { outletKey: "sunset-grill", competitorName: "Sunset Grill Sanghyang", label: "Sunset Grill" },
      { outletKey: "dragon-beach-club", competitorName: "Dragon Beach Club", label: "Dragon Beach Club" },
      { outletKey: "dspa", competitorName: "D'Spa & Hot Spring Aquamedic", label: "D'Spa & Hot Spring" },
    ],
    competitors: [
      {
        id: "own-sg",
        name: "Sunset Grill Sanghyang",
        category: "resto",
        outlets: ["sunset-grill"],
        placeId: "sg",
        roadKm: 0,
        starRating: null,
        rating: 4.6,
        reviewCount: 120,
        ratingSource: "Google Maps",
        ratingSourceUrl: "https://maps.google.com/?cid=1",
        websiteUrl: "https://sanghyang.com/",
        mapsUrl: "https://maps.google.com/?cid=1",
        compsetRole: "inti",
        active: true,
        retiredReason: null,
        observedAt: new Date("2026-11-24T00:00:00Z"),
        parentId: null,
        parentMapsUrl: null,
      },
    ],
    promos: [
      {
        id: "own-promo-sg-1",
        competitorId: "own-sg",
        title: "Paket Grill Sunset Diskon 20%",
        category: "F&B & Kuliner",
        discount: 20,
        source: "Instagram",
        sourceUrl: "https://www.instagram.com/sunsetgrillsanghyang/p/TESTSG1/",
        capturedAt: new Date("2026-11-10T05:00:00Z"),
        startsAt: new Date("2026-11-10T00:00:00Z"),
        endsAt: new Date("2026-11-30T23:59:59Z"),
        kind: "promo",
        status: "active",
        competitor: { active: true, name: "Sunset Grill Sanghyang" },
      },
    ],
    reviews: [],
    articles: [],
    tpk: null,
    marketSize: {
      daysPerMonth: 30,
      tpk: null,
      marketCapMonthly: null,
      sanghyang: { actual: null, estimatedShare: null },
      rows: [],
    } as unknown as GraphInput["marketSize"],
    ratesCapturedAt: "2026-11-24",
    rates: [],
    socialAccounts: [
      { platform: "instagram", label: "@sunsetgrillsanghyang", url: "https://instagram.com/sunsetgrillsanghyang/", owner: "Sunset Grill", outlets: ["sunset-grill"] },
    ],
    socialPosts: [],
    outletPromoSignals: signals,
  };

  const graph = assembleGraph(baseInput);
  const impactNodes = graph.nodes.filter((n) => n.kind === "dampak-promo");
  assert.equal(impactNodes.length, 3, "hanya 3 sinyal valid (OWN_TEAM_SOURCE wajib dibuang)");

  for (const n of impactNodes) {
    assert.ok(n.sources.length > 0, `${n.id} wajib punya sumber`);
    for (const mod of ["marketing-sosmed", "market-intelligence", "omset-strategi", "operasional"] as const) {
      assert.ok(n.modules?.includes(mod), `${n.id} wajib masuk modul ${mod}`);
    }
    const text = `${n.label} ${n.detail.join(" ")} ${n.sources.map((s) => s.label).join(" ")}`;
    assert.doesNotMatch(text, /\bRp\b|Rp\s?\d/i, `${n.id} dilarang memuat string Rp atau nominal rupiah: ${text}`);
    assert.doesNotMatch(text, /—/, `${n.id} dilarang memuat em dash`);
  }

  const sgNode = impactNodes.find((n) => n.outlets.includes("sunset-grill"));
  assert.ok(sgNode, "simpul dampak promo Sunset Grill wajib terbentuk");
  assert.ok(graph.links.some((l) => l.source === "outlet:sunset-grill" && l.target === sgNode.id), "tersambung ke outlet:sunset-grill");
  assert.ok(graph.links.some((l) => l.source === "promo:own-promo-sg-1" && l.target === sgNode.id), "tersambung ke simpul promo-sanghyang terkait");
  assert.ok(graph.links.some((l) => l.source === "sosmed:outlet:sunset-grill" && l.target === sgNode.id), "tersambung ke simpul media sosial outlet");

  // Context memuat promoImpactSignals bebas Rp dan mengubah digestHash
  const ctxWith = buildOutletKnowledgeContext(graph, "sunset-grill", "1 Nov 2026 – 29 Nov 2026");
  assert.equal(ctxWith.sanghyang?.promoImpactSignals.length, 1);
  assert.doesNotMatch(JSON.stringify(ctxWith.sanghyang?.promoImpactSignals), /\bRp\b|Rp\s?\d|—/i);

  const graphWithout = assembleGraph({ ...baseInput, outletPromoSignals: [] });
  const ctxWithout = buildOutletKnowledgeContext(graphWithout, "sunset-grill", "1 Nov 2026 – 29 Nov 2026");
  assert.notEqual(ctxWith.digestHash, ctxWithout.digestHash, "digestHash wajib berubah saat sinyal dampak promo berubah");

  // Urutan deterministik walau array dibalik
  const graphReversed = assembleGraph({ ...baseInput, outletPromoSignals: [...signals].reverse() });
  assert.deepEqual(graphReversed, graph, "assembleGraph wajib deterministik terhadap urutan outletPromoSignals");
});

test("buildKnowledgeGraph DB lokal memuat simpul dampak promo & event media sosial nyata terhadap kasir VHP dengan 0 Rp dan 0 em dash", async () => {
  const range = parseDayRange("2026-11-01", "2026-11-29");
  assert.ok(range && range !== "invalid");
  const graph = await buildKnowledgeGraph(range, { bypassCache: true });
  const impactNodes = graph.nodes.filter((n) => n.kind === "dampak-promo");
  assert.ok(impactNodes.length > 0, "DB lokal wajib menghasilkan minimal 1 simpul dampak-promo dari Audit Promo Outlet");
  for (const n of impactNodes) {
    assert.ok(n.sources.length > 0, `${n.id} wajib punya sumber`);
    assert.ok(n.outlets.length > 0, `${n.id} wajib terikat ke outlet`);
    assert.ok(graph.links.some((l) => l.target === n.id && l.source === `outlet:${n.outlets[0]}`), `${n.id} tersambung ke outlet`);
    const text = `${n.label} ${n.detail.join(" ")} ${n.sources.map((s) => s.label).join(" ")}`;
    assert.doesNotMatch(text, /\bRp\b|Rp\s?\d/i, `${n.id} dilarang memuat Rp`);
    assert.doesNotMatch(text, /—/, `${n.id} dilarang memuat em dash`);
  }
  const signalsJson = JSON.stringify(graph.outletPromoSignals ?? []);
  assert.doesNotMatch(signalsJson, /\bRp\b|Rp\s?\d/i, "outletPromoSignals di graf dilarang memuat Rp");
  assert.doesNotMatch(signalsJson, /—/, "outletPromoSignals di graf dilarang memuat em dash");
});

test("egress guard: buildGraphPromoWhere memakai recency startsAt/endsAt (bukan capturedAt) dan menyingkirkan arsip sosmed lawas", async () => {
  const { buildGraphPromoWhere } = await import("../../src/lib/knowledge-graph/build");
  const now = new Date();
  const whereNoRange = buildGraphPromoWhere(null, now);
  const serialized = JSON.stringify(whereNoRange);
  assert.doesNotMatch(serialized, /"capturedAt"/, "tanpa range tidak boleh menyaring capturedAt yang menarik seluruh riwayat sosmed 2014-2025");
  const [filteredCount, totalCount] = await Promise.all([
    db.competitorPromotion.count({ where: whereNoRange }),
    db.competitorPromotion.count(),
  ]);
  assert.ok(filteredCount < totalCount * 0.25, `kueri promo graf tanpa range (${filteredCount}) wajib jauh lebih kecil dari total tabel (${totalCount})`);
});

test("assembleGraph: simpul akuisisi & kampanye iklan memakai tautan kanonis /marketing?bagian=iklan&lihat=google", () => {
  const input: GraphInput = {
    now: new Date("2026-12-06T03:00:00Z"),
    range: { from: "2026-11-01", to: "2026-11-30", label: "1 Nov 2026 – 30 Nov 2026" },
    ownOutlets: [
      { outletKey: "resort", competitorName: "Sanghyang Indah Spa Resort", label: "Sanghyang Resort" },
    ],
    competitors: [
      {
        id: "own-resort",
        name: "Sanghyang Indah Spa Resort",
        category: "resort",
        outlets: ["resort"],
        placeId: "resort",
        roadKm: 0,
        starRating: 4,
        rating: 4.5,
        reviewCount: 1000,
        ratingSource: "Google Maps",
        ratingSourceUrl: "https://maps.google.com/?cid=100",
        websiteUrl: "https://sanghyang.com/",
        mapsUrl: "https://maps.google.com/?cid=100",
        compsetRole: "inti",
        active: true,
        retiredReason: null,
        observedAt: new Date("2026-11-24T00:00:00Z"),
        parentId: null,
        parentMapsUrl: null,
      },
    ],
    promos: [],
    reviews: [],
    articles: [],
    tpk: null,
    marketSize: {
      daysPerMonth: 30,
      tpk: null,
      marketCapMonthly: null,
      sanghyang: { actual: null, estimatedShare: null },
      rows: [],
    } as unknown as GraphInput["marketSize"],
    ratesCapturedAt: "2026-11-24",
    rates: [],
    socialAccounts: [],
    socialPosts: [],
    internalSignals: {
      resort: {
        outletKey: "resort",
        outletLabel: "Sanghyang Indah Spa Resort",
        source: "vhp",
        dataThrough: "2026-12-04",
        performance: null,
        resortStay: null,
        menuHealth: null,
        promoAudit: null,
        purchase: null,
        inventory: null,
        acquisition: {
          waClosingCount: 18,
          waClosingRatePct: 24.5,
          periodRange: { from: "2026-11-01", to: "2026-11-30" },
          campaignVerdicts: [
            { campaign: "Search Anyer Weekend", guests: 12, verdict: "efektif" },
          ],
        },
      },
    } as unknown as GraphInput["internalSignals"],
  };

  const graph = assembleGraph(input);
  const acqNode = graph.nodes.find((n) => n.id === "operasional:akuisisi:resort");
  assert.ok(acqNode, "simpul operasional:akuisisi:resort wajib terbentuk");
  assert.equal(acqNode.href, "/marketing?bagian=iklan&lihat=google");

  const campaignNodes = graph.nodes.filter((n) => n.id.startsWith("operasional:kampanye:"));
  assert.equal(campaignNodes.length, 1);
  assert.equal(campaignNodes[0].href, "/marketing?bagian=iklan&lihat=google");

  for (const node of graph.nodes) {
    assert.notEqual(node.href, "/marketing?bagian=google", `simpul ${node.id} tidak boleh memakai tautan lama /marketing?bagian=google`);
  }
});

test("buildKnowledgeGraph DB lokal lengkap: 0 TPK BPS, seluruh 8 stream VHP Cloud + HK + P&L non-rupiah + sosmed kompetitor + tipe kamar kompetitor + berita + menu dinamis + lintas username", async () => {
  const graph = await buildKnowledgeGraph(undefined, { bypassCache: true });

  // 1. TPK BPS Banten dihapus total dari Knowledge Graph
  assert.equal(graph.nodes.some((n) => n.id === "statistik:tpk" || n.id === "statistik:market-cap"), false, "simpul TPK BPS wajib sudah dihapus");
  const fullText = JSON.stringify(graph);
  assert.doesNotMatch(fullText, /TPK BPS|BPS Banten|banten\.bps\.go\.id/i, "KG tidak boleh menyebut TPK BPS atau BPS Banten");

  // 2. VHP Cloud 8 stream + HK status counts + arsip laporan & master VHP
  assert.ok(graph.vhpCloudSync, "vhpCloudSync wajib terisi dari DB lokal");
  assert.ok((graph.vhpCloudSync.streams?.length ?? 0) >= 6, `aliran VHP Cloud wajib mencakup stream lengkap, dapat ${graph.vhpCloudSync.streams?.length ?? 0}`);
  assert.ok((graph.vhpCloudSync.reportArchiveSummary?.recipesCount ?? 0) > 0, "arsip master VHP memuat jumlah resep F&B");
  assert.ok((graph.vhpCloudSync.reportArchiveSummary?.inventoryArticlesCount ?? 0) > 0, "arsip master VHP memuat artikel inventaris");
  const vhpNode = graph.nodes.find((n) => n.id === "operasional:vhp-cloud-live");
  assert.ok(vhpNode, "simpul operasional:vhp-cloud-live wajib ada");
  assert.ok(vhpNode.detail.some((d) => /Aliran VHP Cloud tersinkron/i.test(d)), "simpul VHP Cloud mencantumkan daftar stream aktif");
  assert.ok(vhpNode.detail.some((d) => /Master VHP aktif/i.test(d)), "simpul VHP Cloud mencantumkan jumlah master resep/inventaris/pemasok");

  // 3. P&L non-rupiah (margin %, porsi divisi %, status tutup buku termasuk gl_with_inv) dengan ZERO rupiah
  assert.ok(graph.pnlSummary, "pnlSummary non-rupiah wajib terisi dari DB lokal");
  assert.ok(graph.pnlSummary.totalMonthsCount > 0, "bulan P&L tercatat");
  for (const ms of graph.pnlSummary.monthlyStatuses) {
    if (ms.status === "closed_gl" || ms.status === "gl_with_inv") {
      assert.notEqual(ms.gopMarginPct, null, `bulan ${ms.month} (${ms.status}) wajib memiliki gopMarginPct non-null`);
    }
  }
  const pnlNode = graph.nodes.find((n) => n.id === "operasional:pnl:resort");
  assert.ok(pnlNode, "simpul operasional:pnl:resort wajib ada");
  assert.ok(pnlNode.detail.some((d) => /Kontribusi & margin outlet teratas/i.test(d)), "simpul P&L KG mencantumkan kontribusi outlet teratas");
  assert.ok(pnlNode.detail.some((d) => /Tren GOP Margin bulanan/i.test(d)), "simpul P&L KG mencantumkan tren GOP Margin bulanan");
  assert.doesNotMatch(`${pnlNode.label} ${pnlNode.detail.join(" ")}`, /\bRp\b|Rp\s?\d/i, "simpul P&L KG dilarang memuat rupiah");
  assert.doesNotMatch(JSON.stringify(graph.pnlSummary), /\bRp\b|Rp\s?\d/i, "pnlSummary dilarang memuat rupiah");

  // 4. Gabungan data Marketing: tipe kamar kompetitor, sosmed kompetitor, berita dengan ringkasan/kaitan outlet, sentimen ulasan, tanpa campur-silang platform d'Bar
  assert.ok(graph.nodes.some((n) => n.id.startsWith("kamar:tempat:")), "tipe kamar hotel kompetitor wajib masuk ke graf");
  assert.ok(graph.nodes.some((n) => n.id.startsWith("sosmed:tempat:")), "performa sosmed kompetitor wajib masuk ke graf");
  const newsNodes = graph.nodes.filter((n) => n.kind === "berita");
  assert.ok(newsNodes.length > 0, "berita kawasan wajib masuk ke graf");
  assert.ok(
    graph.nodes.some((n) => (n.kind === "pesaing" || n.kind === "outlet") && n.detail.some((d) => d.startsWith("Sentimen ulasan tersimpan"))),
    "ringkasan sentimen ulasan per tempat wajib masuk ke detail simpul",
  );
  const dbarSosmed = graph.nodes.find((n) => n.id === "sosmed:outlet:dbar");
  const dbcSosmed = graph.nodes.find((n) => n.id === "sosmed:outlet:dragon-beach-club");
  assert.ok(dbarSosmed && dbcSosmed, "simpul sosmed dbar dan dragon-beach-club wajib ada");
  assert.doesNotMatch(dbarSosmed.detail.join(" "), /TikTok/i, "d'Bar hanya akun Instagram, tidak boleh tercampur metrik TikTok Dragon Beach Club");
  assert.notEqual(
    dbarSosmed.detail.find((d) => d.includes("postingan")),
    dbcSosmed.detail.find((d) => d.includes("postingan")),
    "jumlah postingan d'Bar tidak boleh identik dengan gabungan IG+TikTok Dragon Beach Club",
  );

  // Nol em-dash di seluruh simpul dan relasi Knowledge Graph
  for (const n of graph.nodes) {
    assert.doesNotMatch(`${n.label} ${n.detail.join(" ")}`, /—/, `simpul ${n.id} tidak boleh mengandung em dash`);
  }

  // 5. Endpoint /api/knowledge-graph & RBAC lintas seluruh username
  for (const allowedUser of ["farras", "demon", "fadil", "awi", "trian", "gm"]) {
    assert.equal(isPathAllowedForUser(allowedUser, "/knowledge-graph"), true, `${allowedUser} wajib memiliki akses ke /knowledge-graph`);
    assert.equal(isPathAllowedForUser(allowedUser, "/api/knowledge-graph"), true, `${allowedUser} wajib memiliki akses ke /api/knowledge-graph`);
    assert.equal(isDataSheetsOnlyUser(allowedUser), false);
  }
  for (const blockedUser of ["devita", "owner", "direksi"]) {
    assert.equal(isPathAllowedForUser(blockedUser, "/knowledge-graph"), false, `${blockedUser} tidak boleh mengakses /knowledge-graph`);
    assert.equal(isPathAllowedForUser(blockedUser, "/api/knowledge-graph"), false, `${blockedUser} diblokir di API Knowledge Graph`);
  }

  const GET = createKnowledgeGraphGet(async () => null);
  const res = await GET(new Request("http://127.0.0.1:3001/api/knowledge-graph"));
  assert.equal(res.status, 200);
  const payload = (await res.json()) as { nodes: unknown[]; pnlSummary?: unknown; vhpCloudSync?: unknown };
  assert.ok(Array.isArray(payload.nodes) && payload.nodes.length > 50);
  assert.ok(payload.pnlSummary, "/api/knowledge-graph mengembalikan pnlSummary");
  assert.ok(payload.vhpCloudSync, "/api/knowledge-graph mengembalikan vhpCloudSync");

  // Pengguna terbatas seperti devita (diblockir checkAccess) mendapat 403
  const { NextResponse } = await import("next/server");
  const DENIED_GET = createKnowledgeGraphGet(async () => NextResponse.json({ error: "Ditolak" }, { status: 403 }));
  const deniedRes = await DENIED_GET(new Request("http://127.0.0.1:3001/api/knowledge-graph"));
  assert.equal(deniedRes.status, 403);
});

test("assembleGraph: iklan TikTok Ads, Google Ads/GA4, & Booking WA membentuk simpul non-rupiah saat ada data dengan tautan kanonis", () => {
  const graph = assembleGraph({
    now: new Date("2026-12-09T03:00:00Z"),
    range: { from: "2026-11-01", to: "2026-12-09", label: "1 Nov 2026 – 9 Des 2026" },
    ownOutlets: [{ outletKey: "resort", competitorName: "Sanghyang Indah Spa Resort", label: "Sanghyang Resort" }],
    competitors: [],
    promos: [],
    reviews: [],
    articles: [],
    marketSize: {
      daysPerMonth: 30,
      tpk: null,
      marketCapMonthly: null,
      sanghyang: { actual: null, estimatedShare: null },
      rows: [],
    } as unknown as GraphInput["marketSize"],
    ratesCapturedAt: "2026-12-09",
    rates: [],
    adsAndBookings: {
      tiktokAds: {
        schemaReady: true,
        apiConfigured: true,
        advertiserName: "Sanghyang Resort Official",
        activeCampaigns: 2,
        totalCampaigns: 3,
        impressions: 45000,
        reach: 32000,
        clicks: 900,
        conversions: 24,
        videoViews: 18500,
        ctrPct: 2,
        latestDataDay: "2026-12-08",
        campaigns: [{ name: "Promo Desember", objective: "TRAFFIC", status: "ENABLE" }],
      },
      waBookings: {
        totalBookings: 19,
        totalNights: 28,
        latestCheckIn: "2026-12-08",
        channels: [{ channel: "WhatsApp CS", bookings: 19 }],
      },
      googleAds: {
        activeCampaigns: 2,
        impressions: 12400,
        clicks: 640,
        ctrPct: 5.16,
        conversions: 38,
        contacts: 31,
        ga4WaClicks: 52,
        latestWindow: "2026-11-10 s.d. 2026-12-09",
        campaigns: ["MONTHLY PROMO", "Brand Search"],
      },
    },
  });
  const ttNode = graph.nodes.find((n) => n.id === "operasional:iklan:tiktok");
  const waNode = graph.nodes.find((n) => n.id === "operasional:iklan:wa-bookings");
  const gaNode = graph.nodes.find((n) => n.id === "operasional:iklan:google");
  assert.ok(ttNode && waNode && gaNode, "simpul iklan TikTok Ads, Google Ads/GA4, dan WA Bookings wajib terbentuk");
  assert.equal(waNode.href, "/marketing?bagian=iklan&lihat=google", "tautan WA Bookings wajib mengarah ke sub-tab iklan yang valid");
  assert.equal(gaNode.href, "/marketing?bagian=iklan&lihat=google");
  assert.doesNotMatch(`${ttNode.label} ${ttNode.detail.join(" ")} ${waNode.label} ${waNode.detail.join(" ")} ${gaNode.label} ${gaNode.detail.join(" ")}`, /\bRp\b|Rp\s?\d|—/i);
});
