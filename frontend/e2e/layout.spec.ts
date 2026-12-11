// layout: every page, light and dark, with a connected wallet: no sideways
// scroll on the page or in the review dialog opened after scrolling.

import { expect, test } from "@playwright/test";

import { connect, INDEXER_URL, noSideScroll } from "./helpers";

test.skip(!INDEXER_URL, "needs a running devnet (INDEXER_URL)");

const SHOTS = process.env.E2E_SHOTS ?? "";

test("layout of every page and the review dialog", async ({ page }, info) => {
  await connect(page, "/#/");
  const shot = async (name: string) => {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-${name}.png`, fullPage: false });
  };
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const route of ["", "positions", "create", "security"]) {
      await page.evaluate((r) => (window.location.hash = `#/${r}`), route);
      await expect(page.locator("main h1, main h2").first()).toBeVisible();
      if (route === "") await expect(page.locator(".line").first()).toBeVisible();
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
  await noSideScroll(page);
  await shot("light-review");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});
