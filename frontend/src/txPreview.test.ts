import { describe, expect, it } from "vitest";

import { txPreview, type BuiltLike } from "./txPreview";

const ME = "addr_test1me";
const ME2 = "addr_test1me2";
const SELLER = "addr_test1seller";
const TREASURY = "addr_test1treasury";
const NFT = "ab".repeat(28) + "cd".repeat(28);

const buy: BuiltLike = {
  txHash: "f".repeat(64),
  fee: 400_000n,
  inputs: [
    { address: ME, value: { lovelace: 1_000_000_000n } },
    { address: "addr_test1market", value: { lovelace: 2_000_000n, [NFT]: 1n } },
  ],
  outputs: [
    { address: SELLER, value: { lovelace: 940_500_000n }, label: "seller" },
    { address: TREASURY, value: { lovelace: 9_500_000n }, label: "treasury" },
    { address: ME2, value: { lovelace: 2_000_000n, [NFT]: 1n } },
    { address: ME, value: { lovelace: 49_600_000n }, change: true },
  ],
  referenceInputs: [{}, {}],
  redeemers: [{ label: "listing" }],
};

describe("txPreview", () => {
  it("nets every wallet address: what a buy costs and what it brings", () => {
    const p = txPreview(buy, [ME, ME2]);
    // 1000 ADA in; 2 + 49.6 ADA back; the NFT arrives.
    expect(p.net).toEqual([
      { unit: "lovelace", quantity: -948_400_000n },
      { unit: NFT, quantity: 1n },
    ]);
    expect(p.fee).toBe(400_000n);
    expect(p.scriptRuns).toBe(1);
    expect(p.references).toBe(2);
  });

  it("lists who else is paid, with the builder's labels", () => {
    const p = txPreview(buy, [ME, ME2]);
    expect(p.payees.map((x) => [x.address, x.label, x.amounts[0].quantity])).toEqual([
      [SELLER, "seller", 940_500_000n],
      [TREASURY, "treasury", 9_500_000n],
    ]);
  });

  it("treats an address the wallet does not report as someone else's", () => {
    const p = txPreview(buy, [ME]);
    expect(p.payees.map((x) => x.address)).toContain(ME2);
    expect(p.net).toEqual([{ unit: "lovelace", quantity: -950_400_000n }]);
  });

  it("drops assets whose net change is zero", () => {
    const p = txPreview(
      {
        ...buy,
        inputs: [{ address: ME, value: { lovelace: 5_000_000n, [NFT]: 1n } }],
        outputs: [{ address: ME, value: { lovelace: 4_800_000n, [NFT]: 1n } }],
        referenceInputs: [],
        redeemers: [],
      },
      [ME],
    );
    expect(p.net).toEqual([{ unit: "lovelace", quantity: -200_000n }]);
    expect(p.payees).toEqual([]);
  });
});
