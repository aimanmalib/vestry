// Seed a running Yaci devnet with a small demo market and write
// ../deployments/devnet.json for the frontend (VITE_CARDANO_NETWORK=devnet).
//
//   INDEXER_URL=http://localhost:8080/api/v1/ YACI_ADMIN_URL=http://localhost:10000 \
//     npx tsx scripts/devnet-demo.ts
//
// Throwaway wallets only (generated here, never saved). Creates: a Settings
// instance (1 % fee), the registered position holder, demo tVEST, four grants
// with different schedules, and three listings. Devnet only.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";

import { type BuiltTx, YaciProvider } from "@meshsdk/core";

import { buildDemoMint } from "../src/demo-token.js";
import { MarketContract } from "../src/market.js";
import { resolveNetwork, waitForTx } from "../src/node.js";
import { PositionContract } from "../src/position.js";
import { chainTime, DEFAULT_APPLY_DELAY_MS, launchSettings, settingsRefFor } from "../src/settings.js";
import { ensureHolderRegistered, newWallet, signAndSubmit } from "../src/testing/devnet.js";

for (const path of ["../.env", ".env.local"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
if (!indexerUrl) {
  console.error("Set INDEXER_URL to a running Yaci devnet store (see devnet/README.md).");
  process.exit(1);
}

const ADA = 1_000_000n;
const MIN = 60_000;
const DAY = 86_400_000;

const provider = new YaciProvider(indexerUrl, adminUrl);
const log = (msg: string) => console.log(`devnet-demo: ${msg}`);

async function main() {
  const network = await resolveNetwork(
    { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
    provider,
  );
  const seller = await newWallet(provider, "6000");
  const treasury = (await newWallet(provider)).address;
  log("wallets funded");

  const submit = async (built: BuiltTx, address?: string) => {
    const hash = await signAndSubmit(built);
    await waitForTx(provider, hash, address);
    return hash;
  };
  const txs: Record<string, string> = {};

  const launch = await launchSettings({
    provider,
    wallet: seller.wallet,
    network,
    applyDelay: DEFAULT_APPLY_DELAY_MS,
    params: { marketFeeBps: 100, treasury },
  });
  txs.settings = await submit(launch.built, seller.address);
  log("settings launched");

  const positions = new PositionContract({ provider, wallet: seller.wallet, network });
  const market = new MarketContract({
    provider,
    wallet: seller.wallet,
    network,
    settings: settingsRefFor(launch.deployment, 0),
    positions,
  });
  await ensureHolderRegistered(positions, (b) => submit(b));

  const minted = await buildDemoMint({ provider, network, wallet: seller.wallet, amount: 1_000_000n });
  txs.demoMint = await submit(minted.built, seller.address);
  log(`minted tVEST ${minted.unit}`);

  const now = await chainTime(provider);
  const plan = [
    { label: "quarter", vesting: [{ policyId: "", assetName: "", total: 1200n * ADA }], start: now - 30 * MIN, end: now + 90 * MIN, price: 950n * ADA },
    {
      label: "half-tvest",
      vesting: [{ policyId: minted.policyId, assetName: minted.unit.slice(56), total: 250_000n }],
      start: now - 2 * 60 * MIN,
      end: now + 2 * 60 * MIN,
      price: 400n * ADA,
    },
    { label: "not-started", vesting: [{ policyId: "", assetName: "", total: 500n * ADA }], start: now + 60 * MIN, end: now + 6 * 60 * MIN, price: 430n * ADA },
    { label: "kept", vesting: [{ policyId: "", assetName: "", total: 300n * ADA }], start: now - 10 * MIN, end: now + 50 * MIN, price: 0n },
  ];

  const created: { label: string; name: string; listed: boolean }[] = [];
  for (const p of plan) {
    const grant = await positions.createGrant({
      vesting: p.vesting,
      startTime: p.start,
      endTime: p.end,
      recoveryTime: p.end + 30 * DAY,
    });
    txs[`grant-${p.label}`] = await submit(grant.built, seller.address);
    created.push({ label: p.label, name: grant.name, listed: false });
    log(`grant ${p.label} → ${grant.name}`);
  }
  for (const [i, p] of plan.entries()) {
    if (p.price <= 0n) continue;
    const { built } = await market.list(created[i].name, { priceLovelace: p.price });
    txs[`list-${p.label}`] = await submit(built, market.address);
    created[i].listed = true;
    log(`listed ${p.label} at ${p.price / ADA} ADA`);
  }

  const record = {
    network: "devnet",
    settings: launch.deployment,
    market: { buyerWindowMs: market.buyerWindowMs },
    seller: seller.address,
    positions: created,
    txs,
  };
  mkdirSync("../deployments", { recursive: true });
  writeFileSync("../deployments/devnet.json", `${JSON.stringify(record, null, 2)}\n`);
  log("wrote ../deployments/devnet.json");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
