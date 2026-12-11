import type { ListingValue } from "vestry-off-chain";
import { describe, expect, it } from "vitest";

import { unlockLine, valueHeadline } from "./listingValue";

const DAY = 86_400_000;
const ADA = 1_000_000n;
const ada = (discountBps: number, unlockMsLeft = 30 * DAY): ListingValue => ({
  kind: "ada",
  valueLovelace: 1000n * ADA,
  priceLovelace: 800n * ADA,
  discountBps,
  unlockMsLeft,
});

describe("listing value line", () => {
  it("states a discount against the grant", () => {
    expect(valueHeadline(ada(2000), "tADA")).toBe("20% below the 1,000 tADA in the grant");
    expect(valueHeadline(ada(3333), "tADA")).toBe("33.3% below the 1,000 tADA in the grant");
  });

  it("states a premium, and a price at the grant's value", () => {
    expect(valueHeadline(ada(-1250), "tADA")).toBe("12.5% above the 1,000 tADA in the grant");
    expect(valueHeadline(ada(5), "tADA")).toBe("Priced at the 1,000 tADA in the grant");
  });

  it("prices a token grant per unit", () => {
    const v: ListingValue = {
      kind: "token",
      unit: "ac".repeat(28) + "7456455354",
      quantity: 4000n,
      priceLovelace: 100n * ADA,
      lovelacePerUnit: 25_000,
      unlockMsLeft: 0,
    };
    expect(valueHeadline(v, "tADA")).toBe("0.025 tADA per tVEST");
  });

  it("says how long the rest takes to unlock", () => {
    expect(unlockLine(ada(0, 30 * DAY))).toBe("Unlocks over 30 days");
    expect(unlockLine(ada(0, 3 * 3_600_000))).toBe("Unlocks over 1 day");
    expect(unlockLine(ada(0, 0))).toBe("Fully unlocked");
  });
});
