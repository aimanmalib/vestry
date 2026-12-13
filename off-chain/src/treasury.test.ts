import type { UTxO } from "@meshsdk/core";
import type { VestingDatum } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import {
  claimedValue,
  multisigScript,
  subtractAssets,
  type TreasuryRecord,
  treasuryScripts,
} from "./treasury.js";

// Pure tests: no chain.

const K1 = "11".repeat(28);
const K2 = "22".repeat(28);
const K3 = "33".repeat(28);
const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
const ADA = 1_000_000n;

const record = (over: Partial<TreasuryRecord> = {}): TreasuryRecord => ({
  members: [K1, K2, K3],
  threshold: 2,
  configSeed: { txHash: "aa".repeat(32), outputIndex: 0 },
  walletSeed: { txHash: "aa".repeat(32), outputIndex: 1 },
  walletTokenName: "7472656173757279",
  ...over,
});

describe("multisigScript", () => {
  it("is an atLeast-M script over the sorted member keys", () => {
    expect(multisigScript([K3, K1, K2], 2)).toEqual({
      type: "atLeast",
      required: 2,
      scripts: [K1, K2, K3].map((keyHash) => ({ type: "sig", keyHash })),
    });
  });

  it("refuses a threshold outside 1..N, duplicate members and bad hashes", () => {
    expect(() => multisigScript([K1, K2, K3], 0)).toThrow(/Threshold/);
    expect(() => multisigScript([K1, K2, K3], 4)).toThrow(/Threshold/);
    expect(() => multisigScript([K1, K1, K3], 2)).toThrow(/distinct/);
    expect(() => multisigScript([K1, "abc"], 1)).toThrow(/key hash/);
  });
});

describe("treasuryScripts", () => {
  it.skipIf(!hasBundledBlueprint())("is deterministic and binds the wallet to its seed and config", () => {
    const a = treasuryScripts(record(), 0);
    expect(treasuryScripts(record(), 0)).toEqual(a);
    expect(a.walletAddress).toMatch(/^addr_test1w/);
    expect(a.multisigAddress).toMatch(/^addr_test1w/);
    expect(a.multisigRewardAddress).toMatch(/^stake_test1/);
    // Member order in the record does not matter; the set does.
    expect(treasuryScripts(record({ members: [K3, K2, K1] }), 0).multisigHash).toBe(a.multisigHash);
    const other = treasuryScripts(record({ walletSeed: { txHash: "bb".repeat(32), outputIndex: 1 } }), 0);
    expect(other.walletPolicy).not.toBe(a.walletPolicy);
    expect(other.configPolicy).toBe(a.configPolicy);
    const otherConfig = treasuryScripts(record({ configSeed: { txHash: "cc".repeat(32), outputIndex: 0 } }), 0);
    expect(otherConfig.configPolicy).not.toBe(a.configPolicy);
    expect(otherConfig.walletPolicy).not.toBe(a.walletPolicy);
    expect(treasuryScripts(record({ threshold: 3 }), 0).multisigHash).not.toBe(a.multisigHash);
  });
});

describe("subtractAssets", () => {
  it("removes per unit and drops zeroes", () => {
    expect(
      subtractAssets(
        [
          { unit: "lovelace", quantity: "5000000" },
          { unit: "nft", quantity: "1" },
        ],
        [{ unit: "nft", quantity: "1" }],
      ),
    ).toEqual([{ unit: "lovelace", quantity: "5000000" }]);
  });

  it("refuses to go below zero", () => {
    expect(() => subtractAssets([{ unit: "lovelace", quantity: "1" }], [{ unit: "lovelace", quantity: "2" }])).toThrow();
    expect(() => subtractAssets([], [{ unit: "nft", quantity: "1" }])).toThrow();
  });
});

describe("claimedValue", () => {
  const datum = (total: bigint): VestingDatum => ({
    beneficiary: { kind: "script", hash: K1 },
    locker: { kind: "key", hash: K2 },
    vesting: [{ policyId: "", assetName: "", total }],
    startTime: T0,
    endTime: T0 + 10 * DAY,
    recoveryTime: T0 + 40 * DAY,
  });
  const grant = (held: bigint) =>
    ({
      input: { txHash: "00".repeat(32), outputIndex: 0 },
      output: { address: "addr_test", amount: [{ unit: "lovelace", quantity: String(held) }] },
    }) as UTxO;

  it("is the grant minus the remainder the schedule still locks", () => {
    // Halfway through 100 ADA: 50 ADA stays, 50 ADA is released.
    expect(claimedValue(grant(100n * ADA), datum(100n * ADA), T0 + 5 * DAY)).toEqual([
      { unit: "lovelace", quantity: String(50n * ADA) },
    ]);
  });

  it("releases everything once the schedule has ended", () => {
    expect(claimedValue(grant(100n * ADA), datum(100n * ADA), T0 + 11 * DAY)).toEqual([
      { unit: "lovelace", quantity: String(100n * ADA) },
    ]);
  });

  it("is nothing before the start", () => {
    expect(claimedValue(grant(100n * ADA), datum(100n * ADA), T0 - DAY)).toEqual([]);
  });
});
