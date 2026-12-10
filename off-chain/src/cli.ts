import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

import { deserializeAddress } from "@meshsdk/core";

import { getBundledValidators, hasBundledBlueprint } from "./contract.js";
import {
  createGiftCardContractFromEnv,
  createWalletFromEnv,
  DEPLOYMENT_FILE,
  type GiftCardEnv,
  loadDeployment,
  loadEnv,
  resolveNetwork,
  saveDeployment,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import {
  campaignNeeds,
  campaignReport,
  type CampaignManifest,
  newCampaign,
  parseCampaignCsv,
  parseCampaignManifest,
  readCampaignChain,
  runCampaign,
} from "./campaign.js";
import { type ListingUtxo, MarketContract } from "./market.js";
import { PositionContract } from "./position.js";
import {
  assertFeeBps,
  chainTime,
  DEFAULT_MARKET_FEE_BPS,
  launchSettings,
  type Params,
  sameParams,
  settingsRefFor,
} from "./settings.js";

// Runnable entry point for `just dev` / `npm start` and the Settings and gift
// card commands. It submits real transactions when the blueprint is bundled and
// the required environment variables are present, and degrades to guidance
// otherwise. The blueprint is bundled from ../blueprint/plutus.json before this
// runs (the npm "pre" hooks call scripts/bundle-blueprint.mjs).
//
//   npm start                                 # status: blueprint + env + settings
//   npx tsx src/cli.ts settings-init [delayMs] [feeBps] [treasury]
//                                             # launch the Settings instance
//   npx tsx src/cli.ts pause | unpause         # propose + apply the pause flag
//   npx tsx src/cli.ts set-fee <bps>           # propose + apply the market fee
//   npx tsx src/cli.ts create <name> <lovelace>
//   npx tsx src/cli.ts redeem <createTxHash>
//   npx tsx src/cli.ts holder-register        # register the position holder (once)
//   npx tsx src/cli.ts grant-create <lovelace> <durationMs> [recoveryDelayMs] [recipient]
//   npx tsx src/cli.ts grant-claim <position> # claim what has vested
//   npx tsx src/cli.ts grant-close <position> # burn the NFT of a claimed position
//   npx tsx src/cli.ts health <position>      # is the position backed?
//   npx tsx src/cli.ts listings               # open market listings
//   npx tsx src/cli.ts market-list <position> <priceLovelace> [maxFeeBps]
//   npx tsx src/cli.ts market-buy <position>  # buy a listed position
//   npx tsx src/cli.ts market-cancel <position>
//   npx tsx src/cli.ts campaign-create <csv> <durationMs> [recoveryDelayMs]
//                                             # one grant per CSV row (resumable)
//   npx tsx src/cli.ts campaign-report <csv|manifest>
//
// <position> is the NFT's hex asset name, or its full unit (policy id + name).

async function printStatus(): Promise<void> {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log(
      "Build the on-chain component first:  just -f ../on-chain/Justfile build",
    );
    return;
  }

  const { giftCard, redeem } = getBundledValidators();
  console.log("Bundled on-chain blueprint:");
  console.log(`  gift_card (mint):  ${giftCard.length} hex chars`);
  console.log(`  redeem    (spend): ${redeem.length} hex chars`);
  console.log("");

  const env = loadEnv();
  if (!env.ok) {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
    return;
  }

  const deployment = loadDeployment();
  if (deployment === null) {
    console.log("Environment ready. No Settings instance yet; launch one with:");
    console.log("  npx tsx src/cli.ts settings-init");
    return;
  }
  const { settings } = await createGiftCardContractFromEnv({ env: env.env, deployment });
  try {
    const state = await settings.read();
    console.log(`Settings: ${describeParams(state.params)}`);
    if (state.pending) {
      const at = new Date(state.pending.applyAfter).toISOString();
      console.log(`  pending: ${describeParams(state.pending.params)} (apply after ${at})`);
    }
  } catch (err) {
    console.log(err instanceof Error ? err.message : String(err));
  }
}

function describeParams(params: Params): string {
  return (
    `pause_protocol = ${params.paused}, market_fee_bps = ${params.marketFeeBps}, ` +
    `treasury = ${params.treasury}`
  );
}

function requireEnv(): GiftCardEnv {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: " +
        "just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. ` +
        "See .env.example.",
    );
  }
  return env.env;
}

