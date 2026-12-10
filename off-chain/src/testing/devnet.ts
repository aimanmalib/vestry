import { type BuiltTx, MeshWallet, type YaciProvider } from "@meshsdk/core";

import type { PositionContract } from "../position.js";

// Helpers shared by the devnet integration tests (*.integration.test.ts).
// Not part of the library build (tsconfig excludes src/testing).

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sign a built transaction with its payer and submit it. Returns the tx hash. */
export async function signAndSubmit(built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

/**
 * Top up `address` from the devnet faucet (`ada` in ADA). A young devnet's
 * faucet sometimes answers "Topup failed" while its previous top-up is still
 * settling, so retry a few times.
 */
export async function topup(provider: YaciProvider, address: string, ada: string): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await provider.addressTopup(address, ada);
      return;
    } catch (err) {
      lastErr = err;
      await wait(3000);
    }
  }
  throw lastErr;
}

/** A fresh throwaway wallet. With `ada`, funded: a 10 ADA collateral UTxO plus `ada`. */
export async function newWallet(
  provider: YaciProvider,
  ada?: string,
): Promise<{ wallet: MeshWallet; address: string }> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  if (ada === undefined) return { wallet, address };
  await topup(provider, address, "10"); // collateral
  await topup(provider, address, ada);
  for (let i = 0; (await provider.fetchAddressUTxOs(address)).length < 2; i++) {
    if (i >= 120) throw new Error(`faucet funds for ${address} did not arrive`);
    await wait(1000);
  }
  return { wallet, address };
}

/**
 * Register the global position holder unless another test file on the same
 * devnet already has. The holder is one per deployment and the test files run
 * in parallel, so the second registration is refused by the ledger (the
 * credential is already registered). The error text differs between nodes, so
 * any refusal counts as "already": a holder that is truly unregistered makes
 * every later claim fail, which the tests catch.
 */
export async function ensureHolderRegistered(
  positions: PositionContract,
  submit: (built: BuiltTx) => Promise<unknown>,
): Promise<"registered" | "already"> {
  try {
    await submit(await positions.registerHolder());
    return "registered";
  } catch (err) {
    console.log(`holder registration refused (${err instanceof Error ? err.message.slice(0, 160) : err})`);
    return "already";
  }
}
