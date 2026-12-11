import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  type NetworkInput,
  output,
  scriptAddress,
  serializeAddressObj,
  spend,
  TxBuilder,
  type TxWallet,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import { cancelParts, type VestingDatum, vestingDatumToData } from "@contracts-library/meshjs";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { buyRedeemer, type ListingUtxo, MarketContract } from "./market.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { PositionContract } from "./position.js";
import { chainTime, launchSettings, ProtocolSettings, type Params } from "./settings.js";
import { ensureHolderRegistered, newWallet, signAndSubmit } from "./testing/devnet.js";

// End-to-end market tests on a local Yaci devnet. Attacks are built against
// the real scripts; Mesh evaluates every script before signing, so a build
// that throws is a transaction the ledger would reject.
//
//   buy  list (claiming what has vested), buy: seller and treasury paid
//   i5   one payment cannot settle two listings
//   i6   a fee raised after listing is capped at the listing's max_fee_bps
//   i7   paused: buy fails; cancel and claim still work
//   i9   buying against no backing, short backing, a grant whose recovery is
//        inside the buyer window, or a cancelled grant fails
//
// Gated like position.integration.test.ts: INDEXER_URL set + bundled blueprint.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const SETUP_MS = 900_000;
const STEP_MS = 300_000;
/** Each Settings change waits out the proposal window (PROPOSE_TTL_MS) first. */
const SETTINGS_STEP_MS = 900_000;
const DAY = 86_400_000;
const ADA = 1_000_000n;
const GRANT = 100n * ADA;
const PRICE = 300n * ADA;
const FEE_BPS = 100;

const t0 = Date.now();
const step = (msg: string) => console.log(`[market +${Math.round((Date.now() - t0) / 1000)}s] ${msg}`);

type Actor = { address: string; positions: PositionContract; market: MarketContract; wallet: TxWallet };

/** Lovelace that tx `txHash` pays to `address`. */
async function paidTo(provider: YaciProvider, txHash: string, address: string): Promise<bigint> {
  const utxos = await provider.fetchUTxOs(txHash);
  return utxos
    .filter((u) => u.output.address === address)
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit === "lovelace")
    .reduce((s, a) => s + BigInt(a.quantity), 0n);
}

