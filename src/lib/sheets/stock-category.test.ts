import { describe, expect, it } from "vitest";
import { stockCategory, stockCategoriesPresent } from "./stock-category";

describe("stockCategory", () => {
  it("reads the kind of item from the first digit of the VHP article number", () => {
    expect(stockCategory("1101001")).toBe("food");
    expect(stockCategory("2201001")).toBe("beverage");
    expect(stockCategory("3327037")).toBe("material");
    expect(stockCategory("4451130")).toBe("engineering");
    expect(stockCategory("5501019")).toBe("project");
  });

  it("puts codes without a VHP number in Lain-lain", () => {
    expect(stockCategory("ENW-0001")).toBe("lain");
    expect(stockCategory("9900001")).toBe("lain");
    expect(stockCategory("  ")).toBe("lain");
  });
});

describe("stockCategoriesPresent", () => {
  it("lists only the kinds a store holds, in the owner's PDF order", () => {
    const parts = stockCategoriesPresent(["5501019", "4451130", "3327037", "4451131", "2201001"]);
    expect(parts.map((p) => p.id)).toEqual(["material", "engineering", "project", "beverage"]);
    expect(parts.map((p) => p.label)).toEqual(["Material", "Engineering", "Project", "Beverage"]);
  });

  it("returns nothing to pick when a store holds a single kind", () => {
    expect(stockCategoriesPresent(["4451130", "4451131"])).toEqual([]);
    expect(stockCategoriesPresent([])).toEqual([]);
  });
});
