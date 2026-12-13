// Run the full Vestry flow on the public test network of ../deployments/
// <network>.json, try attacks against the live UTxOs, and write what happened
// to ../deployments/<network>-proof.json and ../docs/<network>-proof.md.
//
//   just -f off-chain/Justfile preprod-proof
//
// Wallets (off-chain/.env, gitignored): MNEMONIC is the deployer (seller,
// Settings admin, campaign sender); BUYER_MNEMONIC a second wallet, funded by
// the deployer in the first step. The treasury (TREASURY_ADDRESS) is the
// third campaign recipient. Every step is saved once it is on chain, so a
// rerun resumes; `--report` only rewrites the Markdown from the record and
// the README table under "### Proof run on preprod".
//
// Attacks are refused one of two ways: the builder runs the real validators
// on the live UTxOs and they fail (nothing is submitted), or the transaction
// is submitted without a signature the ledger requires and the node rejects
// it. An attack that is NOT refused stops the run with an error.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { type BuiltTx, MeshWallet, output, spend, TxBuilder } from "@meshsdk/core";
import { deregisterWithdrawalScript } from "@contracts-library/meshjs";

import { newCampaign, parseCampaignManifest, runCampaign } from "../src/campaign.js";
import { recordFromFile, replaceTableUnder } from "../src/deployment.js";
import { buildDemoMint, walletPaymentKeyHash } from "../src/demo-token.js";
import { buyRedeemer, MarketContract } from "../src/market.js";
import { createWalletFromEnv, loadEnv, resolveNetwork, waitForTx, waitUntil } from "../src/node.js";
import { PositionContract } from "../src/position.js";
import { EXPLORERS, proofReadmeTable, type ProofRecord, type ProofStep, proofMarkdown, shortReason, txMetrics } from "../src/proof.js";
import { chainTime, ProtocolSettings, settingsRefFor } from "../src/settings.js";

const ADA = 1_000_000n;
const DAY = 86_400_000;
const CONFIRM_TIMEOUT_MS = 15 * 60_000;
const BUYER_FUNDING = 150n * ADA;
const GRANT = 60n * ADA;
const PRICE = 45n * ADA;
const RELIST_PRICE = 50n * ADA;
const CAMPAIGN_EACH = 20n * ADA;
const README_HEADING = "### Proof run on preprod";
const log = (msg: string) => console.log(`preprod-proof: ${msg}`);

