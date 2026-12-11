import type { UTxO } from "@meshsdk/core";
import type { VestingDatum } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { listingValue, unlockDaysLeft } from "./listing-value.js";
import type { GrantReport } from "./position-health.js";

// Pure tests: a grant report built by hand, no chain.

const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
const POLICY = "ab".repeat(28);
const TOKEN = POLICY + "5445535400"; // any asset name
const ADA = 1_000_000n;

function grant(vesting: VestingDatum["vesting"], amount: { unit: string; quantity: string }[], end = T0 + 30 * DAY): GrantReport {
  const datum: VestingDatum = {
    beneficiary: { kind: "script", hash: "11".repeat(28) },
    locker: { kind: "key", hash: "22".repeat(28) },
    vesting,
    startTime: T0 - 10 * DAY,
    endTime: end,
    recoveryTime: end + 30 * DAY,
  };
  const utxo = { input: { txHash: "00".repeat(32), outputIndex: 0 }, output: { address: "addr_test", amount } } as UTxO;
  return { status: "Healthy", reasons: [], utxo, datum, required: [], claimable: [], msToRecovery: null };
}

const adaGrant = (held: bigint, end?: number) =>
  grant([{ policyId: "", assetName: "", total: 1000n * ADA }], [{ unit: "lovelace", quantity: String(held) }], end);

describe("listingValue", () => {
  it("states the discount and unlock time of an ada grant", () => {
    const v = listingValue(adaGrant(1000n * ADA), 800n * ADA, T0);
    expect(v).toEqual({
      kind: "ada",
      valueLovelace: 1000n * ADA,
      priceLovelace: 800n * ADA,
      discountBps: 2000,
      unlockMsLeft: 30 * DAY,
    });
    expect(unlockDaysLeft(v!)).toBe(30);
  });

  it("a fully vested grant has nothing left to unlock", () => {
    const v = listingValue(adaGrant(400n * ADA, T0 - DAY), 390n * ADA, T0);
    expect(v?.unlockMsLeft).toBe(0);
    expect(unlockDaysLeft(v!)).toBe(0);
    expect(v?.kind === "ada" && v.discountBps).toBe(250);
  });

  it("an empty grant (balance 0) has no value to compare", () => {
    expect(listingValue(adaGrant(0n), 10n * ADA, T0)).toBeNull();
  });

  it("truncates toward zero, so a discount is never overstated", () => {
    // (3 - 2) / 3 = 33.33..% → 3333 bps, not 3334
    const v = listingValue(adaGrant(3n * ADA), 2n * ADA, T0);
    expect(v?.kind === "ada" && v.discountBps).toBe(3333);
    // a price above the value is a premium: negative bps
    const p = listingValue(adaGrant(3n * ADA), 4n * ADA, T0);
    expect(p?.kind === "ada" && p.discountBps).toBe(-3333);
  });

  it("rounds part-days up", () => {
    const v = listingValue(adaGrant(ADA, T0 + DAY + 1), ADA, T0);
    expect(unlockDaysLeft(v!)).toBe(2);
  });

  it("prices a token grant per unit", () => {
    const g = grant(
      [{ policyId: POLICY, assetName: "5445535400", total: 5000n }],
      [
        { unit: "lovelace", quantity: String(2n * ADA) },
        { unit: TOKEN, quantity: "4000" },
      ],
    );
    const v = listingValue(g, 100n * ADA, T0);
    expect(v).toMatchObject({ kind: "token", unit: TOKEN, quantity: 4000n, priceLovelace: 100n * ADA });
    expect(v?.kind === "token" && v.lovelacePerUnit).toBe(25_000);
  });

  it("returns null without a decoded grant or a positive price", () => {
    expect(listingValue(null, ADA, T0)).toBeNull();
    expect(listingValue({ ...adaGrant(ADA), datum: null }, ADA, T0)).toBeNull();
    expect(listingValue(adaGrant(ADA), 0n, T0)).toBeNull();
  });
});
