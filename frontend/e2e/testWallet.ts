// A CIP-30 wallet for the browser tests, and nothing else. A throwaway
// MeshWallet funded from the devnet faucet holds the keys in the Node test
// process; the page gets a `window.cardano.vestrytest` whose every call is
// forwarded to it through Playwright's exposeFunction. It is injected at test
// time only: no build of the app contains it.

import type { Page } from "@playwright/test";
import { MeshWallet, YaciProvider } from "@meshsdk/core";
import { deserializeTx, deserializeTxUnspentOutput, toValue } from "@meshsdk/core-cst";

export const TEST_WALLET_NAME = "Vestry test wallet";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type TestWallet = {
  address: string;
  /** Make the next signTx refuse, as a wallet does when its user declines. */
  declineNext(): void;
};

async function topup(provider: YaciProvider, address: string, ada: string) {
  let last: unknown;
  for (let i = 0; i < 5; i++) {
    try {
      await provider.addressTopup(address, ada);
      return;
    } catch (e) {
      last = e;
      await wait(3000);
    }
  }
  throw last;
}

export async function fundedWallet(indexerUrl: string, adminUrl: string, ada = "3000"): Promise<{ wallet: MeshWallet; address: string }> {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  await topup(provider, address, "10"); // collateral
  await topup(provider, address, ada);
  for (let i = 0; (await provider.fetchAddressUTxOs(address)).length < 2; i++) {
    if (i >= 120) throw new Error(`faucet funds for ${address} did not arrive`);
    await wait(1000);
  }
  return { wallet, address };
}

/** Expose `wallet` to `page` as a CIP-30 wallet named TEST_WALLET_NAME. */
export async function installTestWallet(page: Page, wallet: MeshWallet, address: string): Promise<TestWallet> {
  let decline = false;
  // Like a real wallet, hide UTxOs spent by a transaction it submitted until
  // the indexer stops reporting them, so the next build never reuses them.
  const pending = new Set<string>();
  const ref = (txId: string, index: bigint | number) => `${txId}#${Number(index)}`;
  const visible = async () => {
    const all = await wallet.getUtxosHex();
    const keep = all.filter((u) => {
      const input = deserializeTxUnspentOutput(u).input();
      return !pending.has(ref(input.transactionId(), input.index()));
    });
    if (keep.length === all.length) pending.clear();
    return keep;
  };
  const methods: Record<string, (...a: never[]) => Promise<unknown>> = {
    getNetworkId: async () => 0,
    getUtxos: visible,
    getBalance: async () => toValue(await wallet.getBalance()).toCbor(),
    getUsedAddresses: () => wallet.getUsedAddressesHex(),
    getUnusedAddresses: async () => [],
    getChangeAddress: () => wallet.getChangeAddressHex(),
    getRewardAddresses: () => wallet.getRewardAddressesHex(),
    getCollateral: () => wallet.getCollateralHex(),
    getExtensions: async () => [],
    signTx: async (tx: string, partial: boolean) => {
      if (decline) {
        decline = false;
        throw new Error('{"code":2,"info":"user declined sign tx"}');
      }
      return wallet.signTx(tx, partial, false);
    },
    submitTx: async (tx: string) => {
      const hash = await wallet.submitTx(tx);
      for (const i of deserializeTx(tx).body().inputs().values()) pending.add(ref(i.transactionId(), i.index()));
      return hash;
    },
  };
  await page.exposeFunction("__vestryTestWallet", (method: string, args: unknown[]) => {
    const fn = methods[method];
    if (!fn) throw new Error(`test wallet: no ${method}`);
    return fn(...(args as never[]));
  });
  await page.addInitScript(
    ({ name, names }) => {
      const w = window as unknown as Record<string, any>;
      const call = (m: string) => (...a: unknown[]) => w.__vestryTestWallet(m, a);
      const api: Record<string, unknown> = Object.fromEntries(names.map((m: string) => [m, call(m)]));
      api.experimental = {};
      w.cardano = w.cardano ?? {};
      w.cardano.vestrytest = {
        name,
        apiVersion: "1.0.0",
        icon: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 28 28'><rect width='28' height='28' rx='6' fill='%23181818'/></svg>",
        enable: async () => api,
        isEnabled: async () => true,
      };
    },
    { name: TEST_WALLET_NAME, names: Object.keys(methods) },
  );
  return { address, declineNext: () => (decline = true) };
}
