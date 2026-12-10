// CIP-30 browser wallets through Mesh's BrowserWallet. Reading only in this
// version: the app asks for the wallet's addresses and asset units.

import { BrowserWallet } from "@meshsdk/core";

export type WalletInfo = { id: string; name: string; icon: string };

export type WalletSession = {
  id: string;
  name: string;
  networkId: number;
  addresses: string[];
  units: string[];
};

export function installedWallets(): WalletInfo[] {
  try {
    return BrowserWallet.getInstalledWallets().map((w) => ({ id: w.id, name: w.name, icon: w.icon }));
  } catch {
    return [];
  }
}

export class WrongNetworkError extends Error {
  constructor(readonly networkId: number) {
    super(`wallet is on network ${networkId}`);
  }
}

/** Enable a wallet and read what the views need. Throws WrongNetworkError off testnet. */
export async function connectWallet(info: WalletInfo, expectedNetworkId: number): Promise<WalletSession> {
  const wallet = await BrowserWallet.enable(info.id);
  const networkId = await wallet.getNetworkId();
  if (networkId !== expectedNetworkId) throw new WrongNetworkError(networkId);
  const [used, unused, change, balance] = await Promise.all([
    wallet.getUsedAddresses().catch(() => [] as string[]),
    wallet.getUnusedAddresses().catch(() => [] as string[]),
    wallet.getChangeAddress(),
    wallet.getBalance(),
  ]);
  return {
    id: info.id,
    name: info.name,
    networkId,
    addresses: [...new Set([change, ...used, ...unused])],
    units: balance.map((a) => a.unit),
  };
}
