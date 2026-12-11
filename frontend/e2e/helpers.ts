import { expect, type Page } from "@playwright/test";

import { fundedWallet, installTestWallet, TEST_WALLET_NAME } from "./testWallet";

export const INDEXER_URL = (process.env.INDEXER_URL ?? "").trim();
export const ADMIN_URL = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();

/** A funded test wallet installed in `page`, connected through the header button. */
export async function connect(page: Page, path: string) {
  const { wallet, address } = await fundedWallet(INDEXER_URL, ADMIN_URL);
  const test = await installTestWallet(page, wallet, address);
  await page.goto(path);
  await page.getByRole("button", { name: "Connect wallet" }).click();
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
