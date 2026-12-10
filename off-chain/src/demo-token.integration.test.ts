import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, type NetworkInput, YaciProvider } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { buildDemoMint, demoTokenAsset, walletPaymentKeyHash } from "./demo-token.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { PositionContract } from "./position.js";
import { chainTime } from "./settings.js";
import { ensureHolderRegistered, newWallet, signAndSubmit } from "./testing/devnet.js";

// Demo token on a Yaci devnet: a wallet mints its own tVEST, vests it in a
// position grant, and claims it back through the position NFT. Another wallet
// cannot mint under that wallet's policy. Gated like the other devnet tests:
// runs only with INDEXER_URL set and a bundled blueprint.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const SETUP_MS = 600_000;
const STEP_MS = 300_000;
const SCHEDULE_MS = 60_000;
const DAY = 86_400_000;
const MINTED = 1_000_000n;
const VESTED = 600_000n;

const t0 = Date.now();
const step = (msg: string) => console.log(`[demo-token +${Math.round((Date.now() - t0) / 1000)}s] ${msg}`);

(canRun ? describe : describe.skip)("Demo token on a Yaci devnet", () => {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  let network: NetworkInput;
  let a: Awaited<ReturnType<typeof newWallet>> & { positions: PositionContract; keyHash: string };
  let b: Awaited<ReturnType<typeof newWallet>>;
  let unit = "";

  const submit = async (built: BuiltTx, address?: string) =>
    waitForTx(provider, await signAndSubmit(built), address);
  const balance = async (address: string, u: string) =>
    (await provider.fetchAddressUTxOs(address)).reduce(
      (sum, utxo) => sum + BigInt(utxo.output.amount.find((x) => x.unit === u)?.quantity ?? "0"),
      0n,
    );

  beforeAll(async () => {
    const wa = await newWallet(provider, "1000");
    b = await newWallet(provider, "100");
    step("wallets funded");
    network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    a = {
      ...wa,
      positions: new PositionContract({ provider, wallet: wa.wallet, network }),
      keyHash: await walletPaymentKeyHash(wa.wallet),
    };
    step(`holder ${await ensureHolderRegistered(a.positions, (built) => submit(built, a.address))}`);
  }, SETUP_MS);

  it("a wallet mints its own demo tokens", async () => {
    const minted = await buildDemoMint({ provider, network, wallet: a.wallet, amount: MINTED });
    await submit(minted.built, a.address);
    unit = minted.unit;
    expect(await balance(a.address, unit)).toBe(MINTED);
    step(`minted ${MINTED} ${unit}`);
  }, STEP_MS);

  it("another wallet cannot mint under that policy", async () => {
    const forged = await buildDemoMint({ provider, network, wallet: b.wallet, amount: 1n, keyHash: a.keyHash }).catch(
      (err: unknown) => err,
    );
    if (forged instanceof Error) return; // refused at build time
    await expect(signAndSubmit(forged.built)).rejects.toThrow();
  }, STEP_MS);

  it("demo tokens vest in a position grant and are claimed through the NFT", async () => {
    const start = await chainTime(provider);
    const created = await a.positions.createGrant({
      vesting: [demoTokenAsset(a.keyHash, VESTED)],
      startTime: start,
      endTime: start + SCHEDULE_MS,
      recoveryTime: start + 30 * DAY,
    });
    await submit(created.built, a.address);
    expect((await a.positions.health(created.name)).status).toBe("Healthy");
    expect(await balance(a.address, unit)).toBe(MINTED - VESTED);
    step(`grant ${created.name} vests ${VESTED} demo tokens`);

    await waitUntil(provider, created.datum.endTime + 1000);
    await submit(await a.positions.claim(created.name), a.address);
    expect(await balance(a.address, unit)).toBe(MINTED);
    step("claimed every demo token");
  }, STEP_MS);
});
