import { assetUnit, type GrantReport } from "./position-health.js";

// What a listing offers for its price. Buying a position NFT moves the whole
// grant to the buyer: everything the grant UTxO holds of its vested assets,
// claimable now or as the schedule unlocks it. These pure functions compare
// the asking price with that value, so a buyer sees the discount (or premium)
// and how long the rest takes to unlock before paying.

const DAY_MS = 24 * 60 * 60 * 1000;
const BPS = 10_000n;

export type ListingValue =
  | {
      kind: "ada";
      /** Lovelace the grant holds; all of it goes to the buyer. */
      valueLovelace: bigint;
      priceLovelace: bigint;
      /**
       * `(value - price) / value` in basis points, truncated toward zero so a
       * discount is never overstated. Negative = priced above the grant.
       */
      discountBps: number;
      /** Milliseconds until the schedule has unlocked everything (0 once ended). */
      unlockMsLeft: number;
    }
  | {
      kind: "token";
      /** Mesh unit of the vested token (policy id + asset name). */
      unit: string;
      /** Quantity of that token the grant holds. */
      quantity: bigint;
      priceLovelace: bigint;
      /** Price per whole token unit, in lovelace (fractional). */
      lovelacePerUnit: number;
      unlockMsLeft: number;
    };

function held(grant: GrantReport, unit: string): bigint {
  return grant.utxo.output.amount
    .filter((a) => a.unit === unit)
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
}

/**
 * The value behind a listing at `now`, or null when it cannot be stated: no
 * decoded grant, a non-positive price, or nothing left in the grant. An ada
 * grant is compared with the price directly; a token grant (or a grant that
 * vests a token alongside ada) gets a price per token unit instead.
 */
export function listingValue(grant: GrantReport | null, priceLovelace: bigint, now: number): ListingValue | null {
  if (grant === null || grant.datum === null || priceLovelace <= 0n) return null;
  const unlockMsLeft = Math.max(0, grant.datum.endTime - now);
  const units = [...new Set(grant.datum.vesting.map(assetUnit))];
  const token = units.find((u) => u !== "lovelace");
  if (token !== undefined) {
    const quantity = held(grant, token);
    if (quantity <= 0n) return null;
    return {
      kind: "token",
      unit: token,
      quantity,
      priceLovelace,
      lovelacePerUnit: Number(priceLovelace) / Number(quantity),
      unlockMsLeft,
    };
  }
  if (units.length === 0) return null;
  const valueLovelace = held(grant, "lovelace");
  if (valueLovelace <= 0n) return null;
  return {
    kind: "ada",
    valueLovelace,
    priceLovelace,
    discountBps: Number(((valueLovelace - priceLovelace) * BPS) / valueLovelace),
    unlockMsLeft,
  };
}

/** Whole days until everything unlocks, rounded up (0 once the schedule ended). */
export function unlockDaysLeft(v: Pick<ListingValue, "unlockMsLeft">): number {
  return Math.ceil(v.unlockMsLeft / DAY_MS);
}
