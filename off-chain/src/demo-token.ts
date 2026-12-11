import {
  type BuiltTx,
  deserializeAddress,
  mint,
  type NativeScript,
  type NetworkInput,
  resolveNativeScriptHash,
  stringToHex,
  TxBuilder,
  type TxWallet,
} from "@meshsdk/core";

import { walletChangeAddress } from "./address.js";
import type { ContractProvider } from "./contract.js";

// Demo token for trying Vestry on a test network without asking anyone for
// tokens. The policy is a native script that requires one key's signature, so
// every wallet has its own policy: anyone can mint demo tokens for themselves,
// and nobody can mint under someone else's. It has no value; grants can also
// vest plain ADA (policy id "" in a vesting bundle).
//
// No Node-only dependencies: safe to import in a browser frontend.

/** Asset name of the demo token (UTF-8; `demoTokenUnit` hex-encodes it). */
export const DEMO_TOKEN_NAME = "tVEST";

/** The single-signature native script that is the demo policy of `keyHash`. */
export function demoTokenScript(keyHash: string): NativeScript {
  if (!/^[0-9a-f]{56}$/.test(keyHash)) throw new Error("keyHash must be a 28-byte hex key hash");
  return { type: "sig", keyHash };
}

/** Policy id of the demo token minted by `keyHash`. */
export function demoTokenPolicyId(keyHash: string): string {
  return resolveNativeScriptHash(demoTokenScript(keyHash));
}

/** Full unit (policy id + hex asset name) of the demo token minted by `keyHash`. */
export function demoTokenUnit(keyHash: string, tokenName = DEMO_TOKEN_NAME): string {
  return demoTokenPolicyId(keyHash) + stringToHex(tokenName);
}

/** The vesting-bundle entry for `total` demo tokens of `keyHash`. */
export function demoTokenAsset(keyHash: string, total: bigint, tokenName = DEMO_TOKEN_NAME) {
  return { policyId: demoTokenPolicyId(keyHash), assetName: stringToHex(tokenName), total };
}

/** Payment key hash of a wallet's change address: the key its demo policy names. */
export async function walletPaymentKeyHash(wallet: TxWallet): Promise<string> {
  const hash = deserializeAddress(await walletChangeAddress(wallet)).pubKeyHash;
  if (!hash) throw new Error("The wallet's change address has no key payment part");
  return hash;
}

export type DemoMintInput = {
  provider: ContractProvider;
  network: NetworkInput;
  wallet: TxWallet;
  /** Tokens to mint (positive). */
  amount: bigint;
  /** Mint under this key's policy. Default: the wallet's own key. */
  keyHash?: string;
  tokenName?: string;
};

/**
 * Build (unsigned) a transaction minting `amount` demo tokens to the wallet.
 * The wallet signs with its payment key, which is what the policy requires;
 * with another `keyHash` the ledger rejects the transaction for a missing
 * signature.
 */
export async function buildDemoMint(
  input: DemoMintInput,
): Promise<{ built: BuiltTx; unit: string; policyId: string }> {
  if (input.amount <= 0n) throw new Error("amount must be positive");
  const keyHash = input.keyHash ?? (await walletPaymentKeyHash(input.wallet));
  const tokenName = input.tokenName ?? DEMO_TOKEN_NAME;
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const built = await builder.build(
    [
      mint.native({
        script: demoTokenScript(keyHash),
        assets: { [stringToHex(tokenName)]: input.amount },
        label: "demo-token",
      }),
    ],
    { payer: input.wallet },
  );
  return { built, unit: demoTokenUnit(keyHash, tokenName), policyId: demoTokenPolicyId(keyHash) };
}
