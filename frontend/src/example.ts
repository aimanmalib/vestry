// The illustrative listing shown when the market has nothing on sale (or no
// deployment to read). Pure: the figures come from config, the dates are
// placed around `now`, and the value line uses the same shape the real rows
// use. It is never backed by a grant and offers no Buy.

import type { ListingValue } from "vestry-off-chain";

import type { Schedule } from "./chain";

export type ExampleListingConfig = {
  /** Lovelace the illustrative grant holds. */
  holdsLovelace: bigint;
  /** Asking price, in lovelace. */
  priceLovelace: bigint;
  /** How long ago the schedule started (ms). */
  startedAgoMs: number;
  /** Schedule length, start to end (ms). */
  durationMs: number;
  /** Recovery time = end + this (ms). */
  recoveryAfterEndMs: number;
  /** Highest fee the illustrative seller accepts (bps). */
  maxFeeBps: number;
};

export type ExampleListing = {
  schedule: Schedule;
  holdsLovelace: bigint;
  priceLovelace: bigint;
  maxFeeBps: number;
  value: ListingValue;
};

export function exampleListing(c: ExampleListingConfig, now: number): ExampleListing {
  const start = now - c.startedAgoMs;
  const end = start + c.durationMs;
  const span = end - start;
  const vested = span <= 0 ? 1 : Math.min(1, Math.max(0, (now - start) / span));
  const discountBps =
    c.holdsLovelace > 0n ? Number(((c.holdsLovelace - c.priceLovelace) * 10_000n) / c.holdsLovelace) : 0;
  return {
    schedule: { start, end, recovery: end + c.recoveryAfterEndMs, vested },
    holdsLovelace: c.holdsLovelace,
    priceLovelace: c.priceLovelace,
    maxFeeBps: c.maxFeeBps,
    value: {
      kind: "ada",
      valueLovelace: c.holdsLovelace,
      priceLovelace: c.priceLovelace,
      discountBps,
      unlockMsLeft: Math.max(0, end - now),
    },
  };
}
