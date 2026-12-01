"use client";

import { useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, ExternalLink, ListChecks, Tags } from "lucide-react";
import { SkeuoCard } from "@/components/skeuo/ui";
import type {
  SnCompsetAudit,
  SnOutletMarketShare,
  SnResortMarketSize,
} from "@/lib/marketing/market-intelligence-types";
import { cn } from "@/lib/utils";
import { sanitizeCompsetDisplayText } from "./sn-competitor-detail-modal";

type ResortFilter = "semua" | "bintang4" | "bintang5";

function cleanText(text: string | null | undefined): string {
  return sanitizeCompsetDisplayText(text);
}

function Pillar({
  n,
  icon,
  title,
  subtitle,
  children,
  footer,
}: {
  n: number;
  icon: ReactNode;
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <article className="flex flex-col justify-between rounded-2xl border border-cream-300 bg-white p-4">
      <div>
        <div className="flex items-center justify-between">
          <span className="text-navy-800" aria-hidden>
            {icon}
          </span>
          <span className="rounded-full bg-cream-200 px-2.5 py-0.5 text-xs font-semibold text-navy-800">Pilar {n}</span>
        </div>
        <h3 className="mt-3 text-base font-semibold text-navy-900">{title}</h3>
        <p className="mt-0.5 text-xs font-semibold text-navy-600">{subtitle}</p>
        <div className="mt-2 space-y-2 text-xs leading-relaxed text-navy-700">{children}</div>
      </div>
      <div className="mt-4 rounded-xl border border-cream-200 bg-cream-50 p-3 text-xs">{footer}</div>
    </article>
  );
}

/**
 * Tampilan ringkas Metodologi & Validasi Insight Pasar (2 pilar nyata tanpa estimasi pasar).
 */
