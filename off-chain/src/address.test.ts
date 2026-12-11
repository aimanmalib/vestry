import { MeshWallet } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { addressBech32, walletChangeAddress } from "./address.js";

async function wallet(networkId: 0 | 1) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const w = new MeshWallet({ networkId, key: { type: "mnemonic", words } });
  await w.init();
  return w;
}

describe("addressBech32", () => {
  it("turns the hex a CIP-30 wallet answers into the wallet's bech32 address", async () => {
    for (const id of [0, 1] as const) {
      const w = await wallet(id);
      expect(addressBech32(await w.getChangeAddressHex())).toBe(await w.getChangeAddress());
      const reward = (await w.getRewardAddressesHex())[0];
      if (reward) expect(addressBech32(reward)).toBe((await w.getRewardAddresses())[0]);
    }
  });

  it("returns bech32 as given and refuses Byron bytes", async () => {
    const bech = await (await wallet(0)).getChangeAddress();
    expect(addressBech32(bech)).toBe(bech);
    expect(() => addressBech32("82d818584283581c")).toThrow(/Shelley/);
  });

  it("reads a wallet's change address in either form", async () => {
    const w = await wallet(0);
    const bech = await w.getChangeAddress();
    const hex = await w.getChangeAddressHex();
    expect(await walletChangeAddress({ getChangeAddress: async () => hex } as never)).toBe(bech);
    expect(await walletChangeAddress(w as never)).toBe(bech);
  });
});
