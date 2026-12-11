import { stringToHex } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  DEMO_TOKEN_NAME,
  demoTokenAsset,
  demoTokenPolicyId,
  demoTokenScript,
  demoTokenUnit,
  walletPaymentKeyHash,
} from "./demo-token.js";

const KEY_A = "a".repeat(56);
const KEY_B = "b".repeat(56);

describe("demo token policy", () => {
  it("is a single-signature native script on the given key", () => {
    expect(demoTokenScript(KEY_A)).toEqual({ type: "sig", keyHash: KEY_A });
  });

  it("gives each key its own policy id", () => {
    const a = demoTokenPolicyId(KEY_A);
    expect(a).toMatch(/^[0-9a-f]{56}$/);
    expect(demoTokenPolicyId(KEY_A)).toBe(a);
    expect(demoTokenPolicyId(KEY_B)).not.toBe(a);
  });

  it("builds the unit and the vesting-bundle entry from the policy and name", () => {
    const policy = demoTokenPolicyId(KEY_A);
    expect(demoTokenUnit(KEY_A)).toBe(policy + stringToHex(DEMO_TOKEN_NAME));
    expect(demoTokenAsset(KEY_A, 5n)).toEqual({
      policyId: policy,
      assetName: stringToHex(DEMO_TOKEN_NAME),
      total: 5n,
    });
  });

  it("rejects a malformed key hash", () => {
    expect(() => demoTokenScript("abc")).toThrow(/28-byte/);
  });
});

describe("walletPaymentKeyHash", () => {
  it("reads the key from a CIP-30 wallet, which answers its change address in hex", async () => {
    const { MeshWallet, deserializeAddress } = await import("@meshsdk/core");
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
    await w.init();
    const expected = deserializeAddress(await w.getChangeAddress()).pubKeyHash;
    const hex = await w.getChangeAddressHex();
    expect(await walletPaymentKeyHash({ getChangeAddress: async () => hex } as never)).toBe(expected);
  });
});
