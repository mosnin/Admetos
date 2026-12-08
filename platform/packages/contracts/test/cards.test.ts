import { describe, expect, it } from "vitest";
import { CARD_TOOLS, CARDS_EVENT_DATA, CARDS_EVENT_TYPES, formatMinor, GrantLimits, PayArguments, toMinorUnits } from "../src/index.js";

describe("money", () => {
  it("reads exact decimal amounts into integer minor units, never rounding", () => {
    expect(toMinorUnits("23.06", "USD")).toBe(2306);
    expect(toMinorUnits("23", "USD")).toBe(2300);
    expect(toMinorUnits("23.5", "EUR")).toBe(2350);
    expect(toMinorUnits("1500", "JPY")).toBe(1500);
    expect(() => toMinorUnits("23.061", "USD")).toThrow();
    expect(() => toMinorUnits("1.5", "JPY")).toThrow();
    expect(() => toMinorUnits("-1", "USD")).toThrow();
    expect(() => toMinorUnits("1e3", "USD")).toThrow();
  });

  it("formats minor units for display", () => {
    expect(formatMinor(123456, "USD")).toBe("1,234.56 USD");
    expect(formatMinor(1500, "JPY")).toBe("1,500 JPY");
  });
});

describe("pay", () => {
  it("takes ids, a domain and an integer amount, and nothing that could be card data", () => {
    const ok = { grantId: "cgr_0123456789abcdef", merchantDomain: "shop.example", amount: 100, currency: "USD", description: "A cable", idempotencyKey: "order-0001" };
    expect(PayArguments.safeParse(ok).success).toBe(true);
    expect(PayArguments.safeParse({ ...ok, amount: 1.5 }).success).toBe(false);
    expect(PayArguments.safeParse({ ...ok, currency: "usd" }).success).toBe(false);
    expect(PayArguments.safeParse({ ...ok, merchantDomain: "https://shop.example/x" }).success).toBe(false);
    expect(PayArguments.safeParse({ ...ok, card: { number: "x" } }).success).toBe(false);
  });

  it("is declared external, in billing, and compensated by cancel_payment", () => {
    expect(CARD_TOOLS.find((t) => t.name === "pay")).toMatchObject({ effect: "external", areas: ["billing"], compensation: { tool: "cancel_payment" } });
  });

  it("refuses a grant whose payment cap exceeds its period", () => {
    const base = { currency: "USD", perPayment: 100, periodLimit: 1000, period: "week", expiresAt: "2027-01-01T00:00:00Z" };
    expect(GrantLimits.safeParse(base).success).toBe(true);
    expect(GrantLimits.safeParse({ ...base, perPayment: 1001 }).success).toBe(false);
  });
});

describe("events", () => {
  it("are strict: ids and amounts only", () => {
    const requested = { org: "org_acme0001", paymentId: "cpy_0123456789abcdef", grantId: "cgr_0123456789abcdef", cardId: "crd_0123456789abcdef", agentId: "agt_buyer001", amount: 100, currency: "USD" };
    const schema = CARDS_EVENT_DATA[CARDS_EVENT_TYPES.spendRequested];
    expect(schema.safeParse(requested).success).toBe(true);
    expect(schema.safeParse({ ...requested, last4: "1234" }).success).toBe(false);
    expect(schema.safeParse({ ...requested, merchant: "shop.example" }).success).toBe(false);
  });
});
