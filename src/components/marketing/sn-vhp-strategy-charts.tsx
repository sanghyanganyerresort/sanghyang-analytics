import type {
  InternalMenuHealthSignal,
  InternalOutletSignalsMap,
  InternalPromoAuditSignal,
  InternalResortStaySignal,
} from "@/lib/analytics/internal-signals-types";
import {
  OUTLET_LABELS,
  OUTLET_TABS,
  fmtDateShort,
  isOutletKey,
  type OutletChoice,
  type OutletKey,
} from "@/lib/marketing/market-intelligence-types";
import { cn } from "@/lib/utils";

export type VhpContentFocusKind =
  | "menu-lambat"
  | "menu-terlaris"
  | "menu-mati"
  | "kamar-sepi"
  | "promo-berhasil"
  | "demografi-tamu";

export interface VhpContentSeed {
  id: string;
  focusKind: VhpContentFocusKind;
  badge: string;
  outletKey: OutletKey;
  outletLabel: string;
  itemName: string;
  promoTitle: string;
  promoCategory: string;
  insight: string;
  suggestedAngle: string;
}

export interface SnVhpStrategyChartsProps {
  selectedOutlet: OutletChoice;
  outletLabel: string;
  internalSignals: InternalOutletSignalsMap | null | undefined;
  /** Klik tombol aksi di item VHP mengisi Panel Buat Konten Promo Sanghyang. */
  onPickVhpTopic?: (topic: VhpContentSeed) => void;
  /** Klik baris outlet di mode Semua Outlet berpindah ke outlet terkait. */
  onSelectOutlet?: (outlet: OutletChoice) => void;
}

const OUTLET_ITEMS = OUTLET_TABS.filter((t): t is { key: OutletKey; label: string; desc: string } => isOutletKey(t.key));

const fmtPct1 = (v: number) => `${v.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`;
const fmtQty = (v: number) => v.toLocaleString("id-ID", { maximumFractionDigits: 1 });
const safeDate = (iso: string | null | undefined) => {
  if (!iso) return "Belum ada data";
  const text = fmtDateShort(iso);
  return text === "\u2014" ? "Belum ada data" : text;
};

/**
 * Menyusun daftar topik promo nyata dari sinyal VHP (menu kurang laku, menu terlaris, tipe kamar terendah,
 * dan promo yang terbukti naik) tanpa satu pun nominal rupiah.
 */
