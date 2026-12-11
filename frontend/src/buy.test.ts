import { describe, expect, it } from "vitest";

import { buyBlocked, buyFee, positionButtons } from "./buy";
import type { MarketRow, PositionRow } from "./chain";
import { t } from "./i18n";

const SELLER = "addr_test1seller";
const BUYER = "addr_test1buyer";

type Row = Pick<MarketRow, "listing" | "health" | "backed">;
const row = (status: string, backed = true): Row =>
  ({ listing: { sellerPayout: SELLER, priceLovelace: 40_000_000n, maxFeeBps: 100 }, health: { status }, backed }) as unknown as Row;
const open = { walletAddresses: [BUYER], paused: false };

describe("buyBlocked", () => {
  it("lets a connected buyer buy a Healthy, backed listing", () => {
    expect(buyBlocked(row("Healthy"), open)).toBeNull();
  });

  it.each(["RecoverySoon", "Underfunded", "Unbacked"])("blocks a %s grant with the unhealthy note", (status) => {
    expect(buyBlocked(row(status), open)).toBe("buy.unhealthy");
    expect(t("buy.unhealthy")).toMatch(/blocked/i);
  });

  it("blocks a Healthy grant that no longer holds the listing's minimum backing", () => {
    expect(buyBlocked(row("Healthy", false), open)).toBe("buy.unhealthy");
  });

  it("asks for a wallet first, then refuses own listings, then a pause", () => {
    expect(buyBlocked(row("Unbacked"), { walletAddresses: null, paused: false })).toBe("buy.needWallet");
    expect(buyBlocked(row("Healthy"), { walletAddresses: [SELLER], paused: false })).toBe("buy.own");
    expect(buyBlocked(row("Unbacked"), { walletAddresses: [BUYER], paused: true })).toBe("buy.paused");
  });
});

describe("buyFee", () => {
  it("charges the lowest of Settings, the listing's cap and 5%, rounded down", () => {
    expect(buyFee(40_000_000n, 100, 100)).toEqual({ fee: 400_000n, rateBps: 100 });
    expect(buyFee(40_000_000n, 50, 100)).toEqual({ fee: 200_000n, rateBps: 50 });
    expect(buyFee(40_000_000n, 10_000, 9_000)).toEqual({ fee: 2_000_000n, rateBps: 500 });
    expect(buyFee(99n, 100, 100)).toEqual({ fee: 0n, rateBps: 100 });
  });
});

describe("positionButtons", () => {
  type P = Pick<PositionRow, "health" | "listing" | "listingUtxo">;
  const best = (total: bigint) => ({ claimable: [{ unit: "lovelace", total }] });
  const pos = (status: string, b: unknown, listed = false): P =>
    ({ health: { status, best: b }, listing: listed ? {} : null, listingUtxo: listed ? {} : null }) as unknown as P;

  it("offers Close only for an unlisted position whose grant is gone", () => {
    expect(positionButtons(pos("Unbacked", null))).toEqual({ claimable: false, listed: false, empty: true, listable: false });
    expect(positionButtons(pos("Healthy", best(0n))).empty).toBe(false);
  });

  it("offers Claim when something unlocked, List only when Healthy, Cancel when listed", () => {
    expect(positionButtons(pos("Healthy", best(5n)))).toEqual({ claimable: true, listed: false, empty: false, listable: true });
    expect(positionButtons(pos("Underfunded", best(5n))).listable).toBe(false);
    expect(positionButtons(pos("Healthy", best(0n), true))).toEqual({ claimable: false, listed: true, empty: false, listable: false });
  });
});
