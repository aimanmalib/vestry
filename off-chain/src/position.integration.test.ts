import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  MeshWallet,
  type NetworkInput,
  output,
  scriptAddress,
  serializeAddressObj,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";
import {
  deregisterWithdrawalScript,
  type VestingDatum,
  vestingDatumToData,
} from "@contracts-library/meshjs";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { grantHealth } from "./position-health.js";
import { PositionContract } from "./position.js";
import { chainTime } from "./settings.js";

// End-to-end position tests on a local Yaci devnet. Each attack is built
// against the real scripts; the build fails when the scripts reject it (Mesh
// evaluates every script before signing), exactly as the ledger would.
//
//   i1  claiming without the position NFT fails
//   i2  after the NFT moves, the old owner fails and the new owner claims
//   i4  unregistering the global holder fails
//   j3  fake or short grants are flagged by position health, and a grant
//       whose locker is the holder cannot be claimed
//
// Gated like contract.integration.test.ts: runs only with INDEXER_URL set and
// a bundled blueprint. One devnet, one funded wallet pair, one file.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const SETUP_MS = 600_000;
const STEP_MS = 300_000;
const SCHEDULE_MS = 90_000;
const DAY = 86_400_000;
const GRANT_LOVELACE = 100_000_000n;

const t0 = Date.now();
/** Step log, so a timeout in CI shows how far the run got. */
const step = (msg: string) => console.log(`[positions +${Math.round((Date.now() - t0) / 1000)}s] ${msg}`);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signAndSubmit(built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

async function topup(provider: YaciProvider, address: string, ada: string): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await provider.addressTopup(address, ada);
      return;
    } catch (err) {
      lastErr = err;
      await wait(3000);
    }
  }
  throw lastErr;
}

async function newWallet(provider: YaciProvider): Promise<{ wallet: MeshWallet; address: string }> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  await topup(provider, address, "10"); // collateral
  await topup(provider, address, "5000");
  for (let i = 0; (await provider.fetchAddressUTxOs(address)).length < 2; i++) {
    if (i >= 120) throw new Error(`faucet funds for ${address} did not arrive`);
    await wait(1000);
  }
  return { wallet, address };
}

