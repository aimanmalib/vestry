// Every write through the UI, on a devnet, with a test CIP-30 wallet:
// mint the demo token, create a grant, decline once, claim, list, cancel, buy,
// then list the bought position again. A second test claims a finished grant
// in full and closes its position.

import { expect, test } from "@playwright/test";

import { connect, endedGrant, INDEXER_URL, reviewed, signAndLand } from "./helpers";

test.skip(!INDEXER_URL, "needs a running devnet (INDEXER_URL)");

test("flow: mint, create, decline, claim, list, cancel, buy", async ({ page }, info) => {
  const hashes: Record<string, string> = {};
  const wallet = await connect(page, "/#/create");
  const dialog = page.getByRole("dialog");

  // Demo token: the review shows the tokens arriving in this wallet.
  await page.getByRole("button", { name: /^Mint .* tVEST$/ }).click();
  await reviewed(page);
  await expect(dialog.getByText("+1,000,000 tVEST")).toBeVisible();
  hashes.mint = await signAndLand(page);

  // A 50 tADA grant, unlocking from now over 10 minutes.
  await page.getByLabel("Amount").fill("50");
  await expect(page.getByText(/Unlocks evenly from/)).toBeVisible();
  await page.getByRole("button", { name: "Review grant" }).click();
  await expect(dialog.getByText("Vesting grant")).toBeVisible();
  await expect(dialog.getByText("Nothing moves until you sign in your wallet.", { exact: false })).toBeVisible();
  hashes.create = await signAndLand(page);

  // Declining in the wallet sends nothing and says so.
  await page.getByLabel("Amount").fill("5");
  await page.getByRole("button", { name: "Review grant" }).click();
  await expect(dialog.getByRole("button", { name: "Sign in wallet" })).toBeVisible();
  wallet.declineNext();
  await dialog.getByRole("button", { name: "Sign in wallet" }).click();
  await expect(dialog.getByText("You declined in the wallet. Nothing was sent.")).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();

  // My positions: the new position, claim what has unlocked.
  await page.getByRole("link", { name: "Positions", exact: true }).click();
  const row = page.locator(".line").first();
  await expect(row.getByRole("button", { name: "Claim" })).toBeVisible();
  await row.getByRole("button", { name: "Claim" }).click();
  await expect(dialog.getByText(/^\+[\d.,]+ tADA$/)).toBeVisible();
  hashes.claim = await signAndLand(page);

  // List it, see it listed, cancel the listing.
  await row.getByRole("button", { name: "List for sale" }).click();
  await row.getByLabel("Price in tADA").fill("30");
  await row.getByRole("button", { name: "Review listing" }).click();
  await expect(dialog.getByText("Market listing")).toBeVisible();
  hashes.list = await signAndLand(page);
  await expect(row.getByText("Listed for 30 tADA")).toBeVisible();
  await row.getByRole("button", { name: "Cancel listing" }).click();
  hashes.cancel = await signAndLand(page);
  await expect(row.getByRole("button", { name: "List for sale" })).toBeVisible();

  // Market: buy a listed position; the review shows seller and treasury.
  await page.getByRole("link", { name: "Market" }).click();
  const buy = page.locator(".line").getByRole("button", { name: "Buy", exact: true }).and(page.locator(":enabled")).first();
  await buy.click();
  await expect(dialog.getByText("Seller", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Paid to treasury")).toBeVisible();
  await expect(dialog.getByText(/^The market fee is [\d.,]+ tADA \(1%\)\./)).toBeVisible();
  hashes.buy = await signAndLand(page);
  await page.getByRole("link", { name: "Positions", exact: true }).click();
  await expect(page.locator(".line")).toHaveCount(2);

  // List the bought position again, so the market keeps as many listings.
  await page.locator(".line").getByRole("button", { name: "List for sale" }).last().click();
  const relist = page.locator(".line").filter({ has: page.getByLabel("Price in tADA") });
  await relist.getByLabel("Price in tADA").fill("40");
  await relist.getByRole("button", { name: "Review listing" }).click();
  hashes.relist = await signAndLand(page);

  for (const [k, h] of Object.entries(hashes)) expect(h, k).toMatch(/^[0-9a-f]{10}…[0-9a-f]{10}$/);
  await info.attach("tx-hashes", { body: JSON.stringify(hashes), contentType: "application/json" });
  console.log(`${info.project.name} tx: ${JSON.stringify(hashes)}`);
});

test("close: claim a finished grant in full, then close its position", async ({ page }, info) => {
  const hashes: Record<string, string> = {};
  let name = "";
  await connect(page, "/#/positions", async (wallet, address) => {
    name = await endedGrant(wallet, address, 20_000_000n);
  });
  const dialog = page.getByRole("dialog");
  const row = page.locator(".line").first();

  // Everything has unlocked: Claim takes the whole grant, so no Close yet.
  await expect(row.getByRole("button", { name: "Claim" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Close position" })).toHaveCount(0);
  await row.getByRole("button", { name: "Claim" }).click();
  await expect(dialog.getByText(/^\+[\d.,]+ tADA$/)).toBeVisible();
  hashes.claim = await signAndLand(page);

  // The grant is gone: the position offers Close, which burns the NFT.
  await expect(row.getByRole("button", { name: "Close position" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Claim" })).toHaveCount(0);
  await row.getByRole("button", { name: "Close position" }).click();
  await reviewed(page);
  hashes.close = await signAndLand(page);
  await expect(page.locator(".line")).toHaveCount(0);

  for (const [k, h] of Object.entries(hashes)) expect(h, k).toMatch(/^[0-9a-f]{10}…[0-9a-f]{10}$/);
  await info.attach("tx-hashes", { body: JSON.stringify({ name, ...hashes }), contentType: "application/json" });
  console.log(`${info.project.name} close tx: ${JSON.stringify(hashes)}`);
});