export function SnMethodologyView({
  onBack,
  marketShare,
  marketSize,
  audit,
}: {
  onBack?: () => void;
  marketShare: Record<string, SnOutletMarketShare>;
  marketSize?: SnResortMarketSize;
  audit?: Record<string, SnCompsetAudit>;
}) {
  const [filter, setFilter] = useState<ResortFilter>("semua");

  const resort = marketShare.resort;
  const resortUsed = useMemo(
    () => audit?.resort?.used ?? resort?.benchmarkCompetitors ?? [],
    [audit?.resort?.used, resort?.benchmarkCompetitors],
  );

  const counts = {
    bintang4: resortUsed.filter((r) => r.starRating === 4).length,
    bintang5: resortUsed.filter((r) => (r.starRating ?? 0) >= 5).length,
  };

  const filtered = useMemo(
    () =>
      resortUsed.filter((r) =>
        filter === "semua"
          ? true
          : filter === "bintang5"
            ? (r.starRating ?? 0) >= 5
            : r.starRating === 4,
      ),
    [resortUsed, filter],
  );

  const filters: { key: ResortFilter; label: string }[] = [
    { key: "semua", label: `Semua (${resortUsed.length})` },
    { key: "bintang4", label: `Bintang 4 (${counts.bintang4})` },
    { key: "bintang5", label: `Bintang 5 (${counts.bintang5})` },
  ];

  return (
    <div className="space-y-4">
      <div className="rounded-3xl bg-navy-900 p-6 text-cream-50 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/15 pb-4">
          <div className="max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-cream-300">Metodologi &amp; Validasi</p>
            <h2 className="mt-1 text-2xl font-bold text-white">Metodologi riset pasar &amp; audit pembanding</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-cream-200">
              Cara harga, ulasan tamu, dan promo dikumpulkan, serta aturan memilih pembanding aktif. Setiap angka di
              dasbor punya sumber nyata; data yang belum tercatat ditulis &ldquo;Belum ada data&rdquo;.
            </p>
          </div>
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-2 rounded-full bg-cream-100 px-4 py-2 text-sm font-semibold text-navy-900 hover:bg-white"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden />
              Kembali ke Insight Pasar
            </button>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-2xl border border-white/15 bg-white/5 p-3.5">
            <p className="text-xs text-cream-300">Pembanding resort aktif</p>
            <p className="mt-1 text-lg font-bold text-white">{resortUsed.length} properti</p>
            <p className="text-[11px] text-cream-300">
              {counts.bintang4} bintang 4 dan {counts.bintang5} bintang 5
            </p>
          </div>
          <div className="rounded-2xl border border-white/15 bg-white/5 p-3.5">
            <p className="text-xs text-cream-300">Batas jarak pembanding</p>
            <p className="mt-1 text-lg font-bold text-white">Maks. 25 km</p>
            <p className="text-[11px] text-cream-300">Jarak tempuh mobil rute Google Maps dari Sanghyang</p>
          </div>
          <div className="rounded-2xl border border-white/15 bg-white/5 p-3.5">
            <p className="text-xs text-cream-300">Pantauan tarif OTA terakhir</p>
            <p className="mt-1 text-lg font-bold text-white">{marketSize?.ratesCapturedAt ?? "Belum ada data"}</p>
            <p className="text-[11px] text-cream-300">Google Travel dan situs resmi penginapan</p>
          </div>
        </div>
      </div>

      <SkeuoCard className="space-y-4">
        <h3 className="text-lg font-semibold text-navy-900">Dua pilar metodologi</h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Pillar
            n={1}
            icon={<Tags className="h-5 w-5" />}
            title="Sumber harga, ulasan, dan promo"
            subtitle="Tarif OTA, menu resmi, ulasan Google Maps, dan radar promo"
            footer={
              <>
                <p className="font-semibold text-navy-900">
                  Pantauan tarif OTA: {marketSize?.ratesCapturedAt ?? "Belum ada data"}
                </p>
                <p className="mt-1 text-[11px] text-navy-600">
                  Data yang belum punya sumber terbuka ditulis &ldquo;Belum ada data&rdquo;, tanpa angka rekaan.
                </p>
              </>
            }
          >
            <p>
              Tarif kamar: penawaran OTA per tipe kamar dari pantauan Google Travel dan situs resmi masing-masing
              penginapan. Bila angka berbeda, data situs resmi diutamakan.
            </p>
            <p>
              Harga menu Sanghyang diambil dari situs resmi sanghyang.com. Harga menu kompetitor berasal dari toko daring,
              unggahan resmi kompetitor, serta foto menu unggahan pengguna di Google Maps.
            </p>
            <p>
              Ulasan &amp; promo: ulasan tamu Google Maps serta postingan media sosial dan halaman promo situs resmi
              pembanding aktif, dibaca pada setiap pembaruan data.
            </p>
          </Pillar>

          <Pillar
            n={2}
            icon={<ListChecks className="h-5 w-5" />}
            title="Kriteria pembanding (≤ 25 km)"
            subtitle="Sejenis, dalam radius 25 km, dan setara kelasnya"
            footer={
              <>
                <p className="font-semibold text-navy-900">
                  Resort aktif terverifikasi: {resortUsed.length} tempat
                </p>
                <p className="mt-1 text-[11px] text-navy-600">
                  {counts.bintang4} bintang 4 dan {counts.bintang5} bintang 5 dalam radius 25 km dari Sanghyang.
                </p>
              </>
            }
          >
            <p>
              Sejenis dengan unit bisnis Sanghyang (resort, restoran, bar, atau spa), dengan jarak tempuh mobil paling
              jauh 25 km dari Sanghyang menurut rute Google Maps.
            </p>
            <p>
              Penginapan pembanding minimal bintang 4 seperti Sanghyang. Restoran, bar, atau spa di dalam hotel pembanding
              menjadi pesaing outlet terkait, sedangkan resto atau bar mandiri minimal memiliki 50 ulasan Google.
            </p>
          </Pillar>
        </div>
      </SkeuoCard>

      <SkeuoCard>
        <h3 className="border-b border-cream-300 pb-2.5 text-base font-semibold text-navy-900">Aturan pemilihan pembanding</h3>
        <table className="table-compact mt-2.5 w-full text-left text-xs">
          <thead>
            <tr>
              <th>Kriteria</th>
              <th>Syarat</th>
              <th>Sumber</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-cream-200 text-navy-800">
            <tr>
              <td className="font-semibold">Jenis usaha</td>
              <td>Sejenis dengan outlet (resort, resto, bar, spa)</td>
              <td className="text-navy-600">Kategori Google Maps dan situs resmi</td>
            </tr>
            <tr>
              <td className="font-semibold">Jarak</td>
              <td>Paling jauh 25 km jarak tempuh mobil</td>
              <td className="text-navy-600">Rute Google Maps dari Sanghyang</td>
            </tr>
            <tr>
              <td className="font-semibold">Kelas &amp; ambang pasar</td>
              <td>Penginapan minimal bintang 4; resto atau bar mandiri minimal 50 ulasan Google</td>
              <td className="text-navy-600">Kelas hotel di Google Maps, OTA, dan jumlah ulasan Google</td>
            </tr>
          </tbody>
        </table>
      </SkeuoCard>

      <SkeuoCard className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-cream-300 pb-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-navy-500">Daftar pembanding resort</p>
            <h3 className="text-lg font-semibold text-navy-900">
              {resortUsed.length} resort pembanding Anyer-Carita (≤ 25 km)
            </h3>
          </div>
          <div className="skeuo-inset flex flex-wrap gap-1 p-1 text-xs" role="group" aria-label="Saring pembanding resort">
            {filters.map((f) => (
              <button
                key={f.key}
                type="button"
                aria-pressed={filter === f.key}
                onClick={() => setFilter(f.key)}
                className={cn("rounded-full px-3 py-1 font-semibold", filter === f.key ? "skeuo-pill-dark" : "text-navy-600 hover:text-navy-900")}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filtered.map((r) => {
            const metaBits = [
              r.starRating ? `Bintang ${r.starRating}` : null,
              typeof r.roadKm === "number" ? `${r.roadKm.toLocaleString("id-ID", { maximumFractionDigits: 1 })} km` : null,
              typeof r.rating === "number"
                ? `Rating ${r.rating.toLocaleString("id-ID", { maximumFractionDigits: 1 })}${
                    r.reviewCount ? ` (${r.reviewCount.toLocaleString("id-ID")} ulasan)` : ""
                  }`
                : null,
            ].filter(Boolean);

            return (
              <article key={r.name} className="rounded-2xl border border-cream-300 bg-white p-4">
                <h4 className="text-sm font-semibold text-navy-900">{r.name}</h4>
                {metaBits.length > 0 && <p className="mt-0.5 text-[11px] text-navy-500">{metaBits.join(" · ")}</p>}
                {r.auditRationale && (
                  <p className="mt-1.5 text-xs leading-relaxed text-navy-700">{cleanText(r.auditRationale)}</p>
                )}
                {r.priceLevel && (
                  <p className="mt-2 text-xs text-navy-600">
                    Posisi tarif vs Sanghyang:{" "}
                    <strong className="font-semibold text-navy-900">{cleanText(r.priceLevel)}</strong>
                  </p>
                )}
                {r.evidenceSourceUrl && (
                  <a
                    href={r.evidenceSourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-navy-800 underline"
                  >
                    Sumber <ExternalLink className="h-3 w-3" aria-hidden />
                  </a>
                )}
              </article>
            );
          })}
        </div>
      </SkeuoCard>
    </div>
  );
}
