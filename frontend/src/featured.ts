// Which real listing the hero shows first: a backed, healthy listing, the one
// furthest below the value its grant holds. Pure; null when no row qualifies.

import type { MarketRow } from "./chain";

type Candidate = Pick<MarketRow, "backed" | "health" | "value">;

/** Discount in basis points, or null for token grants and unread values. */
function discountOf(row: Candidate): number | null {
  return row.value?.kind === "ada" ? row.value.discountBps : null;
}

export function featuredListing<R extends Candidate>(rows: readonly R[]): R | null {
  let best: R | null = null;
  for (const row of rows) {
    if (!row.backed || row.health.status !== "Healthy") continue;
    if (best === null) {
      best = row;
      continue;
    }
    const a = discountOf(row);
    const b = discountOf(best);
    if (a !== null && (b === null || a > b)) best = row;
  }
  return best;
}

/** DOM id of a market row, so the hero card can link to it. */
export function listingAnchor(ref: { txHash: string; outputIndex: number }): string {
  return `listing-${ref.txHash.slice(0, 16)}-${ref.outputIndex}`;
}
