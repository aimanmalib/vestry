// Deploy Vestry to a public test network (CARDANO_NETWORK in ../.env; preprod)
// and seed a small demo market, recording everything in
// ../deployments/<network>.json.
//
//   just -f off-chain/Justfile deploy
//
// The wallet is MNEMONIC in off-chain/.env (it pays, owns the Settings key and
// sells the demo positions); fees go to TREASURY_ADDRESS. The provider is
// Demeter when DEMETER_API_KEY is set, else public Koios. Each step is saved as
// soon as its transaction is on chain, so a rerun resumes where the last one
// stopped. Steps: Settings (1 % fee, 10-minute apply delay), the global
// position holder's registration, demo tVEST, four grants, three listings.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import type { BuiltTx } from "@meshsdk/core";

import { type DeploymentRecord, deploymentScripts, recordFromFile, recordToFile } from "../src/deployment.js";
import { buildDemoMint, demoTokenUnit, walletPaymentKeyHash } from "../src/demo-token.js";
import { MarketContract } from "../src/market.js";
import { createWalletFromEnv, loadEnv, resolveNetwork, waitForTx } from "../src/node.js";
import { DEFAULT_BUYER_WINDOW_MS } from "../src/position-health.js";
import { PositionContract } from "../src/position.js";
import { chainTime, DEFAULT_APPLY_DELAY_MS, DEFAULT_MARKET_FEE_BPS, launchSettings, settingsRefFor } from "../src/settings.js";

const ADA = 1_000_000n;
const DAY = 86_400_000;
const CONFIRM_TIMEOUT_MS = 15 * 60_000;
const log = (msg: string) => console.log(`deploy: ${msg}`);

async function main() {
  const loaded = loadEnv();
  if (loaded.ok === false) throw new Error(`Missing configuration: ${loaded.missing.join(", ")}`);
  const env = loaded.env;
  if (env.provider.kind === "yaci") throw new Error("INDEXER_URL is set: use `just -f off-chain/Justfile devnet-demo` for a devnet");
  if (env.network === "mainnet") throw new Error("Vestry is not deployed to mainnet");

  const file = `../deployments/${env.network}.json`;
  const saved: Partial<DeploymentRecord> = existsSync(file) ? recordFromFile(JSON.parse(readFileSync(file, "utf-8"))) : {};
  const txs: Record<string, string> = { ...(saved.txs ?? {}) };
  const positionsDone = [...(saved.positions ?? [])];

  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const deployer = await wallet.getChangeAddress();
  const treasury = (process.env.TREASURY_ADDRESS ?? "").trim() || deployer;
  log(`${env.network} via ${env.provider.kind}, deployer ${deployer}`);

  // Recorded as soon as it is submitted (`onSubmit` saves), so a rerun after
  // a confirmation timeout does not launch a second Settings instance.
  const submit = async (label: string, built: BuiltTx, address?: string, onSubmit?: () => void) => {
    await built.sign();
    await built.submit();
    log(`${label} submitted ${built.txHash}`);
    txs[label] = built.txHash;
    onSubmit?.();
    await waitForTx(provider, built.txHash, address, CONFIRM_TIMEOUT_MS);
    return built.txHash;
  };

  let settings = saved.settings;
  const save = () => {
    if (!settings) return;
    const buyerWindowMs = DEFAULT_BUYER_WINDOW_MS;
    const record: DeploymentRecord = {
      network: env.network,
      settings,
      market: { buyerWindowMs },
      params: { marketFeeBps: DEFAULT_MARKET_FEE_BPS, treasury },
      scripts: deploymentScripts(settings, buyerWindowMs, env.networkId),
      deployer,
      positions: positionsDone,
      txs,
    };
    mkdirSync("../deployments", { recursive: true });
    writeFileSync(file, `${JSON.stringify(recordToFile(record), null, 2)}\n`);
  };

  if (!settings) {
    const launch = await launchSettings({
      provider,
      wallet,
      network,
      applyDelay: DEFAULT_APPLY_DELAY_MS,
      params: { marketFeeBps: DEFAULT_MARKET_FEE_BPS, treasury },
    });
    settings = launch.deployment;
    await submit("settings", launch.built, deployer, save);
  }

  const positions = new PositionContract({ provider, wallet, network });
  const market = new MarketContract({
    provider,
    wallet,
    network,
    settings: settingsRefFor(settings, env.networkId),
    positions,
  });
  if (market.buyerWindowMs !== DEFAULT_BUYER_WINDOW_MS) throw new Error("unexpected buyer window");
  save();
  log(`settings ok; market ${market.address}`);

  if (!txs.holder) {
    try {
      await submit("holder", await positions.registerHolder(), deployer);
    } catch (err) {
      // Registered once per network (by any deployment of the same blueprint).
      log(`holder registration refused, assumed registered: ${String(err).slice(0, 160)}`);
    }
    save();
  }

  if (!txs.demoMint) {
    const minted = await buildDemoMint({ provider, network, wallet, amount: 1_000_000n });
    await submit("demoMint", minted.built, deployer);
    save();
  }
  const tvest = demoTokenUnit(await walletPaymentKeyHash(wallet));

  const now = await chainTime(provider);
  const tvestVesting = [{ policyId: tvest.slice(0, 56), assetName: tvest.slice(56), total: 250_000n }];
  const lovelace = (ada: bigint) => [{ policyId: "", assetName: "", total: ada * ADA }];
  const plan = [
    { label: "quarter", vesting: lovelace(1200n), start: now - 7 * DAY, end: now + 21 * DAY, price: 950n * ADA },
    { label: "half-tvest", vesting: tvestVesting, start: now - 10 * DAY, end: now + 10 * DAY, price: 400n * ADA },
    { label: "not-started", vesting: lovelace(500n), start: now + 2 * DAY, end: now + 30 * DAY, price: 430n * ADA },
    { label: "kept", vesting: lovelace(300n), start: now - 1 * DAY, end: now + 14 * DAY, price: 0n },
  ];

  for (const p of plan) {
    if (positionsDone.some((d) => d.label === p.label)) continue;
    const grant = await positions.createGrant({
      vesting: p.vesting,
      startTime: p.start,
      endTime: p.end,
      recoveryTime: p.end + 30 * DAY,
    });
    await submit(`grant-${p.label}`, grant.built, deployer, () => {
      positionsDone.push({ label: p.label, name: grant.name, listed: false });
      save();
    });
    log(`grant ${p.label} → ${grant.name}`);
  }
  for (const p of plan) {
    const done = positionsDone.find((d) => d.label === p.label)!;
    if (p.price <= 0n || done.listed) continue;
    const { built } = await market.list(done.name, { priceLovelace: p.price });
    await submit(`list-${p.label}`, built, market.address, () => {
      done.listed = true;
      save();
    });
    log(`listed ${p.label} at ${p.price / ADA} ADA`);
  }
  save();
  log(`wrote ${file}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