export function extractVhpContentSeeds(
  signals: InternalOutletSignalsMap | null | undefined,
  selectedOutlet: OutletChoice,
): VhpContentSeed[] {
  if (!signals) return [];

  const buildForOutlet = (outletKey: OutletKey, limitPerOutlet: number): VhpContentSeed[] => {
    const sig = signals[outletKey];
    if (!sig) return [];
    const label = OUTLET_LABELS[outletKey] ?? outletKey;
    const seeds: VhpContentSeed[] = [];

    if (outletKey === "resort" && sig.resortStay) {
      const rooms = sig.resortStay.roomTypesByShare;
      if (rooms.length > 0) {
        const topRoom = rooms[0];
        const lowRoom = rooms[rooms.length - 1];
        seeds.push({
          id: `resort-room-${lowRoom.name}`,
          focusKind: "kamar-sepi",
          badge: "Kamar perlu dorongan",
          outletKey,
          outletLabel: label,
          itemName: lowRoom.name,
          promoTitle: `Paket Menginap ${lowRoom.name} + Hot Spring Aquamedic`,
          promoCategory: "Dorong okupansi tipe kamar",
          insight:
            rooms.length > 1
              ? `Kontribusi malam ${lowRoom.name} tercatat ${fmtPct1(lowRoom.nightsSharePct)} (terendah dibanding ${topRoom.name} ${fmtPct1(topRoom.nightsSharePct)}).`
              : `Kontribusi malam ${lowRoom.name} tercatat ${fmtPct1(lowRoom.nightsSharePct)}.`,
          suggestedAngle: `Tawarkan paket reservasi langsung hari biasa untuk ${lowRoom.name} dengan nilai tambah Hot Spring Aquamedic dan sarapan tanpa menurunkan tarif di bawah lantai pasar.`,
        });
      }
    }

    if (sig.menuHealth) {
      const mh = sig.menuHealth;
      const top = mh.topMenus[0];

      for (const slow of mh.slowestSamples.slice(0, 2)) {
        seeds.push({
          id: `${outletKey}-slow-${slow.description}`,
          focusKind: "menu-lambat",
          badge: "Menu kurang laku",
          outletKey,
          outletLabel: label,
          itemName: slow.description,
          promoTitle: top
            ? `Paket Bundling ${slow.description} & ${top.description}`
            : `Sorotan Menu ${slow.description} di ${label}`,
          promoCategory: "Dorong menu kurang laku",
          insight: `Baru terjual ${fmtQty(slow.windowQty)} porsi dalam 90 hari terakhir (terakhir ${safeDate(slow.lastSold)}).`,
          suggestedAngle: top
            ? `Paketkan ${slow.description} bersama menu terlaris ${top.description} untuk kunjungan sore atau hari biasa di ${label}.`
            : `Angkat cerita rasa dan pengalaman menikmati ${slow.description} di suasana khas ${label}.`,
        });
      }

      if (top) {
        seeds.push({
          id: `${outletKey}-top-${top.description}`,
          focusKind: "menu-terlaris",
          badge: "Menu terlaris",
          outletKey,
          outletLabel: label,
          itemName: top.description,
          promoTitle: `Favorit Tamu: Paket ${top.description} di ${label}`,
          promoCategory: "Bundling menu unggulan",
          insight: `Terjual ${fmtQty(top.qty)} porsi (${fmtPct1(top.salesSharePct)} kontribusi penjualan kasir POS).`,
          suggestedAngle: `Jadikan ${top.description} pengait utama konten dengan paket minuman atau hidangan pendamping untuk meningkatkan pesanan per meja.`,
        });
      }

      const dead = mh.deadSamples[0];
      if (dead) {
        seeds.push({
          id: `${outletKey}-dead-${dead.description}`,
          focusKind: "menu-mati",
          badge: "Belum terjual 90 hari",
          outletKey,
          outletLabel: label,
          itemName: dead.description,
          promoTitle: `Kenalkan Kembali ${dead.description} di ${label}`,
          promoCategory: "Aktivasi menu pasif",
          insight: `Tercatat 0 porsi dalam 90 hari terakhir (terakhir terjual ${safeDate(dead.lastSold)}).`,
          suggestedAngle: `Uji minat tamu lewat edisi spesial akhir pekan untuk ${dead.description} sebelum diputuskan dipertahankan atau diganti.`,
        });
      }
    }

    const bestLift = sig.promoAudit?.topLifts[0];
    if (bestLift) {
      seeds.push({
        id: `${outletKey}-lift-${bestLift.keyword}-${bestLift.postDate}`,
        focusKind: "promo-berhasil",
        badge: "Promo terbukti naik",
        outletKey,
        outletLabel: label,
        itemName: bestLift.keyword === "*" ? bestLift.title : bestLift.keyword,
        promoTitle: `Lanjutkan Format ${bestLift.title}`,
        promoCategory: "Ulangi promo berhasil",
        insight: `Audit kasir VHP mencatat kenaikan ${bestLift.qtyPct !== null ? `+${Math.round(bestLift.qtyPct)}%` : "positif"} porsi dari tayangan ${safeDate(bestLift.postDate)}.`,
        suggestedAngle: `Ulangi format penawaran ${bestLift.title} dengan visual segar dan ajakan reservasi WhatsApp resmi.`,
      });
    }

    return seeds.slice(0, limitPerOutlet);
  };

  if (selectedOutlet === "all") {
    return OUTLET_ITEMS.flatMap((item) => buildForOutlet(item.key, 1)).slice(0, 6);
  }
  return buildForOutlet(selectedOutlet, 5);
}

function EmptyVhpState({ title, description }: { title: string; description: string }) {
  return (
    <div className="rounded-2xl border border-cream-300 bg-white p-5 text-sm text-navy-600">
      <h4 className="font-semibold text-navy-900">{title}</h4>
      <p className="mt-1 text-xs leading-relaxed text-navy-600">Belum ada data. {description}</p>
    </div>
  );
}

