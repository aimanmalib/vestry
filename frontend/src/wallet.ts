// CIP-30 browser wallets through Mesh's BrowserWallet. The session keeps the
// wallet's raw CIP-30 api: the off-chain library builds with it as the payer,
// and Mesh asks it to sign with `signTx(tx, true)` (partial: script
// transactions carry other witnesses too).

import { BrowserWallet, type TxWallet } from "@meshsdk/core";

export type WalletInfo = { id: string; name: string; icon: string };

export type WalletSession = {
  id: string;
  name: string;
  networkId: number;
  addresses: string[];
  units: string[];
  /** The CIP-30 api: payer and signer of every transaction the app builds. */
  api: TxWallet;
  /** Re-read addresses and balance (after a transaction lands). */
  refresh(): Promise<WalletSession>;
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

async function readSession(info: WalletInfo, wallet: BrowserWallet, networkId: number): Promise<WalletSession> {
  const [used, unused, change, balance] = await Promise.all([
    wallet.getUsedAddresses().catch(() => [] as string[]),
    wallet.getUnusedAddresses().catch(() => [] as string[]),
    wallet.getChangeAddress(),
    wallet.getBalance(),
  ]);
  const session: WalletSession = {
    id: info.id,
    name: info.name,
    networkId,
    addresses: [...new Set([change, ...used, ...unused])],
    units: balance.map((a) => a.unit),
    api: wallet.walletInstance as unknown as TxWallet,
    refresh: () => readSession(info, wallet, networkId),
  };
  return session;
}

/** Enable a wallet and read what the views need. Throws WrongNetworkError off testnet. */
export async function connectWallet(info: WalletInfo, expectedNetworkId: number): Promise<WalletSession> {
  const wallet = await BrowserWallet.enable(info.id);
  const networkId = await wallet.getNetworkId();
  if (networkId !== expectedNetworkId) throw new WrongNetworkError(networkId);
  return readSession(info, wallet, networkId);
}

export type CollateralCheck = { state: "set"; count: number } | { state: "none" } | { state: "unknown"; message: string };

type CollateralApi = {
  getCollateral?: (params?: { amount: string }) => Promise<string[] | null | undefined>;
  experimental?: { getCollateral?: (params?: { amount: string }) => Promise<string[] | null | undefined> };
};

/** CBOR of an unsigned integer, as CIP-30 passes a Coin. */
export function cborUint(n: bigint): string {
  const hex = (v: bigint, bytes: number) => v.toString(16).padStart(bytes * 2, "0");
  if (n < 24n) return hex(n, 1);
  if (n < 0x100n) return "18" + hex(n, 1);
  if (n < 0x10000n) return "19" + hex(n, 2);
  if (n < 0x100000000n) return "1a" + hex(n, 4);
  return "1b" + hex(n, 8);
}

/**
 * Does the wallet offer collateral for script transactions? CIP-30 names
 * `getCollateral` (some wallets still keep it under `experimental`).
 */
export async function checkCollateral(api: unknown, amountLovelace = 5_000_000n): Promise<CollateralCheck> {
  const a = api as CollateralApi;
  const get = a.getCollateral ?? a.experimental?.getCollateral;
  if (typeof get !== "function") return { state: "unknown", message: "getCollateral" };
  try {
    const found = await get.call(a.getCollateral ? a : a.experimental, { amount: cborUint(amountLovelace) });
    return found && found.length > 0 ? { state: "set", count: found.length } : { state: "none" };
  } catch (e) {
    return { state: "unknown", message: e instanceof Error ? e.message : String(e) };
  }
}

export type ConnectFailure = { kind: "refused" | "notReady" | "accountChanged" | "other"; message: string };

/**
 * Why `enable` failed. Mesh wraps the wallet's CIP-30 APIError
 * (`{code, info}`) in a sentence with the JSON inside; read the code back out.
 * Lace answers -2 (InternalError) while its dApp connector is still starting.
 */
export function connectFailure(e: unknown): ConnectFailure {
  let code: number | undefined;
  let info: string | undefined;
  if (typeof e === "object" && e !== null && "code" in e) {
    code = Number((e as { code: unknown }).code);
    if ("info" in e) info = String((e as { info: unknown }).info);
  }
  const text = e instanceof Error ? e.message : typeof e === "string" ? e : (info ?? String(e));
  const json = text.match(/\{[^{}]*"code"\s*:\s*-?\d+[^{}]*\}/);
  if (code === undefined && json) {
    try {
      const parsed = JSON.parse(json[0]) as { code?: unknown; info?: unknown };
      code = Number(parsed.code);
      if (typeof parsed.info === "string") info = parsed.info;
    } catch {
      // not JSON after all: keep the text as it is
    }
  }
  const message = info ?? text;
  if (code === -3) return { kind: "refused", message };
  if (code === -2) return { kind: "notReady", message };
  if (code === -4) return { kind: "accountChanged", message };
  return { kind: "other", message };
}
