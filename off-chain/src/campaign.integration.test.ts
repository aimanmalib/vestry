import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, deserializeAddress, type NetworkInput, type TxWallet, YaciProvider } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { campaignReport, type CampaignManifest, newCampaign, readCampaignChain, runCampaign } from "./campaign.js";
import { hasBundledBlueprint } from "./contract.js";
import { MarketContract } from "./market.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { decodeVestingDatum } from "./position-health.js";
import { PositionContract, tagAddress } from "./position.js";
import { chainTime, launchSettings, settingsRefFor } from "./settings.js";
import { ensureHolderRegistered, newWallet, signAndSubmit } from "./testing/devnet.js";

// End-to-end campaign test on a local Yaci devnet: one sender creates a
// three-recipient vesting campaign (one transaction per grant), one recipient
// claims, another lists on the market, and the report is checked against the
// chain.
//
// Gated like the other integration tests: INDEXER_URL set + bundled blueprint.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const SETUP_MS = 600_000;
const STEP_MS = 300_000;
const SCHEDULE_MS = 120_000;
const DAY = 86_400_000;
const ADA = 1_000_000n;
const AMOUNTS = [100n * ADA, 50n * ADA, 1n * ADA];
/** The ledger's maximum transaction size on Cardano (protocol parameter). */
const MAX_TX_BYTES = 16_384;

const t0 = Date.now();
const step = (msg: string) => console.log(`[campaign +${Math.round((Date.now() - t0) / 1000)}s] ${msg}`);

type Actor = { address: string; wallet: TxWallet; positions: PositionContract; market: MarketContract };

(canRun ? describe : describe.skip)("Campaign on a Yaci devnet", () => {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  let network: NetworkInput;
  let sender: Actor;
  let recipients: Actor[];
  let manifest: CampaignManifest;
  let lockerHash = "";

  const submit = async (built: BuiltTx, address?: string) => {
    const hash = await signAndSubmit(built);
    await waitForTx(provider, hash, address);
    return hash;
  };

  beforeAll(async () => {
    const ws = await newWallet(provider, "2000");
    const funded = [await newWallet(provider, "100"), await newWallet(provider, "100"), await newWallet(provider)];
    step("wallets funded");
    network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const launch = await launchSettings({
      provider,
      wallet: ws.wallet,
      network,
      applyDelay: 0,
      params: { marketFeeBps: 100, treasury: ws.address },
    });
    await submit(launch.built, ws.address);
    const actor = (w: { wallet: TxWallet; address: string }): Actor => {
      const positions = new PositionContract({ provider, wallet: w.wallet, network });
      const market = new MarketContract({ provider, wallet: w.wallet, network, settings: settingsRefFor(launch.deployment, 0), positions });
      return { ...w, positions, market };
    };
    sender = actor(ws);
    recipients = funded.map(actor);
    lockerHash = deserializeAddress(sender.address).pubKeyHash;
    step(`settings launched; holder ${await ensureHolderRegistered(sender.positions, (b) => submit(b, ws.address))}`);
  }, SETUP_MS);

  it("creates one grant per recipient, each NFT with its recipient, locked by the sender", async () => {
    const start = await chainTime(provider);
    manifest = newCampaign(
      sender.positions,
      recipients.map((r, i) => ({ recipient: r.address, amount: AMOUNTS[i]! })),
      {
        name: "devnet",
        startTime: start,
        endTime: start + SCHEDULE_MS,
        recoveryTime: start + SCHEDULE_MS + 30 * DAY,
        locker: { kind: "key", hash: lockerHash },
      },
    );
    let saved = 0;
    await runCampaign({
      positions: sender.positions,
      manifest,
      submit: (built) => submit(built, sender.address),
      onGrant: () => {
        saved++;
      },
    });
    expect(saved).toBe(3);
    const hashes = new Set(manifest.grants.map((g) => g.txHash));
    expect(hashes.size).toBe(3);
    for (const [i, g] of manifest.grants.entries()) {
      expect(g.sizeBytes).toBeGreaterThan(0);
      expect(g.sizeBytes).toBeLessThan(MAX_TX_BYTES);
      expect(await recipients[i]!.positions.holds(g.position!)).toBe(true);
      const [grant] = await provider.fetchAddressUTxOs(tagAddress(manifest.vestingHash, g.position!, 0));
      const datum = decodeVestingDatum(grant!.output.plutusData!);
      expect(datum.locker).toEqual({ kind: "key", hash: lockerHash });
      expect(datum.vesting[0]!.total).toBe(AMOUNTS[i]);
    }
    step(`created; sizes ${manifest.grants.map((g) => g.sizeBytes).join(", ")} B`);

    // A rerun of a finished campaign submits nothing.
    await runCampaign({
      positions: sender.positions,
      manifest,
      submit: () => Promise.reject(new Error("nothing should be submitted")),
    });

    const r = campaignReport(manifest, await readCampaignChain(provider, manifest), await chainTime(provider));
    expect(r.totals).toMatchObject({ grants: 3, created: 3, allocated: 151n * ADA, claimed: 0n, listed: 0 });
    expect(r.rows.map((x) => x.status)).toEqual(["Healthy", "Healthy", "Healthy"]);
  }, STEP_MS);

  it("reports claims and listings with the same numbers as the chain", async () => {
    await waitUntil(provider, manifest.startTime + SCHEDULE_MS / 2);
    const [r0, r1] = [recipients[0]!, recipients[1]!];
    const [p0, p1] = [manifest.grants[0]!.position!, manifest.grants[1]!.position!];
    await submit(await r0.positions.claim(p0), r0.address);
    const { built } = await r1.market.list(p1, { priceLovelace: 40n * ADA });
    await submit(built, r1.market.address);
    step("claimed and listed");

    const listed = (await sender.market.listings()).map((l) => l.listing.positionName);
    const at = await chainTime(provider);
    const r = campaignReport(manifest, await readCampaignChain(provider, manifest, listed), at);

    // Locked = what the chain holds at each tag address; claimed = what left it.
    for (const [i, g] of manifest.grants.entries()) {
      const utxos = await provider.fetchAddressUTxOs(tagAddress(manifest.vestingHash, g.position!, 0));
      const held = utxos
        .flatMap((u) => u.output.amount)
        .filter((a) => a.unit === "lovelace")
        .reduce((s, a) => s + BigInt(a.quantity), 0n);
      expect(r.rows[i]!.locked).toBe(held);
    }
    expect(r.rows[0]!.claimed).toBe(AMOUNTS[0]! - r.rows[0]!.locked);
    expect(r.rows[0]!.claimed).toBeGreaterThan(0n);
    expect(r.rows[1]!.claimed).toBe(AMOUNTS[1]! - r.rows[1]!.locked);
    expect(r.rows[1]!.claimed).toBeGreaterThan(0n);
    expect(r.rows[2]!.claimed).toBe(0n);
    expect(r.rows.map((x) => x.listed)).toEqual([false, true, false]);
    expect(r.totals).toMatchObject({ created: 3, listed: 1, listedAllocated: AMOUNTS[1] });
    expect(r.totals.claimed).toBe(r.rows[0]!.claimed + r.rows[1]!.claimed);
    expect(r.totals.vested).toBeGreaterThanOrEqual(r.totals.claimed);
    step(`report: vested ${r.totals.vested}, claimed ${r.totals.claimed}, locked ${r.totals.locked}`);
  }, STEP_MS);
});
