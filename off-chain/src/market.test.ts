import { pubKeyAddress, scriptAddress, serializeAddressObj, serializeData, type UTxO } from "@meshsdk/core";
import { vestingDatumToData, type VestingDatum } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import {
  backingAt,
  buyAmounts,
  BUY_TTL_MS,
  buyTtlFor,
  CUSTOM_NETWORK_BUY_TTL_MS,
  coversBacking,
  decodeListing,
  effectiveFeeBps,
  FEE_CAP_BPS,
  feeFor,
  type Listing,
  listingData,
  marketScripts,
} from "./market.js";
import { DEFAULT_BUYER_WINDOW_MS, grantHealth } from "./position-health.js";
import { positionScripts, tagAddress } from "./position.js";

// Pure tests: no wallet, no network. The devnet end-to-end tests are in
// market.integration.test.ts.

const H = (byte: string) => byte.repeat(28);
const NAME = H("ee");
const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
const keyAddr = (pay: string, stake?: string) => serializeAddressObj(pubKeyAddress(pay, stake), 0);

const listing = (over: Partial<Listing> = {}): Listing => ({
  sellerPayout: keyAddr(H("01"), H("02")),
  sellerAuth: { kind: "key", hash: H("01") },
  policyId: H("55"),
  positionName: NAME,
  priceLovelace: 250_000_000n,
  maxFeeBps: 100,
  minBacking: [{ policyId: "", assetName: "", quantity: 60_000_000n }],
  ...over,
});

const roundTrip = (l: Listing) => decodeListing(serializeData(listingData(l), "Mesh"), 0);

describe("listing datum", () => {
  it("round-trips through Plutus data", () => {
    const l = listing();
    expect(roundTrip(l)).toEqual(l);
  });

  it("keeps payout addresses of every shape", () => {
    for (const sellerPayout of [
      keyAddr(H("01")),
      keyAddr(H("01"), H("02")),
      serializeAddressObj(pubKeyAddress(H("01"), H("03"), true), 0),
      serializeAddressObj(scriptAddress(H("04"), H("05"), true), 0),
      serializeAddressObj(scriptAddress(H("04")), 0),
    ]) {
      expect(roundTrip(listing({ sellerPayout })).sellerPayout).toBe(sellerPayout);
    }
  });

  it("keeps script seller credentials and token backing", () => {
    const l = listing({
      sellerAuth: { kind: "script", hash: H("09") },
      minBacking: [
        { policyId: "", assetName: "", quantity: 2_000_000n },
        { policyId: H("77"), assetName: "74564553", quantity: 1_000n },
      ],
    });
    expect(roundTrip(l)).toEqual(l);
  });

  it("rejects data of another shape", () => {
    expect(() => decodeListing(serializeData(vestingDatumToData(vestingDatum()), "Mesh"), 0)).toThrow();
  });
});

describe("fees", () => {
  it("charges the smallest of settings, listing and the cap", () => {
    expect(effectiveFeeBps(100, 300)).toBe(100);
    expect(effectiveFeeBps(300, 100)).toBe(100);
    expect(effectiveFeeBps(900, 900)).toBe(FEE_CAP_BPS);
    expect(effectiveFeeBps(-5, 100)).toBe(0);
  });

  it("rounds the fee down, as on-chain", () => {
    expect(feeFor(250_000_000n, 100)).toBe(2_500_000n);
    expect(feeFor(999n, 100)).toBe(9n);
    expect(feeFor(99n, 100)).toBe(0n);
  });

  it("i6: a fee raise after listing does not pass the listing's cap", () => {
    const l = listing({ maxFeeBps: 100 });
    const treasury = keyAddr(H("0a"));
    expect(buyAmounts(l, { marketFeeBps: 300, treasury })).toEqual({
      fee: 2_500_000n,
      sellerDue: 247_500_000n,
      rateBps: 100,
    });
  });

  it("pays the whole price to a seller who is the treasury", () => {
    const l = listing();
    expect(buyAmounts(l, { marketFeeBps: 100, treasury: l.sellerPayout }).sellerDue).toBe(l.priceLovelace);
  });
});

