import { describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let held: boolean[] = [];

vi.mock("vestry-off-chain", () => ({
  devnetNetwork: async () => "devnet",
  buildDemoMint: async () => ({ built: {} }),
  PositionContract: class {
    holds = async () => {
      calls.push("holds");
      return held.shift() ?? true;
    };
    claim = async (name: string) => {
      calls.push(`claim ${name}`);
      return { name };
    };
    close = async (name: string) => {
      calls.push(`close ${name}`);
      return { name };
    };
  },
  MarketContract: class {
    list = async (name: string) => {
      calls.push(`list ${name}`);
      return { built: { name } };
    };
  },
}));

import { createActions, untilWalletHolds, WALLET_BEHIND } from "./actions";
import { failKind } from "./components/TxDialog";
import { resolveConfig } from "./config";

const config = { ...resolveConfig({}), walletSyncWaitMs: 0 };
const wallet = { api: {} } as never;
const addrs = { settings: {}, buyerWindowMs: 0 } as never;

describe("waiting for the wallet to list the position NFT", () => {
  it("asks until the wallet holds it, then returns", async () => {
    const answers = [false, false, true];
    const sleep = vi.fn(async () => {});
    await untilWalletHolds(async () => answers.shift()!, 10_000, 1_000, sleep);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("gives up after the wait with an error the dialog explains", async () => {
    const sleep = vi.fn(async () => {});
    const err = await untilWalletHolds(async () => false, 3_000, 1_000, sleep).catch((e: Error) => e);
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(String(err)).toContain(WALLET_BEHIND);
    expect(failKind(String(err))).toBe("behind");
  });

  it("claim, list and close build only once the wallet holds the NFT", async () => {
    const actions = createActions({ ...config, walletSyncWaitMs: 60_000 }, {} as never, addrs, wallet);
    vi.useFakeTimers();
    try {
      for (const run of [() => actions.claim("p1"), () => actions.list("p1", 5n), () => actions.close("p1")]) {
        calls.length = 0;
        held = [false, true];
        const done = run();
        await vi.runAllTimersAsync();
        await done;
        expect(calls[0]).toBe("holds");
        expect(calls[1]).toBe("holds");
        expect(calls).toHaveLength(3);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses to build when the wallet never shows the NFT", async () => {
    calls.length = 0;
    held = [false, false, false];
    const actions = createActions(config, {} as never, addrs, wallet);
    await expect(actions.claim("p1")).rejects.toThrow(WALLET_BEHIND);
    expect(calls).not.toContain("claim p1");
  });
});
