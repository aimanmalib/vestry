// The web app driven through Lace, a real CIP-30 wallet extension, on preprod.
//
// Loads Lace (unpacked, from LACE_EXT_DIR or downloaded from the Chrome Web
// Store) into Playwright's Chromium with a persistent profile, restores a test
// wallet from LACE_MNEMONIC, switches Lace to Preprod, then runs the app's
// writes against the site at VESTRY_URL: mint the demo token, create a grant,
// decline once in Lace, claim, list, cancel, buy a listing and list it again.
// Every signature is approved in Lace's own popup. Real transactions: the
// wallet needs tADA (about 50 for the grant plus the price of the listing it buys).
//
// Extensions need a headed browser: run it under a display, e.g.
//   xvfb-run -a node e2e/lace/lace-preprod.mjs
//
//   LACE_MNEMONIC   the test wallet's recovery phrase (required; never commit it)
//   LACE_EXT_DIR    an unpacked Lace extension (default: download the current one)
//   LACE_PROFILE    Chromium profile folder, kept between runs (default: a temp folder)
//   VESTRY_URL      the site (default https://vestry.sasateguh.com/)
//   STEPS           comma list of: mint,create,decline,claim,list,cancel,buy,relist
//   BUY_MATCH       text that picks the listing to buy (default: the cheapest listing)
//   RELIST_PRICE    tADA asked when the bought position is listed again (default: what was paid)
//   LACE_OUT        JSON lines of landed transactions (default test-results/lace-preprod.jsonl)
//   LACE_SHOTS      folder for screenshots (optional)

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { chromium } from "@playwright/test";

const LACE_ID = "gafhhkghbfjjkeiendhlofajokpaflmk";
const env = (k, d = "") => (process.env[k] ?? "").trim() || d;
const words = env("LACE_MNEMONIC");
if (words.split(/\s+/).length < 12) throw new Error("Set LACE_MNEMONIC to the test wallet's recovery phrase");
const site = env("VESTRY_URL", "https://vestry.sasateguh.com/").replace(/\/?$/, "/");
const steps = env("STEPS", "mint,create,decline,claim,list,cancel,buy,relist").split(",");
const out = env("LACE_OUT", "test-results/lace-preprod.jsonl");
mkdirSync("test-results", { recursive: true });
const shots = env("LACE_SHOTS");
if (shots) mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (m) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${m}`);
const shot = async (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`) }).catch(() => {});

function laceDir() {
  if (env("LACE_EXT_DIR")) return env("LACE_EXT_DIR");
  const dir = mkdtempSync(join(tmpdir(), "lace-"));
  const crx = join(dir, "lace.crx");
  const url = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=140.0&acceptformat=crx2,crx3&x=id%3D${LACE_ID}%26uc`;
  execFileSync("curl", ["-sSLf", "-m", "180", "-o", crx, url]);
  // A CRX is a zip behind a signed header; unzip skips the header (exit 1 = warning).
  try {
    execFileSync("unzip", ["-q", "-o", crx, "-d", join(dir, "ext")], { stdio: "ignore" });
  } catch (e) {
    if (!existsSync(join(dir, "ext", "manifest.json"))) throw e;
  }
  return join(dir, "ext");
}

const ext = laceDir();
const profile = env("LACE_PROFILE") || mkdtempSync(join(tmpdir(), "lace-profile-"));
const passFile = join(profile, "vestry-lace-pass");
const password = existsSync(passFile) ? readFileSync(passFile, "utf8") : randomBytes(12).toString("hex");
// Chromium disables an unpacked extension about a minute after start unless
// the profile has extension developer mode on.
{
  const prefsFile = join(profile, "Default", "Preferences");
  mkdirSync(join(profile, "Default"), { recursive: true });
  const prefs = existsSync(prefsFile) ? JSON.parse(readFileSync(prefsFile, "utf8")) : {};
  prefs.extensions = { ...prefs.extensions, ui: { ...prefs.extensions?.ui, developer_mode: true } };
  writeFileSync(prefsFile, JSON.stringify(prefs));
}
const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  viewport: { width: 1280, height: 860 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});

/** The newest Lace page whose route starts with `route`. */
async function lacePopup(route, ms = 120_000) {
  for (let t = 0; t < ms; t += 2000) {
    const p = ctx.pages().filter((x) => x.url().includes(`/expo/index.html#/${route}`)).at(-1);
    if (p) return p;
    await sleep(2000);
  }
  throw new Error(`Lace did not open ${route}`);
}