async function main() {
  const loaded = loadEnv();
  if (loaded.ok === false) throw new Error(`Missing configuration: ${loaded.missing.join(", ")}`);
  const env = loaded.env;
  if (env.provider.kind === "yaci") throw new Error("INDEXER_URL is set: this run is for a public test network");
  if (env.network === "mainnet") throw new Error("Vestry does not run on mainnet");
  const explorer = EXPLORERS[env.network]!;
  const deploymentFile = `../deployments/${env.network}.json`;
  const proofFile = `../deployments/${env.network}-proof.json`;
  const reportFile = `../docs/${env.network}-proof.md`;
  if (!existsSync(deploymentFile)) throw new Error(`${deploymentFile} is missing: run \`just deploy\` first`);
  const deployment = recordFromFile(JSON.parse(readFileSync(deploymentFile, "utf-8")));

  const record: ProofRecord = existsSync(proofFile)
    ? (JSON.parse(readFileSync(proofFile, "utf-8")) as ProofRecord)
    : { network: env.network, wallets: {}, state: {}, steps: [] };
  const sc = deployment.scripts;
  const names: Record<string, string> = sc
    ? { [sc.marketHash]: "market", [sc.positionHolderHash]: "position_holder", [sc.positionMintPolicyId]: "position_mint", [sc.settingsPolicyId]: "Settings" }
    : {};
  const save = () => {
    writeFileSync(proofFile, `${JSON.stringify(record, null, 2)}\n`);
    writeFileSync(reportFile, proofMarkdown(record, explorer, names));
  };
  if (process.argv.includes("--report")) {
    save();
    const readme = "../README.md";
    writeFileSync(readme, replaceTableUnder(readFileSync(readme, "utf-8"), README_HEADING, proofReadmeTable(record, explorer)));
    log(`updated ${readme}`);
    log(`wrote ${reportFile}`);
    return;
  }

  const buyerWords = (process.env.BUYER_MNEMONIC ?? "").trim().split(/\s+/).filter(Boolean);
  if (buyerWords.length < 12) throw new Error("Set BUYER_MNEMONIC (a second test wallet) in off-chain/.env");
  const treasury = deployment.params?.treasury ?? (process.env.TREASURY_ADDRESS ?? "").trim();
  if (!treasury) throw new Error("No treasury address in the deployment record or TREASURY_ADDRESS");

  const { wallet: sellerWallet, provider } = await createWalletFromEnv(env);
  const buyerWallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: buyerWords },
  });
  await buyerWallet.init();
  const network = await resolveNetwork(env, provider);
  const settingsRef = settingsRefFor(deployment.settings, env.networkId);
  const actor = async (wallet: MeshWallet) => {
    const positions = new PositionContract({ provider, wallet, network });
    const market = new MarketContract({ provider, wallet, network, settings: settingsRef, positions });
    return { wallet, positions, market, address: await wallet.getChangeAddress() };
  };
  const seller = await actor(sellerWallet);
  const buyer = await actor(buyerWallet);
  if (seller.market.address !== deployment.scripts?.marketAddress) {
    throw new Error("The market script differs from the deployment record; run `just verify-deployment`");
  }
  const adminSettings = new ProtocolSettings({ provider, wallet: sellerWallet, network, deployment: deployment.settings });
  const builder = new TxBuilder({ network, provider });
  record.wallets = { "seller / Settings admin": seller.address, buyer: buyer.address, treasury };
  log(`${env.network}: seller ${seller.address}, buyer ${buyer.address}`);

  const done = (label: string) => record.steps.some((s) => s.label === label);
  const push = (step: ProofStep) => {
    record.steps.push(step);
    save();
  };

  /** Sign, submit, wait for it on chain, and record it. */
  const submit = async (label: string, what: string, built: BuiltTx, payer: string) => {
    await built.sign();
    try {
      await built.submit();
    } catch (err) {
      // Mesh's Koios provider hides the node's answer; resend the same bytes
      // directly to read it (a resend of an accepted tx is harmless).
      if (env.provider.kind !== "koios") throw err;
      const res = await fetch(`${env.provider.url.replace(/\/+$/, "")}/submittx`, {
        method: "POST",
        headers: { "Content-Type": "application/cbor" },
        body: Buffer.from(built.signedTx ?? built.tx, "hex"),
      });
      const body = await res.text();
      if (!res.ok && !body.includes("AlreadyIn") && !body.includes("already")) {
        throw new Error(`${label}: the node rejected the transaction: ${body.slice(0, 600)}`);
      }
    }
    log(`${label} submitted ${built.txHash}`);
    await waitForTx(provider, built.txHash, payer, CONFIRM_TIMEOUT_MS);
    push({ kind: "tx", label, what, hash: built.txHash, ...txMetrics(built) });
    return built.txHash;
  };
  const step = async (label: string, what: string, payer: string, build: () => Promise<BuiltTx>) => {
    if (done(label)) return;
    await submit(label, what, await build(), payer);
  };

  /** Build `attempt` and expect the validators to fail on the live UTxOs. */
  const refusedByScript = async (label: string, invariant: string, what: string, attempt: () => Promise<unknown>) => {
    if (done(label)) return;
    const result = await attempt().then(
      () => null,
      (err: unknown) => err,
    );
    if (result === null) throw new Error(`ATTACK NOT REFUSED: ${label} (${what})`);
    push({ kind: "refused", label, invariant, what, refusedBy: "script", reason: shortReason(result) });
    log(`${label} refused`);
  };
  /** Sign `attempt` with the wallet it has, submit it, and expect the node to reject it. */
  const refusedByLedger = async (label: string, invariant: string, what: string, attempt: () => Promise<BuiltTx>) => {
    if (done(label)) return;
    const built = await attempt();
    await built.sign();
    const result = await provider.submitTx(built.partialTx).then(
      () => null,
      (err: unknown) => err,
    );
    if (result === null) throw new Error(`ATTACK NOT REFUSED: ${label} (${what}) was accepted`);
    push({ kind: "refused", label, invariant, what, refusedBy: "ledger", reason: shortReason(result) });
    log(`${label} refused`);
  };

  // 1. Fund the buyer: a collateral UTxO and spending money.
  await step("fund-buyer", `Seller sends the buyer ${BUYER_FUNDING / ADA + 10n} ADA (10 ADA collateral + spending)`, seller.address, () =>
    builder.build(
      [
        output({ address: buyer.address, value: [{ unit: "lovelace", quantity: (10n * ADA).toString() }] }),
        output({ address: buyer.address, value: [{ unit: "lovelace", quantity: BUYER_FUNDING.toString() }] }),
      ],
      { payer: sellerWallet },
    ),
  );

  // 2–4. Create a grant, claim what has vested, list it.
  if (!done("grant")) {
    const now = await chainTime(provider);
    const created = await seller.positions.createGrant({
      vesting: [{ policyId: "", assetName: "", total: GRANT }],
      startTime: now - 3 * DAY,
      endTime: now + 4 * DAY,
      recoveryTime: now + 34 * DAY,
    });
    record.state.position = created.name;
    save();
    await submit(
      "grant",
      `Mint position NFT ${created.name.slice(0, 8)}… and lock ${GRANT / ADA} ADA vesting over 7 days (3 days already passed)`,
      created.built,
      seller.address,
    );
  }
  const name = record.state.position!;
  await step("claim", "Seller claims what has vested, through the NFT", seller.address, () => seller.positions.claim(name));
  await step("list", `Seller lists the position at ${PRICE / ADA} ADA (claims again in the same transaction)`, seller.address, async () =>
    (await seller.market.list(name, { priceLovelace: PRICE })).built,
  );

  const listingOf = async (m: MarketContract, n: string) => {
    const l = await m.listingOf(n);
    if (l === undefined) throw new Error(`No listing of ${n}`);
    return l;
  };

  // Attacks on the open listing.
  if (!done("buy")) {
    const listing = await listingOf(buyer.market, name);
    const other = deployment.positions?.find((p) => p.listed && p.name !== name);
    if (other) {
      const otherListing = await listingOf(buyer.market, other.name);
      await refusedByScript("i5-one-payment-two-listings", "I5", "Buyer pays for one listing and spends two", async () => {
        const parts = await buyer.market.buyParts(listing);
        parts.push(spend.plutus({ utxo: otherListing.utxo, script: buyer.market.scripts.script, redeemer: { data: buyRedeemer() } }));
        return builder.build(parts, { payer: buyerWallet });
      });
    }
    await refusedByScript("i6-treasury-unpaid", "I6", "Buyer leaves out the treasury fee", async () => {
      const parts = (await buyer.market.buyParts(listing)).filter((p) => (p as { label?: string }).label !== "treasury");
      return builder.build(parts, { payer: buyerWallet });
    });
    const kept = deployment.positions?.find((p) => p.label === "kept");
    if (kept) {
      const [wrong] = await seller.positions.grantUtxos(kept.name);
      if (wrong) {
        await refusedByScript("i9-other-positions-grant", "I9", "Buyer references another position's grant as the backing", () =>
          buyer.market.buy(listing, { grant: wrong, force: true }),
        );
      }
    }
  }

  // 5–7. Buy; the old owner can no longer claim; the new owner can.
  await step("buy", `Buyer pays the ${PRICE / ADA} ADA price, 1 % of it to the treasury, and receives the NFT`, buyer.address, async () =>
    buyer.market.buy(await listingOf(buyer.market, name)),
  );
  await refusedByScript("i2-old-owner-claims", "I1/I2", "Seller claims after selling the NFT", () => seller.positions.claim(name));
  await step("claim-buyer", "Buyer claims what vested since the sale", buyer.address, () => buyer.positions.claim(name));
  await step("relist", `Buyer lists the position again at ${RELIST_PRICE / ADA} ADA`, buyer.address, async () =>
    (await buyer.market.list(name, { priceLovelace: RELIST_PRICE })).built,
  );

  // 8. Settings: only the admin key changes them; pause blocks Buy only.
  const buyerSettings = new ProtocolSettings({ provider, wallet: buyerWallet, network, deployment: deployment.settings });
  await refusedByLedger("settings-not-admin", "Settings", "Buyer proposes pausing the protocol without the admin key", async () =>
    (await buyerSettings.propose({ paused: true })).built,
  );
  const setPaused = async (paused: boolean) => {
    const word = paused ? "pause" : "unpause";
    if (!done(`${word}-propose`)) {
      const proposal = await adminSettings.propose({ paused });
      record.state[`${word}ApplyAfter`] = String(proposal.applyAfter);
      await submit(`${word}-propose`, `Admin proposes pause_protocol = ${paused}`, proposal.built, seller.address);
    }
    if (!done(`${word}-apply`)) {
      log(`waiting for the apply delay (${word})`);
      await waitUntil(provider, Number(record.state[`${word}ApplyAfter`]) + 1000, 20 * 60_000);
      await submit(`${word}-apply`, `Admin applies pause_protocol = ${paused} after the ${deployment.settings.applyDelay / 60_000}-minute delay`, await adminSettings.apply(), seller.address);
    }
  };
  if (!done("unpause-apply")) {
    await setPaused(true);
    if (!(await adminSettings.read()).params.paused) throw new Error("Settings did not pause");
    await refusedByScript("i7-buy-while-paused", "I7", "Seller buys the relisted position while the protocol is paused", async () =>
      seller.market.buy(await listingOf(seller.market, name)),
    );
    await step("cancel-paused", "Buyer cancels the listing while paused (cancel is never blocked)", buyer.address, async () =>
      buyer.market.cancel(await listingOf(buyer.market, name)),
    );
    await step("claim-paused", "Buyer claims while paused (claims are never blocked)", buyer.address, () => buyer.positions.claim(name));
    await setPaused(false);
  }

  // 9. Attacks that need no listing.
  await refusedByScript("i4-deregister-holder", "I4", "Seller unregisters the global position holder", () =>
    builder.build([deregisterWithdrawalScript(seller.positions.scripts.holderScript)], { payer: sellerWallet }),
  );
  const sellerKey = await walletPaymentKeyHash(sellerWallet);
  await refusedByLedger("demo-token-forge", "tVEST", "Buyer mints tVEST under the seller's policy", async () =>
    (await buildDemoMint({ provider, network, wallet: buyerWallet, amount: 1_000n, keyHash: sellerKey })).built,
  );

  // 10. A three-recipient campaign.
  const recipients = [buyer.address, treasury, seller.address];
  let manifest = record.state.campaign
    ? parseCampaignManifest(record.state.campaign)
    : (() => {
        const start = Date.now() - DAY;
        return newCampaign(
          seller.positions,
          recipients.map((recipient) => ({ recipient, amount: CAMPAIGN_EACH })),
          {
            name: "preprod-proof",
            locker: { kind: "key", hash: sellerKey },
            startTime: start,
            endTime: start + 31 * DAY,
            recoveryTime: start + 61 * DAY,
          },
        );
      })();
  const roles = ["buyer", "treasury", "seller"];
  let index = manifest.grants.findIndex((g) => g.txHash === undefined);
  manifest = await runCampaign({
    positions: seller.positions,
    manifest,
    submit: (built) =>
      submit(`campaign-${index + 1}`, `Campaign grant ${index + 1} of 3: ${CAMPAIGN_EACH / ADA} ADA over 30 days, NFT to the ${roles[index]}`, built, seller.address),
    onGrant: (m, i) => {
      record.state.campaign = JSON.stringify(m);
      index = i + 1;
      save();
    },
  });

  save();
  const txs = record.steps.filter((s) => s.kind === "tx").length;
  log(`done: ${txs} transactions, ${record.steps.length - txs} refused attacks; wrote ${reportFile}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
