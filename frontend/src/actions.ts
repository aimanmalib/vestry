// Every write the app makes, built by the vestry-off-chain library with the
// connected CIP-30 wallet as payer. Nothing here signs: each action returns a
// Mesh BuiltTx; the transaction dialog previews it, then signs and submits.

import type { BuiltTx, NetworkInput, UTxO } from "@meshsdk/core";
import {
  buildDemoMint,
  devnetNetwork,
  MarketContract,
  PositionContract,
  type GrantTerms,
  type Listing,
} from "vestry-off-chain";

import type { ProtocolAddresses } from "./chain";
import type { AppConfig } from "./config";
import type { MeshProvider } from "./reader";
import type { WalletSession } from "./wallet";

export type Actions = {
  mintDemo(amount: bigint): Promise<BuiltTx>;
  createGrant(terms: GrantTerms): Promise<BuiltTx>;
  claim(name: string): Promise<BuiltTx>;
  list(name: string, priceLovelace: bigint): Promise<BuiltTx>;
  buy(listing: { utxo: UTxO; listing: Listing }): Promise<BuiltTx>;
  cancel(listing: { utxo: UTxO; listing: Listing }): Promise<BuiltTx>;
  close(name: string): Promise<BuiltTx>;
};

/** Thrown when the wallet never reports the position NFT; TxDialog sorts it by this prefix. */
export const WALLET_BEHIND = "WALLET_BEHIND";

/**
 * Wait until `holds()` is true, asking every `stepMs`, for at most `waitMs`.
 * Right after a transaction lands the page already knows the new position,
 * but the wallet may not list the UTxO that holds it yet: a build then leaves
 * the NFT out and the position_holder script refuses the claim.
 */
export async function untilWalletHolds(
  holds: () => Promise<boolean>,
  waitMs: number,
  stepMs = 3_000,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
  for (let waited = 0; ; waited += stepMs) {
    if (await holds()) return;
    if (waited >= waitMs) throw new Error(`${WALLET_BEHIND}: the wallet does not list the position NFT yet`);
    await sleep(stepMs);
  }
}

/** The network Mesh builds for: a public name, or a devnet's own slot clock. */
export async function buildNetwork(config: AppConfig, provider: MeshProvider): Promise<NetworkInput> {
  if (config.network === "devnet") return devnetNetwork(provider as never);
  return config.network;
}

export function createActions(
  config: AppConfig,
  provider: MeshProvider,
  addrs: ProtocolAddresses,
  wallet: WalletSession,
): Actions {
  let contracts: Promise<{ positions: PositionContract; market: MarketContract; network: NetworkInput }> | null = null;
  const ready = () => {
    contracts ??= buildNetwork(config, provider).then((network) => {
      const positions = new PositionContract({ provider, wallet: wallet.api, network, networkId: config.networkId });
      const market = new MarketContract({
        provider,
        wallet: wallet.api,
        network,
        settings: addrs.settings,
        positions,
        recoveryWarningMs: config.recoveryWarningMs,
        buyerWindowMs: addrs.buyerWindowMs,
      });
      return { positions, market, network };
    });
    // A devnet clock read that failed must not stick.
    contracts.catch(() => (contracts = null));
    return contracts;
  };

  return {
    mintDemo: async (amount) => {
      const { network } = await ready();
      return (await buildDemoMint({ provider, network, wallet: wallet.api, amount })).built;
    },
    createGrant: async (terms) => (await (await ready()).positions.createGrant(terms)).built,
    claim: async (name) => {
      const { positions } = await ready();
      await untilWalletHolds(() => positions.holds(name), config.walletSyncWaitMs);
      return positions.claim(name);
    },
    list: async (name, priceLovelace) => {
      const { positions, market } = await ready();
      await untilWalletHolds(() => positions.holds(name), config.walletSyncWaitMs);
      return (await market.list(name, { priceLovelace })).built;
    },
    buy: async (l) => (await ready()).market.buy(l),
    cancel: async (l) => (await ready()).market.cancel(l),
    close: async (name) => {
      const { positions } = await ready();
      await untilWalletHolds(() => positions.holds(name), config.walletSyncWaitMs);
      return positions.close(name);
    },
  };
}