/** Restore the wallet on first use, switch to Preprod, unlock; let Lace load its feature flags. */
async function readyLace() {
  if (!ctx.serviceWorkers().some((w) => w.url().includes(LACE_ID))) await ctx.waitForEvent("serviceworker", { timeout: 120_000 });
  // Lace keeps one tab of its own: it may close the one opened here, or open
  // its own. Use whichever Lace tab is alive.
  const laceTab = () => ctx.pages().find((p) => !p.isClosed() && p.url().startsWith(`chrome-extension://${LACE_ID}/expo/`));
  let lace, restore, home;
  for (let attempt = 1; ; attempt++) {
    await sleep(5000);
    lace = laceTab();
    try {
      if (!lace) {
        lace = await ctx.newPage();
        await lace.goto(`chrome-extension://${LACE_ID}/expo/index.html`);
      }
      restore = lace.getByText("Restore Wallet", { exact: true });
      home = lace.getByTestId("settings-tab-btn");
      // A profile used before opens on the lock screen.
      await restore.or(home).or(lace.getByText("To unlock your wallet")).first().waitFor({ timeout: 240_000 });
      break;
    } catch (e) {
      if (attempt >= 4) throw e;
      log(`Lace tab not ready (${String(e.message ?? e).split("\n")[0]}); trying again`);
    }
  }
  if (await restore.isVisible()) {
    await restore.click();
    await lace.getByTestId("restore-passphrase-input-value").click();
    await lace.keyboard.type(words, { delay: 5 });
    await lace.getByTestId("next-button").click();
    await lace.getByTestId("new-password-input-value").fill(password);
    await lace.getByTestId("confirm-password-input-value").fill(password);
    await lace.getByTestId("next-btn").click();
    await lace.getByText("Finish Setup", { exact: true }).waitFor({ timeout: 120_000 });
    await sleep(2000);
    await lace.getByText("Finish Setup", { exact: true }).click();
    writeFileSync(passFile, password, { mode: 0o600 });
    await home.waitFor({ timeout: 180_000 });
    await sleep(5000);
    await home.click();
    await lace.getByTestId("option-list-item-network").click();
    await lace.getByTestId("radio-button-testnet").click();
    await lace.getByText("Preprod", { exact: true }).first().click();
    await lace.getByTestId("network-selection-sheet-confirm-button").click();
    log("Lace restored and switched to Preprod");
  }
  await sleep(5000);
  if (await lace.getByText("To unlock your wallet").count()) {
    await lace.locator("input").last().fill(password);
    await lace.getByText("Confirm", { exact: true }).click();
  }
  // Lace refuses enable() (CIP-30 code -2) until its feature flags have loaded.
  await sleep(50_000);
  const version = await lace.evaluate(() => globalThis.chrome?.runtime?.getManifest?.().version ?? "?");
  log(`Lace ${version} ready`);
  return version;
}

