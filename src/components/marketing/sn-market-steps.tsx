"use client";

import { Fragment, useMemo, useState } from "react";
import {
  Bath,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Hotel,
  Scale,
  Sparkles,
  Tv,
  Users,
  Waves,
  type LucideIcon,
} from "lucide-react";
import {
  fmtRupiah,
  type SnBreakfastOfferPoint,
  type SnCheapestRow,
  type SnCompetitorComparison,
  type SnEvidencePoint,
  type SnFnbMatrixEntry,
  type SnHotelMatrixEntry,
  type SnOutletMatrix,
  type SnSourceRef,
} from "@/lib/marketing/market-intelligence-types";
import { cn } from "@/lib/utils";
import {
  SnBreakfastBadge,
  SnExtLink,
  SnFnbDetailModal,
  SnHotelDetailModal,
  SnOfficialPrice,
  SnOtaSides,
  SnPhotoGalleryModal,
  checkInLabel,
  sanitizeCompsetDisplayText,
} from "./sn-competitor-detail-modal";

const DETAIL_MAX_CHARS = 420;

const ROOM_CATEGORY_LABEL: Record<string, string> = {
  standard: "Kamar standar",
  suite: "Suite",
  villa: "Villa",
  condo: "Condo",
  cottage: "Cottage",
};

const RESORT_SUMMARY_COLUMNS = [
  { key: "tempat", label: "Tempat", widthClass: "w-[25%]" },
  { key: "kamar-luas", label: "Kamar & Luas", widthClass: "w-[14%]" },
  { key: "tarif", label: "Tarif Kamar (Biasa / Akhir Pekan)", widthClass: "w-[26%]" },
  { key: "rating", label: "Rating Google", widthClass: "w-[13%]" },
  { key: "fasilitas", label: "Fasilitas & Gaya", widthClass: "w-[22%]" },
] as const;

const RESORT_ROOM_DETAIL_COLUMNS = [
  { key: "tipe", label: "Tipe Kamar", widthClass: "w-[25%]" },
  { key: "luas", label: "Luas", widthClass: "w-[12%]" },
  { key: "resmi", label: "Tarif Situs Resmi", widthClass: "w-[24%]" },
  { key: "ota", label: "Tarif OTA Termurah", widthClass: "w-[24%]" },
  { key: "fasilitas", label: "Fasilitas Kamar", widthClass: "w-[15%]" },
] as const;

const FNB_SUMMARY_COLUMNS = [
  { key: "tempat", label: "Tempat", widthClass: "w-[25%]" },
  { key: "rating", label: "Rating Google", widthClass: "w-[13%]" },
  { key: "kisaran", label: "Kisaran Menu / Paket", widthClass: "w-[18%]" },
  { key: "rincian", label: "Rincian Menu & Harga", widthClass: "w-[23%]" },
  { key: "fasilitas", label: "Fasilitas & Suasana", widthClass: "w-[21%]" },
] as const;

const GENERIC_MATCH_LABEL = "padanan umum: jenis ikan tidak disebut";

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function cleanLine(text: string | null | undefined): string {
  return sanitizeCompsetDisplayText(text);
}

function isMissingLabel(text: string | null | undefined): boolean {
  const cleaned = cleanLine(text).toLowerCase();
  return !cleaned || cleaned === "belum ada data" || cleaned === "-";
}

function splitRateLabel(raw: string | null | undefined): { weekday: string; weekend: string } | null {
  const text = cleanLine(raw);
  if (!text) return null;
  const idx = text.indexOf(" / ");
  if (idx < 0) return null;
  const weekday = text.slice(0, idx).trim();
  const weekend = text.slice(idx + 3).trim();
  return weekday && weekend ? { weekday, weekend } : null;
}

function splitRatingLabel(raw: string | null | undefined): { score: string; count: string } | null {
  const text = cleanLine(raw);
  const m = text.match(/^([\d.,]+)\s*(\([^)]+\))$/);
  return m ? { score: m[1], count: m[2] } : null;
}

function joinPlaceMeta(parts: Array<string | null | undefined>): string {
  const meaningful = parts.map((p) => cleanLine(p)).filter((p) => p && !isMissingLabel(p));
  if (meaningful.length > 0) return meaningful.join(" · ");
  return parts.some((p) => cleanLine(p)) ? "Belum ada data" : "";
}

function joinUniqueSentences(parts: Array<string | null | undefined>): string {
  const chosen: string[] = [];
  for (const raw of parts) {
    const cleaned = cleanLine(raw);
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (chosen.some((existing) => existing.toLowerCase().includes(lower) || lower.includes(existing.toLowerCase()))) {
      continue;
    }
    chosen.push(/[.!?]$/.test(cleaned) ? cleaned : `${cleaned}.`);
  }
  return chosen.join(" ");
}

function dedupeSources(sources: SnSourceRef[]): SnSourceRef[] {
  const seen = new Set<string>();
  const out: SnSourceRef[] = [];
  for (const s of sources) {
    const label = cleanLine(s.label);
    const url = s.url?.trim() || null;
    if (!label && !url) continue;
    const key = (url ?? label).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...s, label: label || (url ? hostOf(url) : ""), url });
  }
  return out;
}

function FacilityBadge({ icon: Icon, label, title }: { icon: LucideIcon; label: string; title?: string }) {
  return (
    <span
      title={title}
      className="inline-flex items-center gap-1 rounded-full border border-cream-300 bg-cream-50 px-2.5 py-0.5 text-[10px] font-semibold text-navy-800"
    >
      <Icon className="h-3 w-3 text-navy-700" aria-hidden />
      {label}
    </span>
  );
}

function CardThumbnail({ url, alt }: { url: string; alt: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="shrink-0">
      {/* eslint-disable-next-line @next/next/no-img-element -- foto eksternal berizin */}
      <img
        src={url}
        alt={alt}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setBroken(true)}
        className="h-14 w-20 shrink-0 rounded-xl border border-cream-300 object-cover"
      />
    </a>
  );
}

