import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, type MeshWallet, type NetworkInput, YaciProvider } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { MarketContract } from "./market.js";
import { resolveNetwork, waitForTx } from "./node.js";
import { PositionContract } from "./position.js";
import type { SettingsRef } from "./contract.js";
import { chainTime, launchSettings, settingsRefFor } from "./settings.js";
import { ensureHolderRegistered, newWallet, signAndSubmit } from "./testing/devnet.js";
import { memberKeyHash, TreasuryContract, type TreasuryInput } from "./treasury.js";

// A 2-of-3 contracts-library Smart Wallet holding a position on a Yaci devnet:
//
//   t1  the treasury is created by two members (the multisig is its admin)
//   t2  it receives a position NFT
//   t3  anyone can claim for it; the vested value lands in the wallet
//   t4  one member alone cannot list it; two can
//   t5  one member cannot cancel the listing (the ledger refuses the
//       multisig); two can, and the NFT goes back into the wallet
//   t6  a buyer takes the relisted position; the price goes to the multisig
//
// Gated like the other devnet tests: needs INDEXER_URL and a bundled blueprint.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const SETUP_MS = 600_000;
const STEP_MS = 300_000;
const SCHEDULE_MS = 600_000;
const DAY = 86_400_000;
const GRANT_LOVELACE = 100_000_000n;
const PRICE = 60_000_000n;
const FEE_BPS = 100;

const t0 = Date.now();
const step = (msg: string) => console.log(`[treasury +${Math.round((Date.now() - t0) / 1000)}s] ${msg}`);