(canRun ? describe : describe.skip)("Market on a Yaci devnet", () => {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  let network: NetworkInput;
  let settings: ProtocolSettings;
  let treasury: string;
  let seller: Actor;
  let buyer: Actor;
  const grants: { name: string; datum: VestingDatum }[] = [];

  const submit = async (built: BuiltTx, address?: string) => {
    const hash = await signAndSubmit(built);
    await waitForTx(provider, hash, address);
    return hash;
  };

  const setParams = async (changes: Partial<Params>) => {
    const proposal = await settings.propose(changes);
    await submit(proposal.built);
    await waitUntil(provider, proposal.applyAfter);
    await submit(await settings.apply());
    expect((await settings.read()).params).toMatchObject(changes);
  };

  const grant = async (endMs: number, recoveryMs = 30 * DAY) => {
    const start = await chainTime(provider);
    const created = await seller.positions.createGrant({
      vesting: [{ policyId: "", assetName: "", total: GRANT }],
      startTime: start,
      endTime: start + endMs,
      recoveryTime: start + endMs + recoveryMs,
    });
    await submit(created.built, seller.address);
    grants.push({ name: created.name, datum: created.datum });
    return created.name;
  };

  const list = async (name: string, maxFeeBps?: number): Promise<ListingUtxo> => {
    const { built } = await seller.market.list(name, { priceLovelace: PRICE, maxFeeBps });
    await submit(built, seller.market.address);
    const found = await seller.market.listingOf(name);
    expect(found, `listing of ${name}`).toBeDefined();
    return found!;
  };

  beforeAll(async () => {
    const ws = await newWallet(provider, "5000");
    const wb = await newWallet(provider, "5000");
    treasury = (await newWallet(provider)).address;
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
      params: { marketFeeBps: FEE_BPS, treasury },
    });
    await submit(launch.built, ws.address);
    settings = new ProtocolSettings({ provider, wallet: ws.wallet, network, deployment: launch.deployment });
    step("settings launched");

    const actor = (w: typeof ws): Actor => {
      const positions = new PositionContract({ provider, wallet: w.wallet, network });
      const market = new MarketContract({ provider, wallet: w.wallet, network, settings: settings.ref, positions });
      return { address: w.address, positions, market, wallet: w.wallet };
    };
    seller = actor(ws);
    buyer = actor(wb);
    step(`holder ${await ensureHolderRegistered(seller.positions, (b) => submit(b, ws.address))}`);
  }, SETUP_MS);

  it("buy: listing claims what has vested; the buyer pays seller and treasury and gets the NFT", async () => {
    const name = await grant(120_000);
    const listing = await list(name);
    expect(listing.listing.maxFeeBps).toBe(FEE_BPS);
    // The listing claimed the vested part: the backing is what is still locked.
    const backing = listing.listing.minBacking[0]!.quantity;
    expect(backing).toBeGreaterThan(0n);
    expect(backing).toBeLessThan(GRANT);
    expect((await seller.positions.health(name)).status).toBe("Healthy");

    const hash = await submit(await buyer.market.buy(listing), buyer.address);
    expect(await paidTo(provider, hash, seller.address)).toBeGreaterThanOrEqual(PRICE - PRICE / 100n);
    expect(await paidTo(provider, hash, treasury)).toBe(PRICE / 100n);
    expect(await buyer.positions.holds(name)).toBe(true);
    expect(await seller.market.listingOf(name)).toBeUndefined();
    // The new owner claims through the holder.
    await submit(await buyer.positions.claim(name), buyer.address);
    step("buy done");
  }, STEP_MS);

  it("i5: one payment cannot settle two listings", async () => {
    const [n1, n2] = [await grant(10 * DAY), await grant(10 * DAY)];
    const [l1, l2] = [await list(n1), await list(n2)];
    const builder = new TxBuilder({ network, provider });
    const parts = await buyer.market.buyParts(l1);
    parts.push(spend.plutus({ utxo: l2.utxo, script: buyer.market.scripts.script, redeemer: { data: buyRedeemer() } }));
    await expect(builder.build(parts, { payer: buyer.wallet })).rejects.toThrow();
    // Each listing on its own is still buyable: only the double use failed.
    expect(await seller.market.listingOf(n1)).toBeDefined();
    expect(await seller.market.listingOf(n2)).toBeDefined();
    step("i5 done");
  }, STEP_MS);

  it("i6: after the admin raises the fee, an existing listing pays at most its max_fee_bps", async () => {
    const name = grants[1]!.name;
    const listing = (await seller.market.listingOf(name))!;
    await setParams({ marketFeeBps: 300 });
    const hash = await submit(await buyer.market.buy(listing), buyer.address);
    // 1% (the listing's cap), not the new 3%.
    expect(await paidTo(provider, hash, treasury)).toBe(PRICE / 100n);
    expect(await paidTo(provider, hash, seller.address)).toBeGreaterThanOrEqual(PRICE - PRICE / 100n);
    // Paying the treasury less than the capped fee fails.
    const fresh = await list(await grant(10 * DAY), 300);
    expect(fresh.listing.maxFeeBps).toBe(300);
    const builder = new TxBuilder({ network, provider });
    const parts = (await buyer.market.buyParts(fresh)).filter((p) => (p as { label?: string }).label !== "treasury");
    await expect(builder.build(parts, { payer: buyer.wallet })).rejects.toThrow();
    step("i6 done");
  }, SETTINGS_STEP_MS);

  it("i7: while paused, buy fails but cancel and claim work", async () => {
    const name = grants[2]!.name; // listed in i5, still unsold
    const listing = (await seller.market.listingOf(name))!;
    await setParams({ paused: true });
    await expect(buyer.market.buy(listing)).rejects.toThrow();
    await submit(await seller.market.cancel(listing), seller.address);
    expect(await seller.positions.holds(name)).toBe(true);
    await submit(await seller.positions.claim(name), seller.address);
    await setParams({ paused: false });
    step("i7 done");
  }, SETTINGS_STEP_MS);

  it("i9: buying against no backing, short backing or a cancelled grant fails", async () => {
    const name = grants[3]!.name; // the listing from i6 (max fee 300)
    const listing = (await seller.market.listingOf(name))!;
    const { holderHash } = seller.positions.scripts;
    const datum = grants[3]!.datum;
    const builder = new TxBuilder({ network, provider });
    // A copy of the grant datum at a script that is not the vesting validator,
    // and a short grant at the real tag address.
    const fakes = await builder.build(
      [
        output({
          address: serializeAddressObj(scriptAddress(holderHash, name, true), 0),
          value: [{ unit: "lovelace", quantity: GRANT.toString() }],
          datum: { type: "inline", data: vestingDatumToData(datum) },
        }),
        output({
          address: seller.positions.tagAddress(name),
          value: [{ unit: "lovelace", quantity: (5n * ADA).toString() }],
          datum: { type: "inline", data: vestingDatumToData(datum) },
        }),
      ],
      { payer: seller.wallet },
    );
    const fakeHash = await submit(fakes, seller.address);
    const fakeUtxos = await provider.fetchUTxOs(fakeHash);
    const at = (i: number): UTxO => fakeUtxos.find((u) => u.input.outputIndex === i)!;

    // Off-chain the builder refuses them; forced, the market script does.
    await expect(buyer.market.buy(listing, { grant: at(0) })).rejects.toThrow(/Unbacked/);
    await expect(buyer.market.buy(listing, { grant: at(0), force: true })).rejects.toThrow();
    await expect(buyer.market.buy(listing, { grant: at(1), force: true })).rejects.toThrow();

    // A grant the locker cancels after recovery_time leaves its NFT unbacked.
    const short = new MarketContract({
      provider,
      wallet: seller.wallet,
      network,
      settings: settings.ref,
      positions: seller.positions,
      recoveryWarningMs: 0,
    });
    const doomed = await grant(60_000, 30_000);
    const { built } = await short.list(doomed, { priceLovelace: PRICE });
    await submit(built, short.address);
    const doomedListing = (await short.listingOf(doomed))!;
    // Its recovery is 30 s after its end: inside the 7-day buyer window. The
    // builder refuses it; forced, the market script does.
    await expect(buyer.market.buy(doomedListing)).rejects.toThrow(/RecoverySoon/);
    await expect(buyer.market.buy(doomedListing, { force: true })).rejects.toThrow();
    const backing = (await seller.positions.health(doomed)).best!;
    const recoveryTime = backing.datum!.recoveryTime;
    await waitUntil(provider, recoveryTime + 1000);
    const cancel = await builder.build(
      cancelParts({ vestingUtxo: backing.utxo, datum: backing.datum!, validFrom: await chainTime(provider) }),
      { payer: seller.wallet },
    );
    await submit(cancel, seller.address);
    expect((await seller.positions.health(doomed)).status).toBe("Unbacked");
    await expect(buyer.market.buy(doomedListing)).rejects.toThrow(/Unbacked/);
    await expect(
      buyer.market.buy(doomedListing, { grant: backing.utxo, force: true }).then((b) => signAndSubmit(b)),
    ).rejects.toThrow();
    // The seller can still take the listing back.
    await submit(await seller.market.cancel(doomedListing), seller.address);
    step("i9 done");
  }, STEP_MS);
});
