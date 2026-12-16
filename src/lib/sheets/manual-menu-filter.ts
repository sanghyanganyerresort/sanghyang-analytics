const MANUAL_BREAKFAST_BANQUET_RE = /\b(breakfast\b.*\bfit|banquet)\b/i;

/**
 * Menu Breakfast FIT & Banquet tidak memakai resep tetap di VHP karena lauk/komposisi berubah setiap hari;
 * bahan keluar dicatat manual melalui fitur khusus (out_manual_menu) dan kebal timpa sinkronisasi VHP.
 */
export function isManualBreakfastOrBanquetMenu(itemName: string): boolean {
  return MANUAL_BREAKFAST_BANQUET_RE.test(itemName.trim());
}