const lovelaceOf = (amount: { unit: string; quantity: string }[]) =>
  BigInt(amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");

(canRun ? describe : describe.skip)("A 2-of-3 treasury holds a position on a Yaci devnet", () => {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  let network: NetworkInput;
  let funder: { wallet: MeshWallet; address: string };
  let buyer: { wallet: MeshWallet; address: string };
  let members: { wallet: MeshWallet; address: string }[];
  let keys: string[];
  let positions: PositionContract;
  let market: MarketContract;
  let settings: SettingsRef;
  let base: TreasuryInput;
  let treasury: TreasuryContract;
  let name = "";

  /** Sign with the payer and `extra` member wallets, submit, wait. */
  const submit = async (built: BuiltTx, extra: MeshWallet[] = [], address?: string) => {
    if (extra.length === 0) return waitForTx(provider, await signAndSubmit(built), address);
    await built.sign({ signers: [funder.wallet, ...extra] });
    await built.submit();
    return waitForTx(provider, built.txHash, address);
  };
  /** The two members whose keys come first (the default signers). */
  const signers = () => keys.slice(0, 2).map((k) => members.find((m) => memberKeyHash(m.address) === k)!.wallet);

  beforeAll(async () => {
    funder = await newWallet(provider, "5000");
    buyer = await newWallet(provider, "1000");
    members = [await newWallet(provider), await newWallet(provider), await newWallet(provider)];
    keys = members.map((m) => memberKeyHash(m.address)).sort();
    step("wallets ready");
    network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const launch = await launchSettings({
      provider,
      wallet: funder.wallet,
      network,
      applyDelay: 0,
      params: { marketFeeBps: FEE_BPS, treasury: buyer.address },
    });
    await submit(launch.built, [], funder.address);
    positions = new PositionContract({ provider, wallet: funder.wallet, network });
    settings = settingsRefFor(launch.deployment, 0);
    market = new MarketContract({ provider, wallet: funder.wallet, network, settings, positions });
    step(`holder ${await ensureHolderRegistered(positions, (built) => submit(built, [], funder.address))}`);

    const start = await chainTime(provider);
    const created = await positions.createGrant({
      vesting: [{ policyId: "", assetName: "", total: GRANT_LOVELACE }],
      startTime: start,
      endTime: start + SCHEDULE_MS,
      recoveryTime: start + SCHEDULE_MS + 30 * DAY,
    });
    await submit(created.built, [], funder.address);
    name = created.name;
    base = { provider, payer: funder.wallet, network, networkId: 0, positions, market };
    step(`grant created: ${created.unit}`);
  }, SETUP_MS);

  it("t1: two members create the treasury; the multisig is registered first", async () => {
    await submit(await TreasuryContract.register(base, keys), [], funder.address);
    const { built, record } = await TreasuryContract.create(base, keys);
    await submit(built, signers(), funder.address);
    treasury = new TreasuryContract({ ...base, record });
    const wallet = await treasury.walletUtxo();
    expect(wallet.output.address).toBe(treasury.address);
    expect(record.threshold).toBe(2);
    expect(record.members).toEqual(keys);
    step(`treasury ${treasury.address}`);
  }, STEP_MS);

  it("t2: the treasury receives the position NFT", async () => {
    expect(await treasury.holds(name)).toBe(false);
    await submit(await treasury.deposit(name), [], treasury.address);
    expect(await treasury.holds(name)).toBe(true);
    expect(await positions.holds(name)).toBe(false);
  }, STEP_MS);

  it("t3: anyone can claim for the treasury; the vested value lands in the wallet", async () => {
    const before = lovelaceOf((await treasury.walletUtxo()).output.amount);
    // The buyer pays the fee: no member signs a claim.
    const outsider = new TreasuryContract({ ...base, payer: buyer.wallet, record: treasury.record });
    const { built, claimed } = await outsider.claim(name);
    const hash = await signAndSubmit(built);
    await waitForTx(provider, hash, treasury.address);
    const after = lovelaceOf((await treasury.walletUtxo()).output.amount);
    expect(lovelaceOf(claimed)).toBeGreaterThan(0n);
    expect(after - before).toBe(lovelaceOf(claimed));
    expect(await treasury.holds(name)).toBe(true);
    step(`claimed ${lovelaceOf(claimed)} lovelace into the treasury`);
  }, STEP_MS);

  it("t4: one member alone cannot list the position; two can", async () => {
    await expect(
      treasury.list(name, { priceLovelace: PRICE, maxFeeBps: FEE_BPS, signers: keys.slice(0, 1) }),
    ).rejects.toThrow();
    const { built, listing } = await treasury.list(name, { priceLovelace: PRICE, maxFeeBps: FEE_BPS });
    await submit(built, signers(), market.address);
    expect(listing.sellerPayout).toBe(treasury.scripts.multisigAddress);
    expect(await market.listingOf(name)).toBeDefined();
    expect(await treasury.holds(name)).toBe(false);
  }, STEP_MS);

  it("t5: two members cancel the listing; the NFT goes back into the wallet", async () => {
    const open = (await market.listingOf(name))!;
    // One member's signature leaves the multisig unsatisfied.
    const alone = await treasury.cancel(open, keys.slice(0, 1));
    await alone.sign({ signers: [funder.wallet, signers()[0]!] });
    await expect(alone.submit()).rejects.toThrow();
    await submit(await treasury.cancel(open), signers(), treasury.address);
    expect(await market.listingOf(name)).toBeUndefined();
    expect(await treasury.holds(name)).toBe(true);
  }, STEP_MS);

  it("t6: a buyer takes the relisted position; the price goes to the multisig", async () => {
    const { built } = await treasury.list(name, { priceLovelace: PRICE, maxFeeBps: FEE_BPS });
    await submit(built, signers(), market.address);
    const open = (await market.listingOf(name))!;
    const buy = await new MarketContract({ provider, wallet: buyer.wallet, network, settings, positions }).buy(open);
    const hash = await signAndSubmit(buy);
    await waitForTx(provider, hash, buyer.address);
    const paid = (await provider.fetchUTxOs(hash))
      .filter((u) => u.output.address === treasury.scripts.multisigAddress)
      .reduce((s, u) => s + lovelaceOf(u.output.amount), 0n);
    expect(paid).toBe(PRICE - (PRICE * BigInt(FEE_BPS)) / 10_000n);
    expect(await new PositionContract({ provider, wallet: buyer.wallet, network }).holds(name)).toBe(true);
  }, STEP_MS);
});

