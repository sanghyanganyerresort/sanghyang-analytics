import { describe, expect, it } from "vitest";
import { emailToUsername, isAppAccount, isReservedUsername, usernameToEmail } from "./username";

describe("usernameToEmail", () => {
  it("maps an account that predates the convention to its real address", () => {
    expect(usernameToEmail("demon")).toBe("demon@gmail.com");
  });

  it("maps login aliases to their canonical account address", () => {
    expect(usernameToEmail("direksi")).toBe("owner@sanghyang-analytics.local");
    expect(usernameToEmail("  Direksi ")).toBe("owner@sanghyang-analytics.local");
  });

  it("falls back to the internal domain for everyone else", () => {
    expect(usernameToEmail("budi")).toBe("budi@sanghyang-analytics.local");
    expect(usernameToEmail("admin")).toBe("admin@sanghyang-analytics.local");
  });

  it("normalises what the user typed before looking it up", () => {
    // a phone keyboard capitalising the first letter must not break login
    expect(usernameToEmail("  Demon ")).toBe("demon@gmail.com");
    expect(usernameToEmail("BUDI")).toBe("budi@sanghyang-analytics.local");
  });

  it("does not let a typed email masquerade as a username", () => {
    expect(usernameToEmail("demon@gmail.com")).toBe("demon@gmail.com@sanghyang-analytics.local");
  });

  it("is safe against Object.prototype keys", () => {
    expect(usernameToEmail("constructor")).toBe("constructor@sanghyang-analytics.local");
    expect(usernameToEmail("toString")).toBe("tostring@sanghyang-analytics.local");
  });
});

describe("emailToUsername", () => {
  it("undoes the convention", () => {
    expect(emailToUsername("budi@sanghyang-analytics.local")).toBe("budi");
  });

  it("recovers a username that maps to a real address", () => {
    expect(emailToUsername("demon@gmail.com")).toBe("demon");
  });

  it("shows an unmapped outside address as-is rather than mangling it", () => {
    expect(emailToUsername("someone@example.com")).toBe("someone@example.com");
  });
});

describe("isAppAccount", () => {
  it("accepts canonical convention-domain and mapped accounts, rejects other apps' users", () => {
    expect(isAppAccount("awi@sanghyang-analytics.local")).toBe(true);
    expect(isAppAccount("owner@sanghyang-analytics.local")).toBe(true);
    expect(isAppAccount("Demon@Gmail.com")).toBe(true);
    expect(isAppAccount("awi@vola.local")).toBe(false);
    expect(isAppAccount("someone@gmail.com")).toBe(false);
  });

  it("rejects non-canonical duplicate shadow emails such as demon@sanghyang-analytics.local and direksi@sanghyang-analytics.local", () => {
    expect(isAppAccount("demon@sanghyang-analytics.local")).toBe(false);
    expect(isAppAccount("DEMON@SANGHYANG-ANALYTICS.LOCAL")).toBe(false);
    expect(isAppAccount("direksi@sanghyang-analytics.local")).toBe(false);
    expect(isAppAccount("DIREKSI@SANGHYANG-ANALYTICS.LOCAL")).toBe(false);
    expect(isAppAccount("@sanghyang-analytics.local")).toBe(false);
    expect(isAppAccount("")).toBe(false);
    expect(isAppAccount("foo@bar@sanghyang-analytics.local")).toBe(false);
  });
});

describe("isReservedUsername", () => {
  it("identifies mapped accounts and login aliases so createUser never creates shadow duplicates", () => {
    expect(isReservedUsername("demon")).toBe(true);
    expect(isReservedUsername("  DEMON ")).toBe(true);
    expect(isReservedUsername("direksi")).toBe(true);
    expect(isReservedUsername("Direksi")).toBe(true);
    expect(isReservedUsername("owner")).toBe(false);
    expect(isReservedUsername("awi")).toBe(false);
    expect(isReservedUsername("constructor")).toBe(false);
    expect(isReservedUsername("toString")).toBe(false);
  });
});