function isNoisyDetailItem(text: string): boolean {
  return (
    /kutipan situs resmi\s*\(bahasa inggris\)/i.test(text) ||
    /^deskripsi tempat\s*:/i.test(text) ||
    /^merek\s+.+data resmi dari/i.test(text) ||
    /^(?:alamat\s+\S+\s+di\s+)?jl\./i.test(text) ||
    /^\d+\s+kamar\s+menurut\s+data\s+resmi/i.test(text) ||
    /^bintang\s+\d+\s+menurut\s+data\s+resmi/i.test(text)
  );
}

function shortenOtaPriceLine(text: string): string {
  if (!/^Tarif OTA termurah/i.test(text)) return text;
  const colonIdx = text.indexOf(":");
  if (colonIdx < 0) return text;
  const tail = text
    .slice(colonIdx + 1)
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return tail ? `Tarif OTA termurah: ${tail}` : text;
}

function pickCleanEvidence(
  items: SnEvidencePoint[] | undefined,
  prefer: (item: SnEvidencePoint) => boolean,
  alreadyShownLower: string,
): string | null {
  if (!items || items.length === 0) return null;
  const valid = items
    .map((item) => ({ item, text: cleanLine(item.text) }))
    .filter(({ text }) => {
      if (!text || isNoisyDetailItem(text)) return false;
      const lower = text.toLowerCase();
      return !alreadyShownLower || (!alreadyShownLower.includes(lower) && !lower.includes(alreadyShownLower));
    });
  if (valid.length === 0) return null;
  const picked = valid.find(({ item }) => prefer(item)) ?? valid[0];
  return picked.item.basis === "harga" ? shortenOtaPriceLine(picked.text) : picked.text;
}

function capOneParagraph(sentences: string[], maxChars = DETAIL_MAX_CHARS): string {
  let out = "";
  for (const s of sentences) {
    const clean = s.replace(/\s+/g, " ").replace(/\.{2,}$/, ".").trim();
    if (!clean) continue;
    const withDot = /[.!?]$/.test(clean) ? clean : `${clean}.`;
    const candidate = out ? `${out} ${withDot}` : withDot;
    if (candidate.length <= maxChars) {
      out = candidate;
    } else if (!out) {
      out = `${withDot.slice(0, maxChars - 1).replace(/\s+\S*$/, "")}.`;
      break;
    } else {
      break;
    }
  }
  return out;
}

/** Merangkum seluruh catatan bukti perbandingan menjadi maksimal 1 paragraf singkat tanpa daftar panjang atau kutipan mentah. */
export function summarizeComparisonDetail(
  comp: SnCompetitorComparison,
  isOwn: boolean,
  alreadyShownSummary = "",
): string {
  const ev = comp.evidence;
  const shownLower = cleanLine(alreadyShownSummary).toLowerCase();

  const strengthText = pickCleanEvidence(
    ev?.strengths,
    (it) => it.basis === "rating" || it.basis === "ulasan",
    shownLower,
  );
  const gapText = pickCleanEvidence(
    ev?.gaps,
    (it) => /soal\s+|terkait\s+|keluhan.+:/i.test(it.text) || it.text.length > 24,
    shownLower,
  );
  const opportunityText = !isOwn
    ? pickCleanEvidence(ev?.opportunities, () => true, shownLower)
    : null;
  const observedText = opportunityText
    ? null
    : pickCleanEvidence(ev?.observed, (it) => it.basis === "harga", shownLower);

  const unique = joinUniqueSentences([strengthText, gapText, opportunityText ?? observedText]);
  if (unique) {
    const parts = unique.split(/(?<=[.!?])\s+/).slice(0, 3);
    return capOneParagraph(parts);
  }

  const fallback = pickCleanEvidence(
    [...(ev?.strengths ?? []), ...(ev?.gaps ?? []), ...(ev?.observed ?? [])],
    () => true,
    "",
  );
  return fallback ? capOneParagraph([fallback]) : "";
}

function compactSourceLabel(s: SnSourceRef): string {
  const raw = cleanLine(s.label);
  if (/ulasan google/i.test(raw)) return "Ulasan Google";
  if (/rating google|google maps/i.test(raw)) return "Google Maps";
  if (/google travel/i.test(raw)) return "Google Travel";
  if (/situs resmi/i.test(raw)) return "Situs resmi";
  return raw || (s.url ? hostOf(s.url) : "");
}

function compactSources(sources: SnSourceRef[]): Array<{ label: string; url: string | null }> {
  const seen = new Set<string>();
  const out: Array<{ label: string; url: string | null }> = [];
  for (const s of dedupeSources(sources)) {
    const label = compactSourceLabel(s);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label, url: s.url ?? null });
    if (out.length >= 4) break;
  }
  return out;
}

