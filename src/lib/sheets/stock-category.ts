/**
 * The owner's stock list (Inventory List Nov 2026) splits every division by kind of item: Material,
 * Engineering, Project, Food, Beverage. The VHP article number already carries that kind in its first
 * digit (Engineering pages 1-6: 22 Material = 3xxx, 221 Engineering = 4xxx, 49 Project = 5xxx), so the
 * kind is read from the code instead of being stored twice. Codes made on the web have no VHP number
 * and land in Lain-lain until staff give them one.
 */
export type StockCategory = "material" | "engineering" | "project" | "food" | "beverage" | "lain";

/** PDF order: Engineering Store lists Material, Engineering, Project, Beverage; Housekeeping Material, Engineering, Food, Beverage. */
export const STOCK_CATEGORIES: readonly { id: StockCategory; label: string }[] = [
  { id: "material", label: "Material" },
  { id: "engineering", label: "Engineering" },
  { id: "project", label: "Project" },
  { id: "food", label: "Food" },
  { id: "beverage", label: "Beverage" },
  { id: "lain", label: "Lain-lain" },
];

const BY_FIRST_DIGIT: Record<string, StockCategory> = {
  "1": "food",
  "2": "beverage",
  "3": "material",
  "4": "engineering",
  "5": "project",
};

export function stockCategory(itemCode: string): StockCategory {
  const code = itemCode.trim();
  if (!/^\d+$/.test(code)) return "lain";
  return BY_FIRST_DIGIT[code[0]] ?? "lain";
}

/** Kinds held by a store, in PDF order; empty when there is only one kind and so nothing to pick. */
export function stockCategoriesPresent(itemCodes: readonly string[]): { id: StockCategory; label: string }[] {
  const present = new Set(itemCodes.map(stockCategory));
  const parts = STOCK_CATEGORIES.filter((c) => present.has(c.id));
  return parts.length > 1 ? parts : [];
}