async function connect() {
  const env = requireEnv();
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(
      `No Settings instance (${DEPLOYMENT_FILE} missing). Launch one first: ` +
        "npx tsx src/cli.ts settings-init",
    );
  }
  return createGiftCardContractFromEnv({ env, deployment });
}

async function settingsInit(
  applyDelay: number,
  marketFeeBps: number,
  treasury: string | undefined,
): Promise<void> {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);

  // On a local devnet, top the wallet up from the faucet so a fresh wallet has
  // funds + collateral. Amount is in ADA. No-op (and not needed) on Blockfrost.
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);
  }

  const { built, deployment, params } = await launchSettings({
    provider,
    wallet,
    network: await resolveNetwork(env, provider),
    applyDelay,
    params: { marketFeeBps, treasury: treasury ?? address },
  });
  await built.sign();
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, address);
  saveDeployment(deployment);

  console.log(`Settings launched: ${describeParams(params)}.`);
  console.log(`  tx: ${txHash}`);
  console.log(`  saved to ${DEPLOYMENT_FILE}; validators are bound to it.`);
}

/** Propose `changes` to the settings, wait for the apply delay, apply. */
async function changeSettings(changes: Partial<Params>): Promise<void> {
  const { settings, provider, wallet } = await connect();
  const address = await wallet.getChangeAddress();

  // The settings validator rejects a proposal that doesn't change the value.
  const state = await settings.read();
  const target: Params = { ...state.params, ...changes };
  if (sameParams(state.params, target) && state.pending === null) {
    console.log(`Already ${describeParams(target)}; nothing to do.`);
    return;
  }

  let applyAfter: number;
  if (state.pending && sameParams(state.pending.params, target)) {
    applyAfter = state.pending.applyAfter;
    console.log(`${describeParams(target)} is already proposed; applying it.`);
  } else {
    const proposal = await settings.propose(changes);
    await proposal.built.sign();
    await proposal.built.submit();
    const proposeTx = proposal.built.txHash;
    console.log(`Proposed ${describeParams(proposal.params)}.`);
    console.log(`  tx: ${proposeTx}`);
    await waitForTx(provider, proposeTx, address);
    applyAfter = proposal.applyAfter;
  }

  console.log(`Waiting until ${new Date(applyAfter).toISOString()} to apply it…`);
  await waitUntil(provider, applyAfter);

  const apply = await settings.apply();
  await apply.sign();
  await apply.submit();
  const applyTx = apply.txHash;
  await waitForTx(provider, applyTx, address);
  console.log(`Applied: ${describeParams(target)}.`);
  console.log(`  tx: ${applyTx}`);
}

async function create(tokenName: string, lovelace: string): Promise<void> {
  const { contract, wallet, provider } = await connect();

  const address = await wallet.getChangeAddress();
  const topped = await topupOnDevnet(provider, address, "10000"); // 10,000 ADA
  if (topped) console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);

  const built = await contract.createGiftCard(tokenName, { lovelace: BigInt(lovelace) });
  await built.sign(); // the wallet signs
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, address);

  console.log(`Gift card "${tokenName}" created.`);
  console.log(`  tx: ${txHash}`);
  console.log("Redeem it with:");
  console.log(`  npx tsx src/cli.ts redeem ${txHash}`);
}

async function redeem(createTxHash: string): Promise<void> {
  const { contract, provider, wallet } = await connect();

  const giftCardUtxo = await contract.getGiftCardUtxo(createTxHash);
  if (giftCardUtxo === undefined) {
    throw new Error(
      `No gift-card UTxO (output with an inline datum) found in tx ${createTxHash}.`,
    );
  }

  const built = await contract.redeemGiftCard(giftCardUtxo);
  await built.sign();
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, await wallet.getChangeAddress());

  console.log("Gift card redeemed; assets released to your wallet.");
  console.log(`  tx: ${txHash}`);
}

/** Default time between a grant's end and its recovery time: 30 days. */
const DEFAULT_RECOVERY_DELAY_MS = 30 * 24 * 60 * 60 * 1000;

async function connectPositions() {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const positions = new PositionContract({ provider, wallet, network, networkId: env.networkId });
  return { positions, wallet, provider };
}

/** Accept a bare asset name or a full unit for this deployment's policy. */
function positionArg(positions: PositionContract, arg: string | undefined): string {
  const value = (arg ?? "").toLowerCase();
  const { policyId } = positions.scripts;
  const name = value.startsWith(policyId) && value.length > policyId.length ? value.slice(policyId.length) : value;
  if (!/^[0-9a-f]{56}$/.test(name)) throw new Error("usage: <position> = 28-byte hex asset name or full unit");
  return name;
}