/** Approve, or decline, the transaction in Lace's popup. */
async function signInLace(label, { decline = false } = {}) {
  const pop = await lacePopup("cardano-dapp-sign-tx");
  await pop.getByTestId("dapp-connector-primary-button").waitFor({ timeout: 120_000 });
  await sleep(3000);
  await shot(pop, `lace-${label}`);
  if (decline) return pop.getByTestId("dapp-connector-secondary-button").click();
  await pop.getByTestId("dapp-connector-primary-button").click();
  for (let i = 0; i < 30 && !pop.isClosed(); i++) {
    await sleep(2000);
    // Lace re-renders this prompt and closes the popup once signed: a step
    // that loses the element just tries again on the next pass.
    try {
      const pw = pop.locator("input[type=password]");
      if (!pop.isClosed() && (await pw.count()) && (await pw.first().isVisible())) {
        await pw.first().fill(password, { timeout: 5000 });
        const confirm = pop.getByRole("button", { name: /^(Confirm|Sign)$/ });
        if (await confirm.count()) await confirm.last().click({ timeout: 5000 });
        else await pop.keyboard.press("Enter");
      }
    } catch (e) {
      if (!pop.isClosed()) log(`${label}: Lace prompt changed (${String(e.message ?? e).split("\n")[0]}); trying again`);
    }
  }
  if (!pop.isClosed()) throw new Error(`Lace kept the ${label} popup open`);
}

