// layout: every page (the campaign report with a sample campaign file), light and dark, with a connected wallet: no sideways
// scroll on the page or in the review dialog opened after scrolling.

import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { connect, INDEXER_URL, noSideScroll } from "./helpers";

test.skip(!INDEXER_URL, "needs a running devnet (INDEXER_URL)");

const SHOTS = process.env.E2E_SHOTS ?? "";

test("layout of every page and the review dialog", async ({ page }, info) => {
  await connect(page, "/#/campaign");
  // Open the sample campaign file once; the page keeps it for later visits.
  await page.locator('input[type="file"]').setInputFiles(fileURLToPath(new URL("./fixtures/sample.campaign.json", import.meta.url)));
  await expect(page.getByRole("heading", { name: "Contributor rewards (sample)" })).toBeVisible();
  await expect(page.getByText("1 of 2", { exact: true })).toBeVisible();
  const shot = async (name: string) => {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-${name}.png`, fullPage: false });
  };
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const route of ["", "positions", "create", "campaign", "security"]) {
      await page.evaluate((r) => (window.location.hash = `#/${r}`), route);
      await expect(page.locator("main h1, main h2").first()).toBeVisible();
      if (route === "") {
        await expect(page.locator(".line").first()).toBeVisible();
        // Each backed listing states its price against the grant and the time left to unlock.
        await expect(page.locator(".price-worth").first()).toHaveText(/(below|above|at) the .+ in the grant|per /);
      }
      if (route === "campaign") await expect(page.locator(".campaign-row").first()).toBeVisible();
      if (route === "security") await expect(page.getByText("Pending change")).toBeVisible();
      await noSideScroll(page);
      await shot(`${scheme}-${route || "market"}`);
    }
  }
  // The review dialog, opened after scrolling down the market.
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate(() => (window.location.hash = "#/"));
  const buy = page.locator(".line").getByRole("button", { name: "Buy", exact: true }).and(page.locator(":enabled")).first();
  await buy.scrollIntoViewIfNeeded();
  await buy.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Sign in wallet" })).toBeVisible();
  await expect(dialog.locator(".tx-lead")).toHaveText(/in the grant|per /);
  await noSideScroll(page);
  await shot("light-review");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});