function vestingDatum(over: Partial<VestingDatum> = {}): VestingDatum {
  return {
    beneficiary: { kind: "script", hash: H("1a") },
    locker: { kind: "key", hash: H("0c") },
    vesting: [{ policyId: "", assetName: "", total: 100_000_000n }],
    startTime: T0,
    endTime: T0 + 10 * DAY,
    recoveryTime: T0 + 40 * DAY,
    ...over,
  };
}

const grantUtxo = (lovelace: bigint): UTxO => ({
  input: { txHash: "cd".repeat(32), outputIndex: 0 },
  output: {
    address: tagAddress(H("22"), NAME, 0),
    amount: [{ unit: "lovelace", quantity: lovelace.toString() }],
    plutusData: serializeData(vestingDatumToData(vestingDatum()), "Mesh"),
  },
});

describe("backing", () => {
  const ctx = (now: number) => ({ positionName: NAME, holderHash: H("1a"), vestingHash: H("22"), now });

  it("asks for what the schedule still holds", () => {
    const at = T0 + 4 * DAY;
    const report = grantHealth(grantUtxo(100_000_000n), ctx(at));
    expect(backingAt(report, at)).toEqual([{ policyId: "", assetName: "", quantity: 60_000_000n }]);
    expect(backingAt(report, T0 + 10 * DAY)).toEqual([]);
  });

  it("checks every minimum against the grant UTxO", () => {
    const min = [{ policyId: "", assetName: "", quantity: 60_000_000n }];
    expect(coversBacking(grantUtxo(60_000_000n), min)).toBe(true);
    expect(coversBacking(grantUtxo(59_999_999n), min)).toBe(false);
    expect(coversBacking(grantUtxo(1n), [])).toBe(true);
  });
});

describe("buy validity", () => {
  it("is 10 minutes on a public network and 2 on a custom one", () => {
    expect(buyTtlFor("preprod")).toBe(BUY_TTL_MS);
    expect(BUY_TTL_MS).toBe(10 * 60_000);
    const devnet = { systemStart: T0, slotLengthMs: 1000, epochLength: 600 } as never;
    expect(buyTtlFor(devnet)).toBe(CUSTOM_NETWORK_BUY_TTL_MS);
    // Inside a Yaci devnet's 300 s stability window.
    expect(CUSTOM_NETWORK_BUY_TTL_MS).toBeLessThan(300_000);
  });
});

describe.skipIf(!hasBundledBlueprint())("market script", () => {
  it("is bound to the Settings instance and the position deployment", () => {
    const positions = positionScripts();
    const settings = { policyId: H("11"), tokenName: "", address: "" };
    const a = marketScripts(settings, positions, 0);
    const b = marketScripts({ ...settings, policyId: H("12") }, positions, 0);
    expect(a.hash).toMatch(/^[0-9a-f]{56}$/);
    expect(a.hash).not.toBe(b.hash);
    expect(a.address.startsWith("addr_test1w")).toBe(true);
  });

  it("is bound to the buyer window; the default is 7 days", () => {
    const positions = positionScripts();
    const settings = { policyId: H("11"), tokenName: "", address: "" };
    const byDefault = marketScripts(settings, positions, 0);
    expect(marketScripts(settings, positions, 0, DEFAULT_BUYER_WINDOW_MS).hash).toBe(byDefault.hash);
    expect(DEFAULT_BUYER_WINDOW_MS).toBe(7 * DAY);
    expect(marketScripts(settings, positions, 0, DAY).hash).not.toBe(byDefault.hash);
    expect(() => marketScripts(settings, positions, 0, -1)).toThrow(/Buyer window/);
  });
});