const version = await readyLace();
const page = await ctx.newPage();
await page.goto(`${site}#/create`);
await page.getByRole("button", { name: "Connect wallet" }).first().waitFor({ timeout: 120_000 });
await page.getByRole("button", { name: "Connect wallet" }).first().click();
await page.getByRole("button", { name: /lace/i }).first().click();
const auth = await lacePopup("cardano-dapp-connect", 60_000).catch(() => null);
if (auth) {
  await auth.getByTestId("dropdown-button").click();
  await auth.getByText(/Cardano #0/).last().click();
  await auth.getByTestId("dapp-connector-primary-button").click();
}
await page.getByRole("button", { name: "Disconnect" }).waitFor({ timeout: 90_000 });
log("connected");

const dialog = page.getByRole("dialog");
// Positions the wallet held before this run, by their short names, so the
// steps below act on the one this run creates.
const shortName = /[0-9a-f]{8}…[0-9a-f]{8}/;
async function positionNames() {
  await page.getByRole("link", { name: "Positions", exact: true }).click();
  await page.getByRole("heading", { name: "My positions" }).waitFor({ timeout: 120_000 });
  await sleep(8000);
  return (await page.locator(".line").allInnerTexts()).map((t) => t.match(shortName)?.[0]).filter(Boolean);
}
const before = new Set(await positionNames());
log(`wallet holds ${before.size} position(s) before this run`);
await page.getByRole("link", { name: "Create", exact: true }).click();

async function reviewed() {
  const failed = dialog.locator(".tx-failed");
  await dialog.getByRole("button", { name: "Sign in wallet" }).or(failed).waitFor({ timeout: 240_000 });
  if (await failed.isVisible()) throw new Error(`build failed: ${await dialog.locator(".tx-detail p").textContent()}`);
}
/**
 * Sign the reviewed transaction in Lace and wait for it to land. When the app
 * says the wallet is behind the chain, do what it asks: close, wait a minute,
 * open the action again with `again()`, and sign once more.
 */
async function signAndLand(label, again, tries = 2) {
  await reviewed();
  await shot(page, `app-${label}-review`);
  await dialog.getByRole("button", { name: "Sign in wallet" }).click();
  await signInLace(label);
  const failed = dialog.locator(".tx-failed");
  const done = dialog.getByText("Done. The transaction is in a block.");
  await done.or(failed).waitFor({ timeout: 420_000 });
  if (again && tries > 1 && (await failed.isVisible()) && (await dialog.getByText(/behind the chain/).count())) {
    await shot(page, `app-${label}-behind`);
    log(`${label}: the app says the wallet is behind the chain; waiting a minute, then trying again`);
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
    await dialog.waitFor({ state: "hidden" });
    await sleep(60_000);
    await again();
    return signAndLand(label, again, tries - 1);
  }
  if (await failed.isVisible()) throw new Error(`${label} failed: ${await dialog.locator(".tx-detail p").textContent()}`);
  const hash = await dialog.locator(".tx-hash").getAttribute("data-hash");
  await shot(page, `app-${label}-done`);
  appendFileSync(out, `${JSON.stringify({ label, hash, wallet: `Lace ${version}`, at: new Date().toISOString() })}\n`);
  log(`${label} ${hash}`);
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await dialog.waitFor({ state: "hidden" });
  return hash;
}

try {
  if (steps.includes("mint")) {
    await page.getByRole("button", { name: /^Mint .* tVEST$/ }).click();
    await signAndLand("mint");
  }
  if (steps.includes("create")) {
    await page.getByLabel("Amount").fill("50");
    await page.getByRole("button", { name: "Review grant" }).click();
    await signAndLand("create");
  }
  if (steps.includes("decline")) {
    await page.getByLabel("Amount").fill("5");
    await page.getByRole("button", { name: "Review grant" }).click();
    await reviewed();
    await dialog.getByRole("button", { name: "Sign in wallet" }).click();
    await signInLace("decline", { decline: true });
    await dialog.getByText("You declined in the wallet. Nothing was sent.").waitFor({ timeout: 60_000 });
    await shot(page, "app-decline");
    log("declined in Lace; the app said nothing was sent");
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  }
  let created = "";
  for (let i = 0; i < 20 && !created; i++) created = (await positionNames()).find((n) => !before.has(n)) ?? "";
  const row = created ? page.locator(".line").filter({ hasText: created }) : page.locator(".line").first();
  if (created) log(`position created by this run: ${created}`);
  if (steps.includes("claim")) {
    await row.getByRole("button", { name: "Claim" }).click();
    await signAndLand("claim");
  }
  if (steps.includes("list")) {
    await row.getByRole("button", { name: "List for sale" }).click();
    await row.getByLabel("Price in tADA").fill("30");
    await row.getByRole("button", { name: "Review listing" }).click();
    await signAndLand("list");
    await row.getByText("Listed for 30 tADA").waitFor({ timeout: 180_000 });
  }
  if (steps.includes("cancel")) {
    await row.getByRole("button", { name: "Cancel listing" }).click();
    await signAndLand("cancel");
    await row.getByRole("button", { name: "List for sale" }).waitFor({ timeout: 180_000 });
  }
  let bought = "";
  let paid = "";
  if (steps.includes("buy")) {
    await page.getByRole("link", { name: "Market" }).click();
    const lines = page.locator(".line").filter({ has: page.getByRole("button", { name: "Buy", exact: true }) });
    await lines.first().waitFor({ timeout: 180_000 });
    let line = lines.first();
    if (env("BUY_MATCH")) line = lines.filter({ hasText: env("BUY_MATCH") }).first();
    else {
      // The cheapest listing: the price is the line's large number.
      const prices = await lines.evaluateAll((ls) => ls.map((l) => Number((l.querySelector(".price-value")?.textContent ?? "").replace(/[^\d.]/g, "")) || Infinity));
      line = lines.nth(prices.indexOf(Math.min(...prices)));
    }
    bought = ((await line.locator(".mono").first().textContent()) ?? "").trim();
    paid = String(await line.evaluate((l) => (l.querySelector(".price-value")?.textContent ?? "").replace(/[^\d.]/g, "")));
    const openBuy = async () => {
      await line.getByRole("button", { name: "Buy", exact: true }).click();
      await dialog.getByText("Paid to treasury").waitFor({ timeout: 240_000 });
    };
    await openBuy();
    await signAndLand("buy", openBuy);
  }
  if (steps.includes("relist")) {
    // Straight after the purchase: Lace's UTxO list may not show the NFT yet.
    await page.getByRole("link", { name: "Positions", exact: true }).click();
    const again = bought ? page.locator(".line").filter({ hasText: bought }) : page.locator(".line").last();
    const openList = async () => {
      await again.getByRole("button", { name: "List for sale" }).click();
      await again.getByLabel("Price in tADA").fill(env("RELIST_PRICE", paid || "400"));
      await again.getByRole("button", { name: "Review listing" }).click();
    };
    await openList();
    await signAndLand("relist", openList);
  }
  log("done");
} catch (e) {
  await shot(page, "error");
  throw e;
} finally {
  await ctx.close();
}
