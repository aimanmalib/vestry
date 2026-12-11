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
    claim: async (name) => (await ready()).positions.claim(name),
    list: async (name, priceLovelace) => (await (await ready()).market.list(name, { priceLovelace })).built,
    buy: async (l) => (await ready()).market.buy(l),
    cancel: async (l) => (await ready()).market.cancel(l),
    close: async (name) => (await ready()).positions.close(name),
  };
}