(canRun ? describe : describe.skip)("Positions on a Yaci devnet", () => {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  let network: NetworkInput;
  let a: { wallet: MeshWallet; address: string; positions: PositionContract };
  let b: { wallet: MeshWallet; address: string; positions: PositionContract };
  let name = "";
  let datum: VestingDatum;

  const submit = async (built: BuiltTx, address?: string) =>
    waitForTx(provider, await signAndSubmit(built), address);

  beforeAll(async () => {
    const wa = await newWallet(provider);
    step("wallet A funded");
    const wb = await newWallet(provider);
    step("wallet B funded");
    network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: [],
      },
      provider,
    );
    a = { ...wa, positions: new PositionContract({ provider, wallet: wa.wallet, network }) };
    b = { ...wb, positions: new PositionContract({ provider, wallet: wb.wallet, network }) };

    // Deploy: register the global holder once.
    await submit(await a.positions.registerHolder(), a.address);
    step("holder registered");

    // Create one grant: mint the NFT, lock 100 ADA at the tagged address.
    const start = await chainTime(provider);
    const created = await a.positions.createGrant({
      vesting: [{ policyId: "", assetName: "", total: GRANT_LOVELACE }],
      startTime: start,
      endTime: start + SCHEDULE_MS,
      recoveryTime: start + 30 * DAY,
    });
    await submit(created.built, a.address);
    name = created.name;
    datum = created.datum;
    step(`grant created: ${created.unit}`);
  }, SETUP_MS);

  it("create: the grant is healthy and the owner holds the NFT", async () => {
    const report = await a.positions.health(name);
    expect(report.status).toBe("Healthy");
    expect(report.best?.utxo.output.address).toBe(a.positions.tagAddress(name));
    expect(await a.positions.holds(name)).toBe(true);
  }, STEP_MS);

  it("i4: unregistering the global holder fails", async () => {
    const builder = new TxBuilder({ network, provider });
    await expect(
      builder.build([deregisterWithdrawalScript(a.positions.scripts.holderScript)], {
        payer: a.wallet,
      }),
    ).rejects.toThrow();
  }, STEP_MS);

  it("i1: claiming without the NFT fails; with it, succeeds", async () => {
    expect(await b.positions.holds(name)).toBe(false);
    await expect(b.positions.claim(name)).rejects.toThrow();
    await submit(await a.positions.claim(name), a.address);
    expect((await a.positions.health(name)).status).toBe("Healthy");
  }, STEP_MS);

  it("i2: after the NFT moves, the old owner fails and the new owner claims", async () => {
    const builder = new TxBuilder({ network, provider });
    const transfer = await builder.build(
      [
        output({
          address: b.address,
          value: [
            { unit: "lovelace", quantity: "2000000" },
            { unit: a.positions.unit(name), quantity: "1" },
          ],
        }),
      ],
      { payer: a.wallet },
    );
    await submit(transfer, b.address);
    expect(await b.positions.holds(name)).toBe(true);
    expect(await a.positions.holds(name)).toBe(false);

    await expect(a.positions.claim(name)).rejects.toThrow();
    await submit(await b.positions.claim(name), b.address);
  }, STEP_MS);

  it("j3: fake and short grants are flagged; a holder-locked grant cannot be claimed", async () => {
    const { vestingHash, holderHash } = a.positions.scripts;
    const tag = a.positions.tagAddress(name);
    // Same tag, but a script that is not the library's vesting validator.
    const fakeScriptAddress = serializeAddressObj(scriptAddress(holderHash, name, true), 0);
    const short: VestingDatum = {
      ...datum,
      vesting: [{ policyId: "", assetName: "", total: 1_000_000_000n }],
    };
    const holderLocked: VestingDatum = {
      ...datum,
      locker: { kind: "script", hash: holderHash },
    };
    const builder = new TxBuilder({ network, provider });
    const fakes = await builder.build(
      [
        output({
          address: fakeScriptAddress,
          value: [{ unit: "lovelace", quantity: GRANT_LOVELACE.toString() }],
          datum: { type: "inline", data: vestingDatumToData(datum) },
        }),
        output({
          address: tag,
          value: [{ unit: "lovelace", quantity: "5000000" }],
          datum: { type: "inline", data: vestingDatumToData(short) },
        }),
        output({
          address: tag,
          value: [{ unit: "lovelace", quantity: "5000000" }],
          datum: { type: "inline", data: vestingDatumToData(holderLocked) },
        }),
      ],
      { payer: a.wallet },
    );
    await submit(fakes, a.address);
    const utxos = await provider.fetchUTxOs(fakes.txHash);
    const at = (i: number) => utxos.find((u) => u.input.outputIndex === i)!;
    const ctx = a.positions.healthContext(name, await chainTime(provider));

    expect(grantHealth(at(0), ctx)).toMatchObject({ status: "Unbacked", reasons: ["wrong-script"] });
    expect(grantHealth(at(1), ctx).status).toBe("Underfunded");
    // Also short (5 of 100 ADA): Unbacked wins over Underfunded.
    expect(grantHealth(at(2), ctx)).toMatchObject({
      status: "Unbacked",
      reasons: ["locker-is-holder", "short-value"],
    });
    expect(at(0).output.address).not.toBe(tag);
    expect(vestingHash).not.toBe(holderHash);

    // The real grant still wins: the position stays Healthy.
    expect((await b.positions.health(name)).status).toBe("Healthy");
    // The holder refuses any transaction with a holder-locked grant input.
    await expect(b.positions.claim(name, { grant: at(2) })).rejects.toThrow();
  }, STEP_MS);

  it("close: once every live grant is claimed, the owner burns the NFT", async () => {
    await waitUntil(provider, datum.endTime + 1000);
    // The real grant and j3's short grant (fully vested now) are both live.
    for (let i = 0; i < 3; i++) {
      const report = await b.positions.health(name);
      const live = report.grants.filter((g) => g.status !== "Unbacked");
      if (live.length === 0) break;
      await submit(await b.positions.claim(name, { grant: live[0]!.utxo }), b.address);
    }
    const report = await b.positions.health(name);
    expect(report.grants.map((g) => g.reasons)).toEqual([["locker-is-holder"]]);
    await submit(await b.positions.close(name), b.address);
    expect(await b.positions.holds(name)).toBe(false);
  }, STEP_MS);
});
