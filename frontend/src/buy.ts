// What the Buy button may do for one market row, and how the treasury
// payment of a purchase splits into the market fee and the minimum-ADA
// top-up every output must carry. Pure, so the rules are tested directly.

import { effectiveFeeBps, feeFor } from "vestry-off-chain";

import type { MarketRow, PositionRow } from "./chain";
import type { MessageKey } from "./i18n";

/** Why Buy is blocked for `row`, or null when it may be bought. */
export function buyBlocked(
  row: Pick<MarketRow, "listing" | "health" | "backed">,
  ctx: { walletAddresses: readonly string[] | null; paused: boolean },
): MessageKey | null {
  if (!ctx.walletAddresses) return "buy.needWallet";
  if (ctx.walletAddresses.includes(row.listing.sellerPayout)) return "buy.own";
  if (ctx.paused) return "buy.paused";
  if (row.health.status !== "Healthy" || !row.backed) return "buy.unhealthy";
  return null;
}

/** The market fee on a purchase at the live Settings rate (as on-chain). */
export function buyFee(priceLovelace: bigint, listingMaxBps: number, settingsBps: number): { fee: bigint; rateBps: number } {
  const rateBps = effectiveFeeBps(settingsBps, listingMaxBps);
  return { fee: feeFor(priceLovelace, rateBps), rateBps };
}

/**
 * Which actions a position offers its holder: Claim while something has
 * unlocked, Cancel while listed, Close once the grant is gone (fully claimed)
 * and the position is not listed. List is offered only for a Healthy grant.
 */
export function positionButtons(row: Pick<PositionRow, "health" | "listing" | "listingUtxo">): {
  claimable: boolean;
  listed: boolean;
  empty: boolean;
  listable: boolean;
} {
  const claimable = row.health.best?.claimable.some((c) => c.total > 0n) ?? false;
  const listed = row.listing !== null && row.listingUtxo !== null;
  const empty = row.health.best === null && !listed;
  return { claimable, listed, empty, listable: !listed && !empty && row.health.status === "Healthy" };
}
