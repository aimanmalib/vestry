import { expect, type Page } from "@playwright/test";
import { type MeshWallet, YaciProvider } from "@meshsdk/core";
import { chainTime, devnetNetwork, PositionContract } from "vestry-off-chain";
import { waitForTx } from "vestry-off-chain/node";

import { fundedWallet, installTestWallet, TEST_WALLET_NAME } from "./testWallet";

export const INDEXER_URL = (process.env.INDEXER_URL ?? "").trim();
export const ADMIN_URL = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();

/**
 * A funded test wallet installed in `page`, connected through the header
 * button. `prepare` runs with the wallet before the page loads.
 */
export async function connect(page: Page, path: string, prepare?: (wallet: MeshWallet, address: string) => Promise<void>) {
  const { wallet, address } = await fundedWallet(INDEXER_URL, ADMIN_URL);
  if (prepare) await prepare(wallet, address);
  const test = await installTestWallet(page, wallet, address);
  await page.goto(path);
  // The Market hero repeats the button; use the one in the header on every page.
  await page.locator(".top-wallet").getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: TEST_WALLET_NAME }).click();
  await expect(page.getByRole("button", { name: "Disconnect" })).toBeVisible();
  return test;
}

/** Wait for the review step; on a build failure, fail with the builder's message. */
export async function reviewed(page: Page) {
  const dialog = page.getByRole("dialog");
  const sign = dialog.getByRole("button", { name: "Sign in wallet" });
  const failed = dialog.locator(".tx-failed");
  await expect(sign.or(failed)).toBeVisible({ timeout: 120_000 });
  if (await failed.isVisible()) {
    const detail = await dialog.locator(".tx-detail p").textContent();
    throw new Error(`build failed: ${detail}`);
  }
}

/** Sign the transaction in the open review dialog and wait until it is in a block. */
export async function signAndLand(page: Page) {
  const dialog = page.getByRole("dialog");
  await reviewed(page);
  await dialog.getByRole("button", { name: "Sign in wallet" }).click();
  const failed = dialog.locator(".tx-failed");
  const unconfirmed = dialog.getByText(/not seen in a block yet/);
  await expect(dialog.getByText("Done. The transaction is in a block.").or(failed).or(unconfirmed)).toBeVisible({ timeout: 240_000 });
  if (await failed.isVisible()) throw new Error(`failed: ${await dialog.locator(".tx-detail p").textContent()}`);
  if (await unconfirmed.isVisible()) {
    const full = await dialog.locator(".tx-hash").getAttribute("data-hash");
    const seen = await fetch(`${INDEXER_URL.replace(/\/$/, "")}/txs/${full}`).then((r) => r.status);
    throw new Error(`tx ${full} not seen in a block (indexer /txs answers ${seen})`);
  }
  await expect(dialog.getByText("Done. The transaction is in a block.")).toBeVisible({ timeout: 180_000 });
  const hash = (await dialog.locator(".tx-hash .mono").textContent()) ?? "";
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(dialog).toBeHidden();
  return hash;
}

/** No horizontal overflow on the page or in an open dialog. */
export async function noSideScroll(page: Page) {
  const over = await page.evaluate(() => {
    const out: string[] = [];
    const de = document.documentElement;
    if (de.scrollWidth > de.clientWidth) out.push(`page ${de.scrollWidth}>${de.clientWidth}`);
    for (const d of document.querySelectorAll("dialog[open]")) {
      if (d.scrollWidth > d.clientWidth) out.push(`dialog ${d.scrollWidth}>${d.clientWidth}`);
    }
    return out;
  });
  expect(over).toEqual([]);
}

/**
 * Lock `lovelace` in a grant that has already fully vested, its position NFT
 * held by `wallet`: one Claim takes everything, after which the position can
 * be closed. Built and signed in the test process, not through the app.
 */
export async function endedGrant(wallet: MeshWallet, address: string, lovelace: bigint): Promise<string> {
  const provider = new YaciProvider(INDEXER_URL, ADMIN_URL);
  const positions = new PositionContract({ provider, wallet, network: await devnetNetwork(provider) });
  const now = await chainTime(provider);
  const grant = await positions.createGrant({
    vesting: [{ policyId: "", assetName: "", total: lovelace }],
    startTime: now - 3 * 60_000,
    endTime: now - 60_000,
    recoveryTime: now + 30 * 86_400_000,
  });
  await grant.built.sign();
  await grant.built.submit();
  await waitForTx(provider, grant.built.txHash, address);
  // The wallet answers from its own view of the chain, which can lag the
  // indexer: wait until it reports the NFT before the page asks for it.
  for (let i = 0; !(await wallet.getBalance()).some((a) => a.unit === grant.unit); i++) {
    if (i >= 90) throw new Error(`the wallet does not report position ${grant.name}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  return grant.name;
}