/** Kartu profil ringkas untuk unit bisnis Sanghyang dan kompetitor dengan ringkasan detail maksimal 1 paragraf. */
export function SnComparisonCard({
  comp,
  ratingInfo,
}: {
  comp: SnCompetitorComparison;
  ratingInfo?: { rating: number | null; reviewCount?: number | null };
}) {
  const displayName = comp.name ?? comp.competitorName;
  const isOwn = Boolean(comp.isSanghyang || displayName.toLowerCase().includes("sanghyang"));
  const subtitle = comp.parentName ? `Outlet di dalam ${comp.parentName}` : null;
  const specs = comp.specs;
  const fac = specs?.facilities;
  const photos = specs?.visual?.photoUrls ?? [];

  const facilityPills: Array<{ key: string; icon: LucideIcon; label: string; title?: string }> = [];
  if (specs?.roomCount != null) {
    facilityPills.push({ key: "rooms", icon: Hotel, label: `${specs.roomCount} Kamar` });
  }
  if (fac?.roomSizeRangeLabel) {
    facilityPills.push({ key: "size", icon: Hotel, label: `Luas ${fac.roomSizeRangeLabel}` });
  }
  if (fac?.hotSpring === true) {
    facilityPills.push({ key: "hotspring", icon: Sparkles, label: "Air Panas Alami", title: fac.hotSpringNote ?? undefined });
  }
  if (fac?.smartTv === true) {
    facilityPills.push({ key: "tv", icon: Tv, label: "Smart TV", title: fac.smartTvNote ?? undefined });
  } else if (fac?.smartTv === false) {
    facilityPills.push({ key: "tv", icon: Tv, label: "TV Layar Datar", title: fac.smartTvNote ?? undefined });
  }
  if (fac?.bathtub === true) {
    facilityPills.push({ key: "bathtub", icon: Bath, label: "Bathtub", title: fac.bathtubNote ?? undefined });
  }
  if (fac?.infinityPool === true) {
    facilityPills.push({
      key: "pool",
      icon: Waves,
      label: fac.poolType ? "Infinity / Sea Pool" : "Kolam Renang",
      title: fac.poolType ?? undefined,
    });
  }
  const topPills = facilityPills.slice(0, 5);

  const primaryNarrative = joinUniqueSentences([fac?.usp, specs?.visual?.ambience ?? specs?.visual?.designStyle]);
  const fallbackNarrative = primaryNarrative
    ? ""
    : joinUniqueSentences([comp.evidence?.strengths?.[0]?.text, comp.evidence?.observed?.[0]?.text]);
  const summaryParagraph = primaryNarrative || fallbackNarrative;

  const detailParagraph = summarizeComparisonDetail(comp, isOwn, summaryParagraph);
  const allSources = compactSources([
    ...(specs?.sources ?? []),
    ...(comp.evidence?.strengths ?? []).flatMap((item) => item.sources ?? []),
    ...(comp.evidence?.gaps ?? []).flatMap((item) => item.sources ?? []),
    ...(comp.evidence?.opportunities ?? []).flatMap((item) => item.sources ?? []),
    ...(comp.evidence?.observed ?? []).flatMap((item) => item.sources ?? []),
  ]);

  return (
    <article
      className={cn(
        "space-y-2.5 rounded-xl border p-3.5",
        isOwn
          ? "border-cream-300 border-l-4 border-l-lemon bg-cream-50/80"
          : "border-cream-200 bg-cream-50/40",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-cream-200 pb-2">
        <div className="flex min-w-0 items-start gap-2">
          {isOwn ? (
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-navy-800" aria-hidden />
          ) : (
            <Users className="mt-0.5 h-4 w-4 shrink-0 text-navy-700" aria-hidden />
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h4 className="text-sm font-bold text-navy-900">{displayName}</h4>
              {isOwn && (
                <span className="shrink-0 rounded-full border border-navy-900/15 bg-lemon px-2 py-0.5 text-[10px] font-bold text-navy-900">
                  Sanghyang
                </span>
              )}
            </div>
            <p className="text-[11px] text-navy-500">
              {subtitle ?? comp.outletName}
              {typeof specs?.roadKm === "number" && !isOwn ? ` · ${specs.roadKm.toFixed(1)} km` : ""}
              {typeof specs?.starRating === "number" ? ` · Bintang ${specs.starRating}` : ""}
              {typeof ratingInfo?.rating === "number"
                ? ` · Rating ${ratingInfo.rating.toFixed(1)}${ratingInfo.reviewCount ? ` (${ratingInfo.reviewCount.toLocaleString("id-ID")})` : ""}`
                : ""}
            </p>
          </div>
        </div>

        {(specs?.websiteUrl || specs?.mapsUrl) && (
          <div className="flex shrink-0 items-center gap-2.5 text-[11px] font-semibold text-navy-700">
            {specs?.websiteUrl && <SnExtLink href={specs.websiteUrl}>Situs Resmi</SnExtLink>}
            {specs?.mapsUrl && <SnExtLink href={specs.mapsUrl}>Maps</SnExtLink>}
          </div>
        )}
      </div>

      {topPills.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {topPills.map((pill) => (
            <FacilityBadge key={pill.key} icon={pill.icon} label={pill.label} title={pill.title} />
          ))}
        </div>
      )}

      {summaryParagraph && <p className="line-clamp-3 text-xs leading-relaxed text-navy-700">{summaryParagraph}</p>}

      {photos.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-0.5">
          {photos.slice(0, 3).map((url, idx) => (
            <CardThumbnail key={`${url}-${idx}`} url={url} alt={`${displayName} galeri ${idx + 1}`} />
          ))}
        </div>
      )}

      {(detailParagraph || allSources.length > 0) && (
        <details className="border-t border-cream-200 pt-2 text-xs">
          <summary className="cursor-pointer select-none text-[11px] font-semibold text-navy-700 hover:text-navy-950">
            Ringkasan detail
          </summary>
          <div className="mt-2 space-y-1.5">
            {detailParagraph && <p className="text-xs leading-relaxed text-navy-700">{detailParagraph}</p>}
            {allSources.length > 0 && (
              <p className="text-[10px] text-navy-500">
                Sumber:{" "}
                {allSources.map((s, idx) => (
                  <span key={`${s.label}-${idx}`}>
                    {idx > 0 ? " · " : ""}
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noreferrer" className="underline hover:text-navy-900">
                        {s.label}
                      </a>
                    ) : (
                      s.label
                    )}
                  </span>
                ))}
              </p>
            )}
          </div>
        </details>
      )}
    </article>
  );
}

function cheapestVerdict(label: string, own?: SnCheapestRow | null, rival?: SnCheapestRow | null): string {
  if (!own && !rival) return `${label}: belum ada tarif.`;
  if (!rival) return `${label}: hanya tarif Sanghyang yang terpantau (${own!.priceLabel}).`;
  if (!own) return `${label}: tarif Sanghyang belum terpantau; kompetitor termurah ${rival.hotelName} ${rival.priceLabel}.`;
  if (own.price <= rival.price) return `${label}: Sanghyang termurah (${own.priceLabel}); kompetitor termurah ${rival.hotelName} ${rival.priceLabel}.`;
  const gap = rival.diffPercent != null ? `, ${Math.abs(rival.diffPercent).toLocaleString("id-ID")}% lebih murah dari Sanghyang` : "";
  return `${label}: termurah ${rival.hotelName} ${rival.priceLabel}${gap} (Sanghyang ${own.priceLabel}).`;
}