async function submitAndWait(
  provider: Awaited<ReturnType<typeof createWalletFromEnv>>["provider"],
  built: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string },
  address: string,
): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

async function holderRegister(): Promise<void> {
  const { positions, wallet, provider } = await connectPositions();
  const address = await wallet.getChangeAddress();
  const txHash = await submitAndWait(provider, await positions.registerHolder(), address);
  console.log(`Position holder ${positions.scripts.holderHash} registered.`);
  console.log(`  tx: ${txHash}`);
}

async function grantCreate(args: string[]): Promise<void> {
  const usage = "usage: grant-create <lovelace> <durationMs> [recoveryDelayMs] [recipient]";
  const lovelace = BigInt(args[0] ?? "0");
  const duration = Number(args[1]);
  const recoveryDelay = Number(args[2] ?? DEFAULT_RECOVERY_DELAY_MS);
  if (lovelace <= 0n || !(duration > 0) || !(recoveryDelay > 0)) throw new Error(usage);

  const { positions, wallet, provider } = await connectPositions();
  const address = await wallet.getChangeAddress();
  const start = await chainTime(provider);
  const created = await positions.createGrant({
    vesting: [{ policyId: "", assetName: "", total: lovelace }],
    startTime: start,
    endTime: start + duration,
    recoveryTime: start + duration + recoveryDelay,
    recipient: args[3],
  });
  const txHash = await submitAndWait(provider, created.built, address);
  console.log(`Grant created; position ${created.name}`);
  console.log(`  unit:    ${created.unit}`);
  console.log(`  address: ${created.address}`);
  console.log(`  tx:      ${txHash}`);
}

async function grantClaim(arg: string | undefined): Promise<void> {
  const { positions, wallet, provider } = await connectPositions();
  const name = positionArg(positions, arg);
  const txHash = await submitAndWait(provider, await positions.claim(name), await wallet.getChangeAddress());
  console.log(`Claimed from position ${name}.`);
  console.log(`  tx: ${txHash}`);
}

async function grantClose(arg: string | undefined): Promise<void> {
  const { positions, wallet, provider } = await connectPositions();
  const name = positionArg(positions, arg);
  const txHash = await submitAndWait(provider, await positions.close(name), await wallet.getChangeAddress());
  console.log(`Position ${name} closed (NFT burned).`);
  console.log(`  tx: ${txHash}`);
}

async function health(arg: string | undefined): Promise<void> {
  const { positions } = await connectPositions();
  const name = positionArg(positions, arg);
  const report = await positions.health(name);
  console.log(`Position ${name}: ${report.status}`);
  if (report.reasons.length > 0) console.log(`  reasons: ${report.reasons.join(", ")}`);
  for (const g of report.grants) {
    const ref = `${g.utxo.input.txHash}#${g.utxo.input.outputIndex}`;
    const extra = g.msToRecovery === null ? "" : `, recovery in ${Math.round(g.msToRecovery / 60_000)} min`;
    const claimable = g.claimable.map((a) => `${a.total} ${a.policyId === "" ? "lovelace" : a.policyId + a.assetName}`);
    console.log(`  ${ref}: ${g.status}${g.reasons.length ? ` (${g.reasons.join(", ")})` : ""}${extra}`);
    if (claimable.length > 0) console.log(`    claimable now: ${claimable.join(", ")}`);
  }
}

async function connectMarket() {
  const env = requireEnv();
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(`No Settings instance (${DEPLOYMENT_FILE} missing). Launch one first: settings-init`);
  }
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const positions = new PositionContract({ provider, wallet, network, networkId: env.networkId });
  const settings = settingsRefFor(deployment, env.networkId);
  const market = new MarketContract({ provider, wallet, network, settings, positions });
  return { market, positions, wallet, provider };
}

async function listingArg(market: MarketContract, positions: PositionContract, arg: string | undefined): Promise<ListingUtxo> {
  const name = positionArg(positions, arg);
  const listing = await market.listingOf(name);
  if (listing === undefined) throw new Error(`Position ${name} is not listed at ${market.address}`);
  return listing;
}

