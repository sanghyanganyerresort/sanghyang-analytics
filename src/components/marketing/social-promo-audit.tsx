"use client";

import { rangeText } from "@/lib/format-date";
import type { OutletPromoAuditData } from "@/lib/marketing/outlet-promo-audit";
import { OutletPromoAudit } from "./outlet-promo-audit";

/**
 * Audit Promo Outlet pada tab Strategy: menampilkan grafik revenue harian kasir VHP
 * dengan penanda seluruh promo dan event Sanghyang pada periode terpilih beserta
 * perbandingan batang 2 lapis (menu dipromosikan vs non-promo) dan rincian penjualan kasir.
 */
export function SocialPromoAuditView({
  startDate,
  endDate,
  outletLabel,
  outletPromo,
  dataUntil = null,
}: {
  startDate: string;
  endDate: string;
  outletLabel: string;
  outletPromo: OutletPromoAuditData;
  dataUntil?: string | null;
}) {
  const range = rangeText(startDate, endDate);
  const tillUntil = outletPromo.dataUntil ?? dataUntil;
  const uniformComparison = outletPromo.panels[0]?.comparison?.label ?? null;

  return (
    <section aria-labelledby="audit-promo-outlet" className="skeuo-card space-y-4 p-4">
      <div className="border-b border-cream-300 pb-3">
        <p className="text-[11px] font-bold uppercase tracking-wider text-navy-500">Audit Promo Outlet</p>
        <h3 id="audit-promo-outlet" className="mt-0.5 text-lg font-semibold text-navy-900">
          {outletLabel} · {range}
        </h3>
        <p className="mt-1 text-sm text-navy-600">
          Revenue harian tiap outlet dari kasir VHP, menampilkan seluruh promo dan event Sanghyang pada periode terpilih beserta dampak penjualannya. Klik promo atau event untuk
          mengarsir harinya di grafik dan membuka rincian penjualan barang kasir VHP.
          {uniformComparison ? ` Pembanding seragam seluruh outlet: ${uniformComparison}.` : ""} Data kasir sampai{" "}
          {tillUntil ? rangeText(tillUntil, tillUntil) : "belum ada"}.
        </p>
      </div>
      <OutletPromoAudit panels={outletPromo.panels} problem={outletPromo.problem} range={range} />
    </section>
  );
}
