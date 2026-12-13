import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { type BuiltTx, MeshWallet } from "@meshsdk/core";

import { type MarketContract } from "./market.js";
import { createWalletFromEnv, resolveNetwork, type VestryEnv, waitForTx } from "./node.js";
import { type PositionContract } from "./position.js";
import {
  memberKeyHash,
  TREASURY_THRESHOLD,
  TreasuryContract,
  type TreasuryInput,
  type TreasuryRecord,
} from "./treasury.js";

// `treasury <action>`: a 2-of-3 Smart Wallet that holds positions.
//
// Members are accounts 1, 2 and 3 of the wallet's own mnemonic (account 0
// pays fees), so a test deployment needs no extra secret. The record (seeds,
// members, addresses, tx hashes) is saved to ../deployments/<network>-treasury.json.

/** Mnemonic accounts that are the treasury's members. */
export const MEMBER_ACCOUNTS = [1, 2, 3];

type TreasuryFile = TreasuryRecord & {
  network: string;
  addresses: { wallet: string; multisig: string; config: string };
  txs: Record<string, string>;
};

const fileFor = (network: string) => `../deployments/${network}-treasury.json`;

function readFile(path: string): Partial<TreasuryFile> | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as Partial<TreasuryFile>) : null;
}

function writeFile(path: string, data: Partial<TreasuryFile>): void {
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

export type TreasuryContext = {
  env: VestryEnv;
  positions: PositionContract;
  market: MarketContract;
  positionArg: (arg: string | undefined) => string;
};

export async function treasuryCommand(ctx: TreasuryContext, args: string[]): Promise<void> {
  const [action, ...rest] = args;
  const { env, positions, market } = ctx;
  const { wallet: payer, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const members = await Promise.all(
    MEMBER_ACCOUNTS.map(async (accountIndex) => {
      const w = new MeshWallet({
        networkId: env.networkId,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words: env.mnemonic },
        accountIndex,
      });
      await w.init();
      return { wallet: w, keyHash: memberKeyHash(await w.getChangeAddress()) };
    }),
  );
  const keys = members.map((m) => m.keyHash).sort();
  const path = fileFor(env.provider.kind === "yaci" ? "devnet" : env.network);
  const saved = readFile(path) ?? {};
  const txs = { ...(saved.txs ?? {}) };
  const input: TreasuryInput = { provider, payer, network, networkId: env.networkId, positions, market };
  const payerAddress = await payer.getChangeAddress();

  /** Sign with the payer and the first `threshold` members (when `members`), submit, record. */
  const send = async (label: string, built: BuiltTx, withMembers: boolean, waitAt = payerAddress) => {
    const signers = withMembers
      ? [payer, ...keys.slice(0, TREASURY_THRESHOLD).map((k) => members.find((m) => m.keyHash === k)!.wallet)]
      : [payer];
    await built.sign({ signers });
    await built.submit();
    // Saved before the wait: a slow indexer must not lose a submitted hash.
    txs[label] = built.txHash;
    writeFile(path, { ...readFile(path), txs });
    console.log(`${label}: ${built.txHash}`);
    await waitForTx(provider, built.txHash, waitAt);
    return built.txHash;
  };
  const record = (): TreasuryRecord => {
    if (saved.walletSeed === undefined || saved.configSeed === undefined) {
      throw new Error(`No treasury yet (${path}). Create one: treasury create`);
    }
    return saved as TreasuryRecord;
  };
  const save = (r: TreasuryRecord) => {
    const t = new TreasuryContract({ ...input, record: r });
    writeFile(path, {
      network: env.network,
      ...r,
      addresses: { wallet: t.address, multisig: t.scripts.multisigAddress, config: t.scripts.configAddress },
      txs,
    });
  };

  switch (action) {
    case "create": {
      if (saved.walletSeed !== undefined) throw new Error(`A treasury already exists (${path})`);
      if (txs.register === undefined) {
        writeFile(path, { network: env.network, txs });
        await send("register", await TreasuryContract.register(input, keys), false);
      }
      const { built, record: r } = await TreasuryContract.create(input, keys);
      await send("create", built, true);
      save(r);
      console.log(`Treasury ${new TreasuryContract({ ...input, record: r }).address} (2 of 3), saved to ${path}.`);
      break;
    }
    case "deposit": {
      const t = new TreasuryContract({ ...input, record: record() });
      const name = ctx.positionArg(rest[0]);
      await send(`deposit-${name.slice(0, 8)}`, await t.deposit(name), false, t.address);
      save(t.record);
      break;
    }
    case "claim": {
      const t = new TreasuryContract({ ...input, record: record() });
      const name = ctx.positionArg(rest[0]);
      const { built, claimed } = await t.claim(name);
      await send(`claim-${name.slice(0, 8)}`, built, false, t.address);
      console.log(`  into the treasury: ${claimed.map((a) => `${a.quantity} ${a.unit}`).join(", ")}`);
      save(t.record);
      break;
    }
    case "list": {
      const t = new TreasuryContract({ ...input, record: record() });
      const name = ctx.positionArg(rest[0]);
      const price = BigInt(rest[1] ?? "0");
      if (price <= 0n) throw new Error("usage: treasury list <position> <priceLovelace>");
      const { marketFeeBps } = await market.currentParams();
      const { built } = await t.list(name, { priceLovelace: price, maxFeeBps: marketFeeBps });
      await send(`list-${name.slice(0, 8)}`, built, true, market.address);
      console.log(`  proceeds go to the multisig ${t.scripts.multisigAddress}`);
      save(t.record);
      break;
    }
    case "cancel": {
      const t = new TreasuryContract({ ...input, record: record() });
      const name = ctx.positionArg(rest[0]);
      const open = await market.listingOf(name);
      if (open === undefined) throw new Error(`Position ${name} is not listed`);
      await send(`cancel-${name.slice(0, 8)}`, await t.cancel(open), true, t.address);
      save(t.record);
      break;
    }
    case undefined:
    case "show": {
      const t = new TreasuryContract({ ...input, record: record() });
      const wallet = await t.walletUtxo();
      console.log(`Treasury ${t.address}: ${t.record.threshold} of ${t.record.members.length}`);
      console.log(`  members: ${t.record.members.join(", ")}`);
      console.log(`  holds: ${wallet.output.amount.map((a) => `${a.quantity} ${a.unit}`).join(", ")}`);
      console.log(`  sale proceeds go to: ${t.scripts.multisigAddress}`);
      break;
    }
    default:
      throw new Error("usage: treasury create | deposit <position> | claim <position> | list <position> <price> | cancel <position> | show");
  }
}