async function listings(): Promise<void> {
  const { market } = await connectMarket();
  const open = await market.listings();
  console.log(`Market ${market.address}: ${open.length} listing(s)`);
  for (const { listing } of open) {
    const backing = listing.minBacking.map((b) => `${b.quantity} ${b.policyId === "" ? "lovelace" : b.policyId + b.assetName}`);
    console.log(`  ${listing.positionName}: ${listing.priceLovelace} lovelace, max fee ${listing.maxFeeBps} bps`);
    console.log(`    min backing: ${backing.join(", ")}`);
  }
}

async function marketList(args: string[]): Promise<void> {
  const usage = "usage: market-list <position> <priceLovelace> [maxFeeBps]";
  const { market, positions, wallet, provider } = await connectMarket();
  const name = positionArg(positions, args[0]);
  const price = BigInt(args[1] ?? "0");
  if (price <= 0n) throw new Error(usage);
  const maxFeeBps = args[2] === undefined ? undefined : Number(args[2]);
  if (maxFeeBps !== undefined) assertFeeBps(maxFeeBps);
  const { built, listing } = await market.list(name, { priceLovelace: price, maxFeeBps });
  const txHash = await submitAndWait(provider, built, await wallet.getChangeAddress());
  console.log(`Position ${name} listed at ${price} lovelace (max fee ${listing.maxFeeBps} bps).`);
  console.log(`  tx: ${txHash}`);
}

async function marketBuy(arg: string | undefined): Promise<void> {
  const { market, positions, wallet, provider } = await connectMarket();
  const listing = await listingArg(market, positions, arg);
  const txHash = await submitAndWait(provider, await market.buy(listing), await wallet.getChangeAddress());
  console.log(`Bought position ${listing.listing.positionName}.`);
  console.log(`  tx: ${txHash}`);
}

async function marketCancel(arg: string | undefined): Promise<void> {
  const { market, positions, wallet, provider } = await connectMarket();
  const listing = await listingArg(market, positions, arg);
  const txHash = await submitAndWait(provider, await market.cancel(listing), await wallet.getChangeAddress());
  console.log(`Listing of ${listing.listing.positionName} cancelled.`);
  console.log(`  tx: ${txHash}`);
}

/** `rewards.csv` → `rewards.campaign.json`: where a campaign's progress is saved. */
function manifestPath(arg: string): string {
  return arg.endsWith(".campaign.json") ? arg : arg.replace(/\.csv$/i, "") + ".campaign.json";
}

async function campaignCreate(args: string[]): Promise<void> {
  const usage = "usage: campaign-create <csv> <durationMs> [recoveryDelayMs]";
  const [csv, durationArg, recoveryArg] = args;
  if (csv === undefined) throw new Error(usage);
  const out = manifestPath(csv);
  const { positions, wallet, provider } = await connectPositions();
  const address = await wallet.getChangeAddress();

  let manifest: CampaignManifest;
  if (existsSync(out)) {
    manifest = parseCampaignManifest(readFileSync(out, "utf8"));
    console.log(`Resuming campaign ${manifest.name} from ${out}.`);
  } else {
    const duration = Number(durationArg);
    const recoveryDelay = Number(recoveryArg ?? DEFAULT_RECOVERY_DELAY_MS);
    if (!(duration > 0) || !(recoveryDelay > 0)) throw new Error(usage);
    const rows = parseCampaignCsv(readFileSync(csv, "utf8"), positions.networkId);
    const start = await chainTime(provider);
    const lockerHash = deserializeAddress(address).pubKeyHash;
    manifest = newCampaign(positions, rows, {
      name: basename(csv).replace(/\.csv$/i, ""),
      startTime: start,
      endTime: start + duration,
      recoveryTime: start + duration + recoveryDelay,
      locker: { kind: "key", hash: lockerHash },
    });
  }

  const balance = new Map<string, bigint>();
  for (const a of await wallet.getBalance()) balance.set(a.unit, (balance.get(a.unit) ?? 0n) + BigInt(a.quantity));
  for (const [unit, need] of campaignNeeds(manifest)) {
    const have = balance.get(unit) ?? 0n;
    if (have < need) throw new Error(`The wallet holds ${have} ${unit}; the pending grants need about ${need}`);
  }

  const pending = manifest.grants.filter((g) => g.txHash === undefined).length;
  console.log(`Creating ${pending} of ${manifest.grants.length} grants, one transaction each.`);
  await runCampaign({
    positions,
    manifest,
    submit: (built) => submitAndWait(provider, built, address),
    onGrant: (m, i) => {
      writeFileSync(out, JSON.stringify(m, null, 2) + "\n");
      const g = m.grants[i]!;
      console.log(`  ${i + 1}/${m.grants.length} ${g.recipient.slice(0, 20)}… position ${g.position} tx ${g.txHash} (${g.sizeBytes} B)`);
    },
  });
  writeFileSync(out, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`Campaign saved to ${out}. Report: campaign-report ${out}`);
}