function PromoAuditChartPanel({
  audit,
  title,
  subtitle,
}: {
  audit: InternalPromoAuditSignal | null | undefined;
  title: string;
  subtitle: string;
}) {
  if (!audit || audit.totalAudited === 0) {
    return (
      <EmptyVhpState
        title={title}
        description="Belum ada audit promo kasir VHP yang tercatat pada outlet ini."
      />
    );
  }

  const waitingCount = audit.sedikitCount + audit.menungguDataCount;
  const segments = [
    { key: "naik", label: "Naik", count: audit.naikCount, barClass: "bg-emerald-800", dotClass: "bg-emerald-800" },
    { key: "tipis", label: "Naik tipis", count: audit.naikTipisCount, barClass: "bg-amber-500", dotClass: "bg-amber-500" },
    { key: "tidak", label: "Tidak naik", count: audit.tidakNaikCount, barClass: "bg-ember-500", dotClass: "bg-ember-500" },
    { key: "tunggu", label: "Menunggu / sedikit", count: waitingCount, barClass: "bg-cream-400", dotClass: "bg-cream-400" },
  ];

  const ariaSummary = segments.map((s) => `${s.label} ${s.count}`).join(", ");

  return (
    <section className="space-y-4 rounded-2xl border border-cream-300 bg-white p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-cream-200 pb-2.5">
        <div>
          <h4 className="text-base font-semibold text-navy-900">{title}</h4>
          <p className="text-xs text-navy-600">{subtitle}</p>
        </div>
        <span className="rounded-full bg-cream-100 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-navy-800">
          {audit.totalAudited} promo teraudit
        </span>
      </div>

      {/* Bar proporsi horizontal 100% */}
      <div className="space-y-2">
        <div
          role="img"
          aria-label={`Proporsi hasil audit promo: ${ariaSummary}`}
          className="flex h-3.5 w-full overflow-hidden rounded-full bg-cream-200"
        >
          {segments
            .filter((s) => s.count > 0)
            .map((s) => {
              const pct = (s.count / audit.totalAudited) * 100;
              return (
                <div
                  key={s.key}
                  className={cn("h-full transition-all", s.barClass)}
                  style={{ width: `${pct}%` }}
                  title={`${s.label}: ${s.count} promo (${fmtPct1(pct)})`}
                />
              );
            })}
        </div>

        <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          {segments.map((s) => {
            const pct = audit.totalAudited > 0 ? (s.count / audit.totalAudited) * 100 : 0;
            return (
              <div key={s.key} className="flex items-center gap-2 rounded-xl bg-cream-50 px-2.5 py-1.5">
                <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", s.dotClass)} aria-hidden />
                <div className="min-w-0">
                  <dt className="truncate text-[11px] text-navy-600">{s.label}</dt>
                  <dd className="font-semibold tabular-nums text-navy-900">
                    {s.count} <span className="font-normal text-navy-500">({Math.round(pct)}%)</span>
                  </dd>
                </div>
              </div>
            );
          })}
        </dl>
      </div>

      {/* Sorotan promo naik vs tidak naik */}
      {(audit.topLifts.length > 0 || audit.noLiftSamples.length > 0) && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3">
            <p className="text-xs font-semibold text-emerald-900">Promo berhasil menaikkan porsi</p>
            {audit.topLifts.length === 0 ? (
              <p className="text-xs text-navy-600">Belum ada data</p>
            ) : (
              <ul className="space-y-1.5 text-xs">
                {audit.topLifts.slice(0, 3).map((item) => (
                  <li key={`${item.title}-${item.postDate}`} className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate font-medium text-navy-900" title={item.title}>
                      {item.title}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums text-emerald-800">
                      {item.qtyPct !== null ? `+${Math.round(item.qtyPct)}%` : "Naik"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-1.5 rounded-xl border border-ember-100 bg-ember-50/60 p-3">
            <p className="text-xs font-semibold text-ember-700">Promo belum menggerakkan porsi</p>
            {audit.noLiftSamples.length === 0 ? (
              <p className="text-xs text-navy-600">Belum ada data</p>
            ) : (
              <ul className="space-y-1.5 text-xs">
                {audit.noLiftSamples.slice(0, 3).map((item) => (
                  <li key={`${item.title}-${item.postDate}`} className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate font-medium text-navy-900" title={item.title}>
                      {item.title}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums text-ember-700">
                      {item.qtyPct !== null ? `${Math.round(item.qtyPct)}%` : "Tidak naik"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function MenuHealthChartPanel({
  outletKey,
  outletLabel,
  menuHealth,
  onPickVhpTopic,
}: {
  outletKey: OutletKey;
  outletLabel: string;
  menuHealth: InternalMenuHealthSignal;
  onPickVhpTopic?: (topic: VhpContentSeed) => void;
}) {
  const maxTopShare = Math.max(1, ...menuHealth.topMenus.map((m) => m.salesSharePct));
  const maxSlowQty = Math.max(5, ...menuHealth.slowestSamples.map((m) => m.windowQty));
  const topMenuName = menuHealth.topMenus[0]?.description ?? null;

  return (
    <section className="space-y-4 rounded-2xl border border-cream-300 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-cream-200 pb-3">
        <div>
          <h4 className="text-base font-semibold text-navy-900">
            Menu Terlaris vs Kurang Laku ({outletLabel})
          </h4>
          <p className="text-xs text-navy-600">
            Data kasir POS VHP 90 hari terakhir sampai {safeDate(menuHealth.lastDataDay)} (porsi dan kontribusi, tanpa nominal omset).
          </p>
        </div>

        <dl className="flex flex-wrap items-center gap-3 text-xs">
          <div className="rounded-xl bg-emerald-50 px-2.5 py-1">
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-emerald-800">Unggulan</dt>
            <dd className="font-bold tabular-nums text-emerald-900">{menuHealth.topMenus.length}</dd>
          </div>
          <div className="rounded-xl bg-amber-50 px-2.5 py-1">
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-amber-800">Kurang laku</dt>
            <dd className="font-bold tabular-nums text-amber-900">{menuHealth.slowMenuCount}</dd>
          </div>
          <div className="rounded-xl bg-ember-50 px-2.5 py-1">
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-ember-700">Tidak terjual</dt>
            <dd className="font-bold tabular-nums text-ember-700">{menuHealth.deadMenuCount}</dd>
          </div>
        </dl>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Kolom Kiri: Menu Terlaris */}
        <div className="space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <h5 className="text-sm font-semibold text-navy-900">Menu terlaris (VHP)</h5>
            <span className="text-[11px] text-navy-500">Porsi &amp; % kontribusi</span>
          </div>
          {menuHealth.topMenus.length === 0 ? (
            <p className="rounded-xl bg-cream-50 p-3 text-xs text-navy-600">Belum ada data</p>
          ) : (
            <ul className="space-y-2.5">
              {menuHealth.topMenus.map((item) => {
                const widthPct = Math.max(8, (item.salesSharePct / maxTopShare) * 100);
                return (
                  <li key={item.description} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span className="min-w-0 truncate font-medium text-navy-900" title={item.description}>
                        {item.description}
                      </span>
                      <span className="shrink-0 tabular-nums text-navy-700">
                        <strong className="text-navy-900">{fmtQty(item.qty)} porsi</strong> ({fmtPct1(item.salesSharePct)})
                      </span>
                    </div>
                    <div
                      className="h-2.5 w-full overflow-hidden rounded-full bg-cream-200"
                      role="img"
                      aria-label={`${item.description}: ${fmtQty(item.qty)} porsi, kontribusi ${fmtPct1(item.salesSharePct)}`}
                    >
                      <div className="h-full rounded-full bg-emerald-800" style={{ width: `${widthPct}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Kolom Kanan: Menu Kurang Laku & Tidak Terjual */}
        <div className="space-y-4">
          <div className="space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <h5 className="text-sm font-semibold text-navy-900">
                Kurang laku ({menuHealth.slowMenuCount} menu)
              </h5>
              <span className="text-[11px] text-navy-500">1-5 porsi / 90 hari</span>
            </div>

            {menuHealth.slowestSamples.length === 0 ? (
              <p className="rounded-xl bg-cream-50 p-3 text-xs text-navy-600">
                {menuHealth.slowMenuCount === 0 ? "Tidak ada menu kurang laku pada jendela 90 hari." : "Belum ada data"}
              </p>
            ) : (
              <ul className="space-y-2.5">
                {menuHealth.slowestSamples.map((item) => {
                  const widthPct = Math.max(10, (item.windowQty / maxSlowQty) * 100);
                  return (
                    <li key={item.description} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="min-w-0 truncate font-medium text-navy-900" title={item.description}>
                          {item.description}
                        </span>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="tabular-nums text-navy-600">
                            <strong className="text-amber-900">{fmtQty(item.windowQty)} porsi</strong> · {safeDate(item.lastSold)}
                          </span>
                          {onPickVhpTopic && (
                            <button
                              type="button"
                              onClick={() =>
                                onPickVhpTopic({
                                  id: `${outletKey}-slow-${item.description}`,
                                  focusKind: "menu-lambat",
                                  badge: "Menu kurang laku",
                                  outletKey,
                                  outletLabel,
                                  itemName: item.description,
                                  promoTitle: topMenuName
                                    ? `Paket Bundling ${item.description} & ${topMenuName}`
                                    : `Sorotan Menu ${item.description} di ${outletLabel}`,
                                  promoCategory: "Dorong menu kurang laku",
                                  insight: `Baru terjual ${fmtQty(item.windowQty)} porsi dalam 90 hari terakhir (terakhir ${safeDate(item.lastSold)}).`,
                                  suggestedAngle: topMenuName
                                    ? `Paketkan ${item.description} bersama ${topMenuName} untuk kunjungan sore atau hari biasa di ${outletLabel}.`
                                    : `Angkat keunikan rasa ${item.description} sebagai pilihan utama di ${outletLabel}.`,
                                })
                              }
                              className="rounded-full border border-cream-300 bg-cream-50 px-2 py-0.5 text-[11px] font-semibold text-navy-800 hover:border-navy-600 hover:bg-white"
                            >
                              Buat promo
                            </button>
                          )}
                        </div>
                      </div>
                      <div
                        className="h-2 w-full overflow-hidden rounded-full bg-cream-200"
                        role="img"
                        aria-label={`${item.description}: ${fmtQty(item.windowQty)} porsi dalam 90 hari`}
                      >
                        <div className="h-full rounded-full bg-amber-500" style={{ width: `${widthPct}%` }} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="space-y-2 border-t border-cream-200 pt-3">
            <div className="flex items-baseline justify-between gap-2">
              <h5 className="text-sm font-semibold text-navy-900">
                Tidak terjual 90 hari ({menuHealth.deadMenuCount} menu)
              </h5>
              <span className="text-[11px] text-navy-500">0 porsi di kasir POS</span>
            </div>

            {menuHealth.deadSamples.length === 0 ? (
              <p className="rounded-xl bg-cream-50 p-3 text-xs text-navy-600">
                {menuHealth.deadMenuCount === 0 ? "Semua menu aktif tercatat terjual dalam 90 hari terakhir." : "Belum ada data"}
              </p>
            ) : (
              <ul className="divide-y divide-cream-200 rounded-xl border border-ember-100 bg-ember-50/40 px-3">
                {menuHealth.deadSamples.map((item) => (
                  <li key={item.description} className="flex items-center justify-between gap-2 py-2 text-xs">
                    <span className="min-w-0 truncate font-medium text-navy-900" title={item.description}>
                      {item.description}
                    </span>
                    <span className="shrink-0 tabular-nums text-ember-700">
                      0 porsi · terakhir {safeDate(item.lastSold)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function ResortStayChartsPanel({
  stay,
  dataThrough,
  onPickVhpTopic,
}: {
  stay: InternalResortStaySignal;
  dataThrough: string | null;
  onPickVhpTopic?: (topic: VhpContentSeed) => void;
}) {
  const rooms = stay.roomTypesByShare;
  const maxNightShare = Math.max(1, ...rooms.map((r) => r.nightsSharePct));
  const seg = stay.segmentMixPct;
  const segments = [
    { key: "ota", label: "OTA", pct: seg.ota, barClass: "bg-navy-800" },
    { key: "corp", label: "Korporat", pct: seg.corp, barClass: "bg-emerald-800" },
    { key: "fit", label: "FIT", pct: seg.fit, barClass: "bg-emerald-600" },
    { key: "walkIn", label: "Walk-In", pct: seg.walkIn, barClass: "bg-amber-500" },
    { key: "other", label: "Lainnya", pct: seg.other, barClass: "bg-cream-400" },
  ];
  const segSum = segments.reduce((acc, s) => acc + Math.max(0, s.pct), 0);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Chart 1: Tipe Kamar Terpadat vs Terendah */}
      <section className="space-y-4 rounded-2xl border border-cream-300 bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-cream-200 pb-3">
          <div>
            <h4 className="text-base font-semibold text-navy-900">Sebaran Tipe Kamar (VHP)</h4>
            <p className="text-xs text-navy-600">
              Porsi malam kamar terpadat hingga terendah sampai {safeDate(dataThrough)}.
            </p>
          </div>
          {stay.occPct !== null && (
            <div className="rounded-xl bg-cream-100 px-3 py-1.5 text-right">
              <span className="block text-[10px] font-semibold uppercase tracking-wide text-navy-500">
                Okupansi VHP
              </span>
              <span className="text-sm font-bold tabular-nums text-navy-900">
                {fmtPct1(stay.occPct)}
              </span>
              <span className="ml-1.5 text-[11px] tabular-nums text-navy-600">
                ({stay.nightsObserved} malam)
              </span>
            </div>
          )}
        </div>

        {rooms.length === 0 ? (
          <p className="rounded-xl bg-cream-50 p-3 text-xs text-navy-600">Belum ada data</p>
        ) : (
          <ul className="space-y-3">
            {rooms.map((room, idx) => {
              const isTop = idx === 0;
              const isLow = rooms.length > 1 && idx === rooms.length - 1;
              const widthPct = Math.max(8, (room.nightsSharePct / maxNightShare) * 100);
              return (
                <li key={room.code ?? room.name} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium text-navy-900" title={room.name}>
                        {room.name}
                      </span>
                      {isTop && (
                        <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-900">
                          Terpadat
                        </span>
                      )}
                      {isLow && (
                        <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                          Terendah
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="tabular-nums text-navy-700">
                        <strong className="text-navy-900">{fmtPct1(room.nightsSharePct)}</strong> malam · {fmtPct1(room.revenueSharePct)} porsi
                      </span>
                      {isLow && onPickVhpTopic && (
                        <button
                          type="button"
                          onClick={() =>
                            onPickVhpTopic({
                              id: `resort-room-${room.name}`,
                              focusKind: "kamar-sepi",
                              badge: "Kamar perlu dorongan",
                              outletKey: "resort",
                              outletLabel: "Kamar & Resort",
                              itemName: room.name,
                              promoTitle: `Paket Menginap ${room.name} + Hot Spring Aquamedic`,
                              promoCategory: "Dorong okupansi tipe kamar",
                              insight: `Kontribusi malam ${room.name} tercatat ${fmtPct1(room.nightsSharePct)} (terendah dibanding ${rooms[0].name} ${fmtPct1(rooms[0].nightsSharePct)}).`,
                              suggestedAngle: `Dorong pemesanan langsung hari biasa untuk ${room.name} lewat paket nilai tambah Hot Spring Aquamedic dan sarapan.`,
                            })
                          }
                          className="rounded-full border border-cream-300 bg-cream-50 px-2 py-0.5 text-[11px] font-semibold text-navy-800 hover:border-navy-600 hover:bg-white"
                        >
                          Buat promo
                        </button>
                      )}
                    </div>
                  </div>
                  <div
                    className="h-2.5 w-full overflow-hidden rounded-full bg-cream-200"
                    role="img"
                    aria-label={`${room.name}: ${fmtPct1(room.nightsSharePct)} malam kamar, ${fmtPct1(room.revenueSharePct)} porsi`}
                  >
                    <div
                      className={cn("h-full rounded-full", isLow ? "bg-amber-500" : isTop ? "bg-emerald-800" : "bg-navy-700")}
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Chart 2: Komposisi Segmen Tamu */}
      <section className="space-y-4 rounded-2xl border border-cream-300 bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-cream-200 pb-3">
          <div>
            <h4 className="text-base font-semibold text-navy-900">Komposisi Segmen Tamu (VHP)</h4>
            <p className="text-xs text-navy-600">
              Sebaran malam kamar berdasarkan asal reservasi tamu.
            </p>
          </div>
          {stay.directVsOtaRatio !== null && (
            <span className="rounded-full bg-cream-100 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-navy-800">
              Langsung vs OTA: {stay.directVsOtaRatio.toLocaleString("id-ID", { maximumFractionDigits: 2 })}x
            </span>
          )}
        </div>

        {segSum <= 0 ? (
          <p className="rounded-xl bg-cream-50 p-3 text-xs text-navy-600">Belum ada data</p>
        ) : (
          <div className="space-y-3">
            <div
              role="img"
              aria-label={`Komposisi segmen tamu: ${segments.map((s) => `${s.label} ${fmtPct1(s.pct)}`).join(", ")}`}
              className="flex h-4 w-full overflow-hidden rounded-full bg-cream-200"
            >
              {segments
                .filter((s) => s.pct > 0)
                .map((s) => (
                  <div
                    key={s.key}
                    className={cn("h-full", s.barClass)}
                    style={{ width: `${(s.pct / segSum) * 100}%` }}
                    title={`${s.label}: ${fmtPct1(s.pct)}`}
                  />
                ))}
            </div>

            <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
              {segments.map((s) => (
                <div key={s.key} className="flex items-center gap-2 rounded-xl bg-cream-50 px-2.5 py-2">
                  <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", s.barClass)} aria-hidden />
                  <div className="min-w-0">
                    <dt className="text-[11px] text-navy-600">{s.label}</dt>
                    <dd className="font-semibold tabular-nums text-navy-900">{fmtPct1(s.pct)}</dd>
                  </div>
                </div>
              ))}
            </dl>

            <p className="rounded-xl bg-cream-50 px-3 py-2 text-xs text-navy-700">
              {seg.ota >= 50
                ? "Porsi OTA mendominasi reservasi kamar. Prioritaskan paket reservasi langsung hari biasa bernilai tambah (Hot Spring Aquamedic dan sarapan)."
                : "Bauran segmen tamu relatif seimbang antara kanal langsung, korporat, dan OTA. Pertahankan penawaran nilai tambah untuk kunjungan hari biasa."}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function AllOutletsVhpOverview({
  signals,
  onSelectOutlet,
}: {
  signals: InternalOutletSignalsMap;
  onSelectOutlet?: (outlet: OutletChoice) => void;
}) {
  const combinedAudit: InternalPromoAuditSignal = {
    totalAudited: 0,
    naikCount: 0,
    naikTipisCount: 0,
    tidakNaikCount: 0,
    sedikitCount: 0,
    menungguDataCount: 0,
    topLifts: [],
    noLiftSamples: [],
  };

  for (const item of OUTLET_ITEMS) {
    const pa = signals[item.key]?.promoAudit;
    if (!pa) continue;
    combinedAudit.totalAudited += pa.totalAudited;
    combinedAudit.naikCount += pa.naikCount;
    combinedAudit.naikTipisCount += pa.naikTipisCount;
    combinedAudit.tidakNaikCount += pa.tidakNaikCount;
    combinedAudit.sedikitCount += pa.sedikitCount;
    combinedAudit.menungguDataCount += pa.menungguDataCount;
    combinedAudit.topLifts.push(...pa.topLifts);
    combinedAudit.noLiftSamples.push(...pa.noLiftSamples);
  }

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-2xl border border-cream-300 bg-white p-4">
        <div className="border-b border-cream-200 pb-2.5">
          <h4 className="text-base font-semibold text-navy-900">Perbandingan Sinyal VHP 6 Outlet</h4>
          <p className="text-xs text-navy-600">
            Ringkasan kesehatan menu POS 90 hari, okupansi kamar, dan hasil audit promo tiap outlet. Pilih outlet untuk melihat detail grafik.
          </p>
        </div>

        <ul className="divide-y divide-cream-200">
          {OUTLET_ITEMS.map((item) => {
            const sig = signals[item.key];
            const mh = sig?.menuHealth;
            const rs = sig?.resortStay;
            const pa = sig?.promoAudit;
            const totalMenuBuckets = mh ? mh.topMenus.length + mh.slowMenuCount + mh.deadMenuCount : 0;

            return (
              <li key={item.key} className="grid grid-cols-1 items-center gap-3 py-3 sm:grid-cols-[11rem_1fr_auto]">
                <div className="min-w-0">
                  {onSelectOutlet ? (
                    <button
                      type="button"
                      onClick={() => onSelectOutlet(item.key)}
                      className="text-left text-sm font-semibold text-navy-900 underline-offset-2 hover:underline"
                    >
                      {item.label}
                    </button>
                  ) : (
                    <span className="text-sm font-semibold text-navy-900">{item.label}</span>
                  )}
                  <p className="truncate text-[11px] text-navy-500">
                    {sig?.dataThrough ? `Data s.d. ${safeDate(sig.dataThrough)}` : "Belum ada data"}
                  </p>
                </div>

                {item.key === "resort" ? (
                  rs && rs.occPct !== null ? (
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                        <span className="text-navy-700">
                          Okupansi VHP <strong className="tabular-nums text-navy-900">{fmtPct1(rs.occPct)}</strong> ({rs.nightsObserved} malam)
                        </span>
                        {rs.roomTypesByShare.length > 0 && (
                          <span className="text-[11px] text-navy-500">
                            Terpadat: {rs.roomTypesByShare[0].name}
                          </span>
                        )}
                      </div>
                      <div
                        className="h-2.5 w-full overflow-hidden rounded-full bg-cream-200"
                        role="img"
                        aria-label={`Okupansi Kamar dan Resort ${fmtPct1(rs.occPct)}`}
                      >
                        <div className="h-full rounded-full bg-emerald-800" style={{ width: `${Math.min(100, Math.max(4, rs.occPct))}%` }} />
                      </div>
                    </div>
                  ) : (
                    <span className="text-xs text-navy-500">Belum ada data</span>
                  )
                ) : mh && totalMenuBuckets > 0 ? (
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                      <span className="truncate text-navy-700">
                        Terlaris: <strong className="text-navy-900">{mh.topMenus[0]?.description ?? "Belum ada data"}</strong>
                      </span>
                      <span className="shrink-0 tabular-nums text-[11px] text-navy-600">
                        {mh.slowMenuCount} kurang laku · {mh.deadMenuCount} tidak terjual
                      </span>
                    </div>
                    <div
                      className="flex h-2.5 w-full overflow-hidden rounded-full bg-cream-200"
                      role="img"
                      aria-label={`${item.label}: ${mh.topMenus.length} unggulan, ${mh.slowMenuCount} kurang laku, ${mh.deadMenuCount} tidak terjual`}
                    >
                      <div className="h-full bg-emerald-800" style={{ width: `${(mh.topMenus.length / totalMenuBuckets) * 100}%` }} />
                      <div className="h-full bg-amber-500" style={{ width: `${(mh.slowMenuCount / totalMenuBuckets) * 100}%` }} />
                      <div className="h-full bg-ember-500" style={{ width: `${(mh.deadMenuCount / totalMenuBuckets) * 100}%` }} />
                    </div>
                  </div>
                ) : (
                  <span className="text-xs text-navy-500">Belum ada data</span>
                )}

                <div className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums">
                  {pa && pa.totalAudited > 0 ? (
                    <>
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-900">
                        {pa.naikCount} naik
                      </span>
                      <span className="rounded-full bg-ember-50 px-2 py-0.5 font-semibold text-ember-700">
                        {pa.tidakNaikCount} tidak naik
                      </span>
                    </>
                  ) : (
                    <span className="text-navy-500">Belum ada audit promo</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <PromoAuditChartPanel
        audit={combinedAudit}
        title="Ringkasan Promo Berhasil vs Belum Berhasil (6 Outlet)"
        subtitle="Gabungan hasil audit kasir VHP 7 hari sebelum dibanding 7 hari sejak tayang."
      />
    </div>
  );
}

/**
 * Visualisasi chart dan insight operasional VHP Sanghyang (Zero Mock Data, Zero Rupiah Leak,
 * bebas TPK BPS/Market Cap/Pangsa Pasar, bebas em dash, dan bebas nama mesin AI).
 */
export function SnVhpStrategyCharts({
  selectedOutlet,
  outletLabel,
  internalSignals,
  onPickVhpTopic,
  onSelectOutlet,
}: SnVhpStrategyChartsProps) {
  if (!internalSignals) {
    return (
      <EmptyVhpState
        title={`Grafik & Insight VHP (${outletLabel})`}
        description={`Data sinyal operasional VHP untuk ${outletLabel} belum tersedia pada periode ini.`}
      />
    );
  }

  if (selectedOutlet === "all") {
    return <AllOutletsVhpOverview signals={internalSignals} onSelectOutlet={onSelectOutlet} />;
  }

  const sig = internalSignals[selectedOutlet];
  if (!sig) {
    return (
      <EmptyVhpState
        title={`Grafik & Insight VHP (${outletLabel})`}
        description={`Data sinyal operasional VHP untuk ${outletLabel} belum tersedia pada periode ini.`}
      />
    );
  }

  if (selectedOutlet === "resort") {
    return (
      <div className="space-y-4">
        {sig.resortStay ? (
          <ResortStayChartsPanel
            stay={sig.resortStay}
            dataThrough={sig.dataThrough}
            onPickVhpTopic={onPickVhpTopic}
          />
        ) : (
          <EmptyVhpState
            title="Sebaran Tipe Kamar & Segmen Tamu (VHP)"
            description="Belum ada data okupansi atau jurnal kamar VHP pada periode ini."
          />
        )}
        <PromoAuditChartPanel
          audit={sig.promoAudit}
          title={`Promo Berhasil vs Belum Berhasil (${outletLabel})`}
          subtitle="Evaluasi kasir VHP 7 hari sebelum dibanding 7 hari sejak promo tayang."
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {sig.menuHealth ? (
        <MenuHealthChartPanel
          outletKey={selectedOutlet}
          outletLabel={outletLabel}
          menuHealth={sig.menuHealth}
          onPickVhpTopic={onPickVhpTopic}
        />
      ) : (
        <EmptyVhpState
          title={`Menu Terlaris vs Kurang Laku (${outletLabel})`}
          description={`Belum ada data penjualan menu kasir POS VHP untuk ${outletLabel} dalam 90 hari terakhir.`}
        />
      )}

      <PromoAuditChartPanel
        audit={sig.promoAudit}
        title={`Promo Berhasil vs Belum Berhasil (${outletLabel})`}
        subtitle="Evaluasi kasir VHP 7 hari sebelum dibanding 7 hari sejak promo tayang."
      />
    </div>
  );
}