function CheapestBreakfastOffers({
  offers,
}: {
  offers: { withBreakfast: SnBreakfastOfferPoint | null; withoutBreakfast: SnBreakfastOfferPoint | null };
}) {
  const line = (label: string, offer: SnBreakfastOfferPoint | null) =>
    offer ? (
      <span className="block">
        {label} <span className="tabular-nums font-semibold">{fmtRupiah(offer.price)}</span> via {offer.otaName}, check-in{" "}
        {checkInLabel(offer.checkIn)}
      </span>
    ) : null;
  if (!offers.withBreakfast && !offers.withoutBreakfast) return null;
  return (
    <span className="mt-1 block text-[10px] leading-snug text-navy-600">
      {line("Dengan sarapan", offers.withBreakfast)}
      {line("Tanpa sarapan", offers.withoutBreakfast)}
    </span>
  );
}

/** Matriks Harga Kamar & Resort 5 kolom ringkas sejajar dengan sub-tabel rincian tipe kamar + Tarif Termurah + Modal Detail & Foto. */
export function SnResortMatrixSection({ matrix }: { matrix: SnOutletMatrix }) {
  const entries = matrix.hotelEntries ?? [];
  const totalRoomTypes = entries.reduce((sum, h) => sum + h.roomTypes.length, 0);
  const hasOtherNightOfficial = entries.some((h) =>
    h.roomTypes.some(
      (rt) =>
        rt.officialRate &&
        (rt.officialRate.weekdayOtherNightPrice != null || rt.officialRate.weekendOtherNightPrice != null),
    ),
  );
  const [showAllSubRows, setShowAllSubRows] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [detailHotel, setDetailHotel] = useState<SnHotelMatrixEntry | null>(null);
  const [photoHotel, setPhotoHotel] = useState<SnHotelMatrixEntry | null>(null);

  const isExpanded = (id: string) => (showAllSubRows ? !collapsed[id] : Boolean(collapsed[id]));
  const toggleHotel = (id: string) => setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));

  const cheapestPriceForStay = (stay: "weekday" | "weekend") => {
    const rows = (matrix.cheapestComparison?.rows ?? []).filter((r) => r.stay === stay);
    return rows.length ? Math.min(...rows.map((r) => r.price)) : null;
  };

  return (
    <section className="space-y-4 border-t border-cream-200 pt-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-1.5 text-lg font-semibold text-navy-900">
            <Scale className="h-4 w-4 text-navy-800" aria-hidden />
            Ringkasan Kompetitor: {matrix.outletName} ({entries.length} tempat)
          </h4>
          <p className="text-xs leading-relaxed text-navy-600">
            Klik panah pada tiap tempat untuk membuka rincian tipe kamar dan tarif, atau klik Lihat detail lengkap untuk
            ringkasan dan foto.
            {hasOtherNightOfficial ? " Harga situs resmi yang malamnya beda dengan tarif OTA ditandai dan tidak dihitung." : null}
          </p>
          {matrix.ratesWindowNote && <p className="text-[11px] text-navy-500">{cleanLine(matrix.ratesWindowNote)}</p>}
        </div>
        {totalRoomTypes > 0 && (
          <button
            type="button"
            onClick={() => {
              setShowAllSubRows((v) => !v);
              setCollapsed({});
            }}
            className="shrink-0 rounded-full border border-cream-300 bg-transparent px-3.5 py-1.5 text-xs font-semibold text-navy-800 hover:border-navy-700"
          >
            {showAllSubRows ? "Ringkas sub-baris tipe kamar" : `Tampilkan semua tipe kamar (${totalRoomTypes})`}
          </button>
        )}
      </div>

      <div className="relative overflow-x-auto border-y border-cream-200">
        <table className="table-compact w-full min-w-[680px] table-fixed text-left text-xs">
          <caption className="sr-only">
            Ringkasan kompetitor Kamar &amp; Resort: Sanghyang dan kompetitor aktif, dengan rincian tipe kamar situs resmi dan OTA termurah.
          </caption>
          <thead>
            <tr>
              {RESORT_SUMMARY_COLUMNS.map((col) => (
                <th key={col.key} scope="col" className={col.widthClass}>
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-cream-200">
            {entries.map((h) => {
              const open = isExpanded(h.competitorId);
              const own = h.role === "sanghyang";
              const roomTypes = h.roomTypes ?? [];
              const multiCount = roomTypes.filter((rt) => (rt.bedrooms ?? 0) >= 2).length;
              const visualPhotos = h.specs?.visual?.photoUrls ?? [];
              const photoBtnCount = visualPhotos.length;
              const rowBg = own ? "bg-emerald-50/75" : open ? "bg-cream-100/70" : "bg-cream-50/50";
              const placeMeta = joinPlaceMeta([h.starLabel, h.distanceLabel]);
              const areaLabel = cleanLine(h.areaSummaryLabel) || "Belum ada data";
              const areaNumeric = !isMissingLabel(areaLabel);
              const roomCountMissing = isMissingLabel(h.roomCountLabel);
              const ratePair = splitRateLabel(h.otaRateLabel);
              const ratingParts = splitRatingLabel(h.ratingLabel);
              const designStyle = cleanLine(h.designStyleLabel);
              const hasDesignStyle = !isMissingLabel(designStyle);

              return (
                <Fragment key={h.competitorId}>
                  <tr className={cn("border-t border-cream-300", rowBg)} data-row="tempat">
                    <th
                      scope="row"
                      className="border-b border-cream-200 px-2.5 py-2.5 text-left align-top font-normal break-words"
                    >
                      <div className="flex items-start gap-1.5">
                        {roomTypes.length > 0 && (
                          <button
                            type="button"
                            onClick={() => toggleHotel(h.competitorId)}
                            aria-expanded={open}
                            aria-label={`${open ? "Tutup" : "Buka"} rincian tipe kamar ${h.name}`}
                            className={cn(
                              "mt-0.5 shrink-0 rounded p-0.5 transition-colors",
                              open ? "bg-cream-200 text-navy-900" : "text-navy-600 hover:bg-cream-200",
                            )}
                          >
                            {open ? (
                              <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                            )}
                          </button>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5">
                            <span className="tabular-nums text-[11px] font-semibold text-navy-500">{h.no}.</span>
                            <span className={cn("font-bold leading-snug", own ? "text-emerald-950" : "text-navy-900")}>
                              {h.name}
                            </span>
                            {own && (
                              <span className="inline-block rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                                Outlet kita
                              </span>
                            )}
                          </div>
                          {placeMeta && (
                            <p className="mt-0.5 text-[10.5px] leading-snug text-navy-600">{placeMeta}</p>
                          )}
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            <button
                              type="button"
                              onClick={() => setDetailHotel(h)}
                              className="rounded-full border border-navy-300 bg-cream-50 px-2 py-0.5 text-[10px] font-semibold text-navy-900 hover:bg-cream-200"
                            >
                              Lihat detail lengkap
                            </button>
                            {photoBtnCount > 0 && (
                              <button
                                type="button"
                                onClick={() => setPhotoHotel(h)}
                                className="rounded-full border border-cream-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-navy-700 hover:bg-cream-100"
                              >
                                {photoBtnCount} foto
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </th>
                    <td className="!align-top break-words">
                      <span className="block font-semibold text-navy-900">
                        {roomTypes.length > 0 ? `${roomTypes.length} tipe` : "Belum ada data"}
                      </span>
                      {multiCount > 0 && (
                        <span className="block text-[10px] text-navy-600">({multiCount} unit 2BR+)</span>
                      )}
                      <span className={cn("mt-0.5 block text-[11px] font-medium text-navy-800", areaNumeric && "tabular-nums")}>
                        {areaLabel}
                      </span>
                      <span className="mt-0.5 block text-[10px] text-navy-500">
                        {roomCountMissing ? "Jumlah kamar: belum ada data" : `${h.roomCountLabel} kamar`}
                      </span>
                    </td>
                    <td className="!align-top break-words">
                      {ratePair ? (
                        <div className="space-y-0.5 text-[11px] leading-snug">
                          <div>
                            <span className="text-[10px] font-normal text-navy-500">Biasa:</span>{" "}
                            <span className="font-semibold tabular-nums text-navy-900">{ratePair.weekday}</span>
                          </div>
                          <div>
                            <span className="text-[10px] font-normal text-navy-500">Akhir pekan:</span>{" "}
                            <span className="font-semibold tabular-nums text-navy-900">{ratePair.weekend}</span>
                          </div>
                        </div>
                      ) : (
                        <span className="block text-[11px] font-semibold text-navy-900">
                          {cleanLine(h.otaRateLabel) || "Belum ada data"}
                        </span>
                      )}
                      {h.breakfastSummaryLabel && (
                        <span className="mt-1 inline-block">
                          <SnBreakfastBadge status={h.breakfastSummaryLabel} />
                        </span>
                      )}
                    </td>
                    <td className="!align-top break-words">
                      {ratingParts ? (
                        <div className="leading-snug">
                          <span className="block text-xs font-bold tabular-nums text-navy-900">{ratingParts.score}</span>
                          <span className="block text-[10px] tabular-nums text-navy-500">{ratingParts.count}</span>
                        </div>
                      ) : (
                        <span className="text-[11px] text-navy-600">{cleanLine(h.ratingLabel) || "Belum ada data"}</span>
                      )}
                    </td>
                    <td className="!align-top break-words">
                      <div className="space-y-0.5 text-[10.5px] leading-snug text-navy-700">
                        <span className="block">
                          <span className="text-navy-500">TV:</span>{" "}
                          <strong className="font-semibold text-navy-900">{h.smartTvLabel}</strong>
                          {" · "}
                          <span className="text-navy-500">Bathtub:</span>{" "}
                          <strong className="font-semibold text-navy-900">{h.bathtubLabel}</strong>
                        </span>
                        <span className="block">
                          <span className="text-navy-500">Kolam:</span>{" "}
                          <strong className="font-semibold text-navy-900">{h.poolLabel}</strong>
                        </span>
                        {hasDesignStyle && (
                          <p className="mt-1 line-clamp-2 text-[10px] leading-snug text-navy-600" title={designStyle}>
                            {designStyle}
                          </p>
                        )}
                      </div>
                    </td>
                  </tr>

                  {open && roomTypes.length > 0 && (
                    <tr data-row="room-types-drawer" className="bg-cream-50/75">
                      <td colSpan={RESORT_SUMMARY_COLUMNS.length} className="!p-2.5 sm:!p-3 !align-top">
                        <div className="w-full overflow-hidden rounded-xl border border-cream-300 bg-white">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cream-200 bg-cream-50/90 px-3 py-1.5 text-[11px]">
                            <span className="font-semibold text-navy-900">
                              Rincian tipe kamar · {h.name} ({roomTypes.length} tipe)
                            </span>
                            {h.websiteUrl && (
                              <SnExtLink href={h.websiteUrl} className="font-medium">
                                Situs resmi
                              </SnExtLink>
                            )}
                          </div>
                          <table className="table-compact w-full table-fixed text-left text-[11px]">
                            <thead className="border-b border-cream-200 bg-cream-50/50 text-[10px] font-semibold uppercase tracking-wide text-navy-600">
                              <tr>
                                {RESORT_ROOM_DETAIL_COLUMNS.map((col) => (
                                  <th key={col.key} scope="col" className={col.widthClass}>
                                    {col.label}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-cream-200">
                              {roomTypes.map((rt, idx) => {
                                const bedTag = rt.bedrooms ? `${rt.bedrooms} KT` : (ROOM_CATEGORY_LABEL[rt.category] ?? rt.category);
                                const highlights = rt.highlights ?? [];
                                const midInfo = highlights[0] ? cleanLine(highlights[0]) : null;
                                const officialHref =
                                  rt.officialRate?.sourceUrl ?? (rt.sourcePriority === "official" ? rt.sourceUrl : null) ?? h.websiteUrl;
                                const officialLabel = rt.officialRate
                                  ? cleanLine(rt.officialRate.sourceLabel)
                                  : officialHref
                                    ? `Situs resmi ${hostOf(officialHref)}`
                                    : null;
                                const ota = rt.otaLowest;
                                const roomArea = cleanLine(rt.areaLabel) || "Belum ada data";
                                const roomAreaNumeric = !isMissingLabel(roomArea);

                                return (
                                  <tr key={`${h.competitorId}-rt-${idx}`} className="bg-white text-navy-700 hover:bg-cream-50/50">
                                    <th scope="row" className="border-b border-cream-200 px-2.5 py-2 text-left align-top font-normal break-words">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="font-semibold text-navy-900">{rt.name}</span>
                                        <span className="inline-flex shrink-0 rounded-full border border-cream-300 bg-cream-100 px-1.5 py-0.5 text-[10px] font-bold text-navy-800">
                                          {bedTag}
                                        </span>
                                      </div>
                                      {midInfo && <p className="mt-1 text-[10px] leading-snug text-navy-600">{midInfo}</p>}
                                      {rt.sourcePriority === "ota" && (
                                        <span className="mt-0.5 block text-[10px] text-navy-500">
                                          Nama dari {cleanLine(rt.sourceLabel)}
                                        </span>
                                      )}
                                    </th>
                                    <td className="!align-top break-words font-medium text-navy-900">
                                      <span className={cn(roomAreaNumeric && "tabular-nums")}>{roomArea}</span>
                                    </td>
                                    <td className="!align-top break-words">
                                      <SnOfficialPrice rt={rt} />
                                      {officialHref && officialLabel && (
                                        <span className="mt-1 block text-[10px] text-navy-600">
                                          <SnExtLink href={officialHref} className="max-w-full font-medium">
                                            <span className="min-w-0 [overflow-wrap:anywhere]">{officialLabel}</span>
                                          </SnExtLink>
                                        </span>
                                      )}
                                    </td>
                                    <td className="!align-top break-words">
                                      <SnOtaSides
                                        ota={ota}
                                        unavailableReason={(rt as typeof rt & { otaUnavailableReason?: string | null }).otaUnavailableReason}
                                      />
                                    </td>
                                    <td className="!align-top break-words text-[10px] leading-relaxed text-navy-700">
                                      <span className="block">
                                        <span className="text-navy-500">TV:</span>{" "}
                                        <strong className="font-semibold text-navy-900">{rt.smartTvLabel}</strong>
                                      </span>
                                      <span className="block">
                                        <span className="text-navy-500">Bathtub:</span>{" "}
                                        <strong className="font-semibold text-navy-900">{rt.bathtubLabel}</strong>
                                      </span>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="text-xs leading-relaxed text-navy-500">{cleanLine(matrix.note)}</p>

      {matrix.cheapestComparison && matrix.cheapestComparison.rows.length > 0 && (
        <div className="space-y-2.5 border-t border-cream-200 pt-4">
          <div>
            <h5 className="text-xs font-bold uppercase tracking-wider text-navy-900">
              Tarif termurah hari biasa dan akhir pekan
            </h5>
            <p className="mt-0.5 text-xs text-navy-600">{cleanLine(matrix.cheapestComparison.subtitle)}</p>
            {(matrix.cheapestComparison.weekday || matrix.cheapestComparison.weekend) && (
              <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs text-navy-800">
                <li>
                  {cheapestVerdict(
                    "Hari biasa",
                    matrix.cheapestComparison.weekday?.sanghyang,
                    matrix.cheapestComparison.weekday?.cheapestCompetitor,
                  )}
                </li>
                <li>
                  {cheapestVerdict(
                    "Akhir pekan",
                    matrix.cheapestComparison.weekend?.sanghyang,
                    matrix.cheapestComparison.weekend?.cheapestCompetitor,
                  )}
                </li>
              </ul>
            )}
          </div>
          <div className="relative overflow-x-auto border-y border-cream-200">
            <table className="table-compact w-full min-w-[680px] table-fixed text-left text-xs">
              <caption className="sr-only">
                Tarif kamar termurah hari biasa dan akhir pekan, Sanghyang dan kompetitor
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="w-[12%]">Hari</th>
                  <th scope="col" className="w-[22%]">Tempat</th>
                  <th scope="col" className="w-[18%]">Tipe kamar</th>
                  <th scope="col" className="w-[26%]">Tarif termurah</th>
                  <th scope="col" className="w-[22%]">Sarapan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cream-200">
                {matrix.cheapestComparison.rows.map((r, i) => {
                  const isOwn = r.role === "sanghyang";
                  const minStay = cheapestPriceForStay(r.stay);
                  const isCheapest = minStay !== null && r.price === minStay;
                  return (
                    <tr
                      key={`${r.stay}-${r.hotelName}-${i}`}
                      className={isOwn ? "bg-emerald-50/70 font-medium" : "hover:bg-cream-50"}
                    >
                      <td className="!align-top break-words font-semibold text-navy-900">
                        {r.stay === "weekday" ? "Hari biasa" : "Akhir pekan"}
                      </td>
                      <th scope="row" className="border-b border-cream-200 px-2.5 py-2 text-left align-top font-normal break-words">
                        <span className={cn("font-bold", isOwn ? "text-emerald-950" : "text-navy-900")}>
                          {r.hotelName}
                        </span>
                        {isCheapest && (
                          <span className="ml-1.5 inline-block rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                            Termurah
                          </span>
                        )}
                      </th>
                      <td className="!align-top break-words">
                        <span className="font-semibold text-navy-900">{r.roomTypeName}</span>
                        <span className="block text-[10px] text-navy-500">{r.areaLabel}</span>
                      </td>
                      <td className="!align-top break-words">
                        <span className="font-bold tabular-nums text-navy-900">{r.priceLabel}</span>{" "}
                        <a
                          href={r.otaUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-navy-800 underline"
                        >
                          via {r.otaName} <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden />
                        </a>
                        <span className="block text-[10px] text-navy-500">
                          {r.checkIn ? `check-in ${checkInLabel(r.checkIn)} · ` : ""}
                          {isOwn ? "Sanghyang" : cleanLine(r.diffLabel)}
                        </span>
                      </td>
                      <td className="!align-top break-words">
                        <SnBreakfastBadge status={r.breakfastLabel} />
                        {r.breakfastOffers && <CheapestBreakfastOffers offers={r.breakfastOffers} />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {detailHotel && <SnHotelDetailModal hotel={detailHotel} onClose={() => setDetailHotel(null)} />}
      {photoHotel && (
        <SnPhotoGalleryModal
          name={photoHotel.name}
          detail={[photoHotel.starLabel, photoHotel.role === "sanghyang" ? null : `${photoHotel.distanceLabel} dari Sanghyang`]
            .filter(Boolean)
            .join(" · ")}
          mapsUrl={photoHotel.mapsUrl}
          photos={photoHotel.specs?.visual?.photoUrls ?? []}
          onClose={() => setPhotoHotel(null)}
        />
      )}
    </section>
  );
}

function bandOf(roadKm: number | null | undefined): string | null {
  if (roadKm === null || roadKm === undefined) return null;
  if (roadKm <= 5) return "≤ 5 km";
  if (roadKm <= 15) return "5–15 km";
  return "15–25 km";
}

function GapPill({ percent }: { percent: number }) {
  const tone = percent > 0 ? "text-red-700" : percent < 0 ? "text-emerald-700" : "text-navy-600";
  return <b className={cn("tabular-nums", tone)}>{percent > 0 ? `+${percent}` : percent}%</b>;
}

/** Matriks F&B/Bar/Spa 5 kolom ringkas: filter pita jarak, filter jenis tempat, Lihat detail lengkap, foto, dan item sebanding. */
export function SnFnbMatrixSection({ matrix }: { matrix: SnOutletMatrix }) {
  const entries = useMemo(() => matrix.fnbEntries ?? [], [matrix.fnbEntries]);
  const items = matrix.itemComparisons ?? [];
  const [band, setBand] = useState("all");
  const [placement, setPlacement] = useState<"all" | "hotel" | "mandiri">("all");
  const [detailEntry, setDetailEntry] = useState<SnFnbMatrixEntry | null>(null);
  const [photoEntry, setPhotoEntry] = useState<SnFnbMatrixEntry | null>(null);

  const bands = useMemo(() => {
    const order = ["≤ 5 km", "5–15 km", "15–25 km"];
    const found = new Set(entries.filter((e) => e.role !== "sanghyang").map((e) => bandOf(e.roadKm)).filter(Boolean));
    return order.filter((b) => found.has(b));
  }, [entries]);

  const hasHotel = entries.some((e) => e.role !== "sanghyang" && e.parentName);
  const hasMandiri = entries.some((e) => e.role !== "sanghyang" && !e.parentName);

  const visibleEntries = useMemo(
    () =>
      entries.filter((e) => {
        if (e.role === "sanghyang") return true;
        if (band !== "all" && bandOf(e.roadKm) !== band) return false;
        if (placement === "hotel" && !e.parentName) return false;
        if (placement === "mandiri" && e.parentName) return false;
        return true;
      }),
    [entries, band, placement],
  );

  const visibleRivalNames = useMemo(
    () => new Set(visibleEntries.filter((e) => e.role !== "sanghyang").map((e) => e.name)),
    [visibleEntries],
  );

  return (
    <section className="space-y-4 border-t border-cream-200 pt-5">
      <div>
        <h4 className="flex items-center gap-1.5 text-lg font-semibold text-navy-900">
          <Scale className="h-4 w-4 text-navy-800" aria-hidden />
          Ringkasan Kompetitor: matriks komparasi {entries.length} tempat ({matrix.outletName})
        </h4>
        <p className="mt-0.5 text-xs text-navy-600">
          Daftar menu terverifikasi dan fasilitas tempat. Klik Lihat detail lengkap untuk audit pembanding dan sumber.
        </p>
      </div>

      {(bands.length > 1 || (hasHotel && hasMandiri)) && (
        <div className="flex flex-wrap items-center gap-3 border-b border-cream-200 pb-3 text-xs">
          {bands.length > 1 && (
            <div role="group" aria-label="Pita jarak" className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-navy-600">Jarak:</span>
              {[{ v: "all", l: "Semua" }, ...bands.map((b) => ({ v: b, l: b }))].map((o) => (
                <button
                  key={o.v}
                  type="button"
                  aria-pressed={band === o.v}
                  onClick={() => setBand(o.v)}
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 font-semibold",
                    band === o.v
                      ? "border-navy-900 bg-navy-900 text-white"
                      : "border-cream-300 bg-transparent text-navy-700 hover:border-navy-600",
                  )}
                >
                  {o.l}
                </button>
              ))}
            </div>
          )}
          {hasHotel && hasMandiri && (
            <div role="group" aria-label="Jenis tempat" className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-navy-600">Jenis:</span>
              {([["all", "Semua"], ["hotel", "Di dalam hotel"], ["mandiri", "Mandiri"]] as const).map(([v, l]) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={placement === v}
                  onClick={() => setPlacement(v)}
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 font-semibold",
                    placement === v
                      ? "border-navy-900 bg-navy-900 text-white"
                      : "border-cream-300 bg-transparent text-navy-700 hover:border-navy-600",
                  )}
                >
                  {l}
                </button>
              ))}
            </div>
          )}
          <span className="ml-auto text-[11px] text-navy-600">
            Menampilkan {visibleEntries.filter((e) => e.role !== "sanghyang").length} dari{" "}
            {entries.filter((e) => e.role !== "sanghyang").length} kompetitor
          </span>
        </div>
      )}

      <div className="relative overflow-x-auto border-y border-cream-200">
        <table className="table-compact w-full min-w-[680px] table-fixed text-left text-xs">
          <caption className="sr-only">
            Matriks komparasi {matrix.outletName} dan pembanding aktif.
          </caption>
          <thead>
            <tr>
              {FNB_SUMMARY_COLUMNS.map((col) => (
                <th key={col.key} scope="col" className={col.widthClass}>
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-cream-200">
            {visibleEntries.map((e) => {
              const own = e.role === "sanghyang";
              const photoCount = e.specs?.visual?.photoUrls?.length ?? 0;
              const placementText = own
                ? "Outlet kita"
                : e.parentName
                  ? `Di dalam ${e.parentName}`
                  : "Tempat mandiri";
              const placeMeta = joinPlaceMeta([placementText, e.distanceLabel]);
              const ratingParts = splitRatingLabel(e.ratingLabel);

              return (
                <tr
                  key={e.competitorId}
                  className={cn(own ? "bg-emerald-50/70" : "hover:bg-cream-50")}
                >
                  <th scope="row" className="border-b border-cream-200 px-2.5 py-2.5 text-left align-top font-normal break-words">
                    <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5">
                      <span className="tabular-nums text-[11px] font-semibold text-navy-500">{e.no}.</span>
                      <span className={cn("font-bold leading-snug", own ? "text-emerald-950" : "text-navy-900")}>
                        {e.name}
                      </span>
                    </div>
                    {placeMeta && <div className="mt-0.5 text-[10.5px] leading-snug text-navy-500">{placeMeta}</div>}
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() => setDetailEntry(e)}
                        className="rounded-full border border-navy-300 bg-cream-50 px-2 py-0.5 text-[10px] font-semibold text-navy-900 hover:bg-cream-200"
                      >
                        Lihat detail lengkap
                      </button>
                      {photoCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setPhotoEntry(e)}
                          className="rounded-full border border-cream-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-navy-700 hover:bg-cream-100"
                        >
                          {photoCount} foto
                        </button>
                      )}
                    </div>
                  </th>
                  <td className="!align-top break-words">
                    {ratingParts ? (
                      <div className="leading-snug">
                        <span className="block text-xs font-bold tabular-nums text-navy-900">{ratingParts.score}</span>
                        <span className="block text-[10px] tabular-nums text-navy-500">{ratingParts.count}</span>
                      </div>
                    ) : (
                      <span className="text-[11px] text-navy-600">{cleanLine(e.ratingLabel) || "Belum ada data"}</span>
                    )}
                  </td>
                  <td className="!align-top break-words font-semibold text-navy-900">
                    <div>{e.menuRangeLabel}</div>
                    {e.comparableGap && (
                      <span className="mt-0.5 block text-[10px] font-normal text-navy-600">
                        Selisih: <GapPill percent={e.comparableGap.percent} /> ({e.comparableGap.items} item)
                      </span>
                    )}
                  </td>
                  <td className="!align-top break-words text-[11px] leading-snug text-navy-700">{cleanLine(e.menuDetailLabel)}</td>
                  <td className="!align-top break-words text-[11px] leading-snug text-navy-700">{cleanLine(e.facilitiesLabel)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-navy-500">{cleanLine(matrix.note)}</p>

      {items.length > 0 && (
        <div className="space-y-2 border-t border-cream-200 pt-4">
          <h5 className="text-sm font-bold text-navy-900">
            Perbandingan per item yang sebanding ({matrix.outletName} vs Kompetitor)
          </h5>
          <div className="relative overflow-x-auto border-y border-cream-200">
            <table className="table-compact w-full min-w-[680px] table-fixed text-left text-xs">
              <thead>
                <tr>
                  <th scope="col" className="w-[19%]">Item Sanghyang</th>
                  <th scope="col" className="w-[15%]">Harga Sanghyang</th>
                  <th scope="col" className="w-[36%]">Item sebanding di menu kompetitor</th>
                  <th scope="col" className="w-[18%]">Rata-rata kompetitor</th>
                  <th scope="col" className="w-[12%]">Selisih</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cream-200">
                {items.map((row) => {
                  const shown = row.matches.filter((m) => visibleRivalNames.has(m.rival));
                  const coreMatches = shown.filter((m) => m.core !== false);
                  const avg = coreMatches.length
                    ? Math.round(coreMatches.reduce((s, m) => s + m.price, 0) / coreMatches.length)
                    : null;
                  const avgGap =
                    avg !== null && row.sanghyangPrice > 0
                      ? Math.round(((avg - row.sanghyangPrice) / row.sanghyangPrice) * 100)
                      : null;

                  return (
                    <tr key={row.itemName} className="hover:bg-cream-50">
                      <th scope="row" className="border-b border-cream-200 px-2.5 py-2 text-left align-top font-normal break-words">
                        <span className="block font-bold text-navy-900">{row.itemName}</span>
                        {row.category && <span className="block text-[11px] text-navy-500">{row.category}</span>}
                      </th>
                      <td className="!align-top break-words font-bold text-navy-900">
                        <span className="tabular-nums">{fmtRupiah(row.sanghyangPrice)}</span>
                        {row.unit ? <span className="block text-[10px] font-normal text-navy-500">{row.unit}</span> : null}
                      </td>
                      <td className="!align-top break-words text-[11px] text-navy-700">
                        {shown.length === 0 ? (
                          <span className="text-navy-500">Belum ada data</span>
                        ) : (
                          <ul className="space-y-1.5">
                            {shown.map((m) => (
                              <li key={m.rival}>
                                <span className="font-semibold text-navy-900">{m.rival}</span>:{" "}
                                <b className="tabular-nums">{fmtRupiah(m.price)}</b> <GapPill percent={m.gapPercent} />
                                <span className="block text-[11px] text-navy-600">{m.items.join(", ")}</span>
                                {m.generic && (
                                  <span className="block text-[11px] font-semibold text-amber-800">{GENERIC_MATCH_LABEL}</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="!align-top break-words font-bold">
                        {avg !== null ? (
                          <>
                            <span className="tabular-nums text-navy-900">{fmtRupiah(avg)}</span>
                            {coreMatches.some((m) => m.generic) && (
                              <span className="block text-[10px] font-normal text-navy-500">termasuk padanan umum</span>
                            )}
                          </>
                        ) : (
                          <span className="font-normal text-navy-500">Belum ada data</span>
                        )}
                      </td>
                      <td className="!align-top break-words">
                        {avgGap !== null ? <GapPill percent={avgGap} /> : <span className="text-navy-500">Belum ada data</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {detailEntry && <SnFnbDetailModal entry={detailEntry} onClose={() => setDetailEntry(null)} />}
      {photoEntry && (
        <SnPhotoGalleryModal
          name={photoEntry.name}
          detail={[
            photoEntry.parentName
              ? `Di dalam ${photoEntry.parentName}`
              : photoEntry.role === "sanghyang"
                ? "Outlet Sanghyang"
                : "Tempat mandiri",
            photoEntry.distanceLabel,
          ]
            .filter(Boolean)
            .join(" · ")}
          mapsUrl={photoEntry.mapsUrl}
          photos={photoEntry.specs?.visual?.photoUrls ?? []}
          onClose={() => setPhotoEntry(null)}
        />
      )}
    </section>
  );
}
