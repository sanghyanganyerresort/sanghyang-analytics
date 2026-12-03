/**
 * Main Store is shown in three parts (owner, 3 Dec 2026). The VHP article number says which: 11xx is
 * food, 22xx is beverage, everything else (cleaning, guest supplies, office) is "Lain-lain". Items
 * added on the web get an MSW code and so land in Lain-lain until staff give them a VHP number.
 */
export type MainStorePart = "makanan" | "minuman" | "lain";

export const MAIN_STORE_PARTS: readonly { id: MainStorePart; label: string }[] = [
  { id: "makanan", label: "Makanan" },
  { id: "minuman", label: "Minuman" },
  { id: "lain", label: "Lain-lain" },
];

export function mainStorePart(itemCode: string): MainStorePart {
  const code = itemCode.trim();
  if (code.startsWith("11")) return "makanan";
  if (code.startsWith("22")) return "minuman";
  return "lain";
}