async function campaignReportCommand(arg: string | undefined): Promise<void> {
  if (arg === undefined) throw new Error("usage: campaign-report <csv|manifest>");
  const manifest = parseCampaignManifest(readFileSync(manifestPath(arg), "utf8"));
  const env = requireEnv();
  const { provider } = await createWalletFromEnv(env);
  let listed: string[] = [];
  if (loadDeployment() !== null) {
    const { market } = await connectMarket();
    listed = (await market.listings()).map((l) => l.listing.positionName);
  }
  const at = await chainTime(provider);
  const r = campaignReport(manifest, await readCampaignChain(provider, manifest, listed), at);
  const unit = manifest.asset.policyId === "" ? "lovelace" : manifest.asset.policyId + manifest.asset.assetName;
  const t = r.totals;
  console.log(`Campaign ${manifest.name} at ${new Date(at).toISOString()} (${unit})`);
  console.log(`  grants:    ${t.created} created of ${t.grants}`);
  console.log(`  allocated: ${t.allocated}`);
  console.log(`  vested:    ${t.vested}`);
  console.log(`  claimed:   ${t.claimed}`);
  console.log(`  locked:    ${t.locked}`);
  console.log(`  listed:    ${t.listed} position(s), ${t.listedAllocated} allocated`);
  for (const row of r.rows) {
    console.log(
      `  ${row.position ?? "(pending)"} ${row.status} allocated ${row.allocated} vested ${row.vested} ` +
        `claimed ${row.claimed}${row.listed ? " listed" : ""}`,
    );
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case undefined:
    case "status":
      await printStatus();
      break;
    case "settings-init": {
      const usage = "usage: settings-init [applyDelayMs] [marketFeeBps] [treasuryAddress]";
      const delay = Number(args[0] ?? "0");
      if (!Number.isSafeInteger(delay) || delay < 0) throw new Error(usage);
      const fee = Number(args[1] ?? DEFAULT_MARKET_FEE_BPS);
      assertFeeBps(fee);
      // Treasury: the argument, else TREASURY_ADDRESS, else the wallet itself.
      const treasury = args[2] ?? (process.env.TREASURY_ADDRESS?.trim() || undefined);
      await settingsInit(delay, fee, treasury);
      break;
    }
    case "pause":
      await changeSettings({ paused: true });
      break;
    case "unpause":
      await changeSettings({ paused: false });
      break;
    case "set-fee": {
      const fee = Number(args[0]);
      if (args[0] === undefined) throw new Error("usage: set-fee <marketFeeBps>");
      assertFeeBps(fee);
      await changeSettings({ marketFeeBps: fee });
      break;
    }
    case "create":
      if (args.length < 2) {
        throw new Error("usage: create <tokenName> <lovelace>");
      }
      await create(args[0]!, args[1]!);
      break;
    case "redeem":
      if (args.length < 1) {
        throw new Error("usage: redeem <createTxHash>");
      }
      await redeem(args[0]!);
      break;
    case "holder-register":
      await holderRegister();
      break;
    case "grant-create":
      await grantCreate(args);
      break;
    case "grant-claim":
      await grantClaim(args[0]);
      break;
    case "grant-close":
      await grantClose(args[0]);
      break;
    case "health":
      await health(args[0]);
      break;
    case "listings":
      await listings();
      break;
    case "market-list":
      await marketList(args);
      break;
    case "market-buy":
      await marketBuy(args[0]);
      break;
    case "market-cancel":
      await marketCancel(args[0]);
      break;
    case "campaign-create":
      await campaignCreate(args);
      break;
    case "campaign-report":
      await campaignReportCommand(args[0]);
      break;
    default:
      throw new Error(
        `Unknown command "${command}". ` +
          "Use: status | settings-init | pause | unpause | set-fee | create | redeem | " +
          "holder-register | grant-create | grant-claim | grant-close | health | " +
          "listings | market-list | market-buy | market-cancel | campaign-create | campaign-report",
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
