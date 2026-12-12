// Check a deployment record against the blueprint, the README and the chain.
//
//   just -f off-chain/Justfile verify-deployment     # check, exit 1 on any mismatch
//   just -f off-chain/Justfile deployment-readme     # rewrite the README table first
//
// Network: CARDANO_NETWORK in ../.env (preprod). The chain is read through
// public Koios (KOIOS_URL overrides it), independently of the wallet setup.
//   1. The script hashes and addresses in ../deployments/<network>.json equal
//      those recomputed from the bundled blueprint and the Settings parameters.
//   2. The README "Preprod deployment" table is the one generated from the
//      record (no "pending").
//   3. Every recorded transaction has at least one confirmation; the Settings
//      NFT sits at the Settings address; the position holder's stake
//      credential is registered.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { serializeRewardAddress } from "@meshsdk/core";

import { deploymentTable, recordFromFile, replaceTableUnder, scriptMismatches } from "../src/deployment.js";
import { koiosUrl } from "../src/node.js";
import { settingsRefFor } from "../src/settings.js";

const HEADING = "## Preprod deployment";
const EXPLORERS: Record<string, string> = {
  preprod: "https://preprod.cardanoscan.io",
  preview: "https://preview.cardanoscan.io",
};

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const network = (process.env.CARDANO_NETWORK ?? "preprod").trim();
if (network !== "preprod" && network !== "preview") {
  console.error(`verify-deployment: CARDANO_NETWORK must be preprod or preview, got ${network}`);
  process.exit(1);
}
const koios = ((process.env.KOIOS_URL ?? "").trim() || koiosUrl(network)).replace(/\/+$/, "");
const explorer = EXPLORERS[network];
const file = `../deployments/${network}.json`;
const readme = "../README.md";

const problems: string[] = [];
const ok = (msg: string) => console.log(`  ok  ${msg}`);
const fail = (msg: string) => {
  problems.push(msg);
  console.log(`  FAIL ${msg}`);
};

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${koios}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Koios ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function main() {
  if (!existsSync(file)) {
    console.error(`verify-deployment: ${file} not found (nothing deployed on ${network})`);
    process.exit(1);
  }
  const record = recordFromFile(JSON.parse(readFileSync(file, "utf-8")));
  const networkId = 0;

  console.log(`blueprint → ${file}`);
  const mismatches = scriptMismatches(record, networkId);
  if (mismatches.length === 0) ok("script hashes and addresses match the blueprint");
  else fail(`recorded values differ from the blueprint: ${mismatches.join(", ")}`);

  console.log(`${file} → README`);
  const table = deploymentTable(record, explorer);
  const current = readFileSync(readme, "utf-8");
  const wanted = replaceTableUnder(current, HEADING, table);
  if (process.argv.includes("--write-readme") && wanted !== current) {
    writeFileSync(readme, wanted);
    console.log("  wrote the README table");
  }
  const now = readFileSync(readme, "utf-8");
  if (now === wanted) ok("README table matches the record");
  else fail("README table differs from the record (run `just -f off-chain/Justfile deployment-readme`)");
  const section = now.slice(now.indexOf(HEADING)).split("\n## ")[0];
  if (/pending/i.test(section)) fail("README deployment section still says pending");

  console.log(`${file} → chain (${koios})`);
  const hashes = Object.values(record.txs);
  const status = await post<{ tx_hash: string; num_confirmations: number | null }[]>("tx_status", { _tx_hashes: hashes });
  for (const [label, hash] of Object.entries(record.txs)) {
    const n = status.find((s) => s.tx_hash === hash)?.num_confirmations ?? 0;
    if (n >= 1) ok(`${label} ${hash} (${n} confirmations)`);
    else fail(`${label} ${hash} is not confirmed`);
  }

  const s = record.scripts!;
  const assets = await post<{ address: string; policy_id: string; asset_name: string | null; quantity: string }[]>(
    "address_assets",
    { _addresses: [s.settingsAddress] },
  );
  const { tokenName } = settingsRefFor(record.settings, networkId);
  if (assets.some((a) => a.policy_id === s.settingsPolicyId && (a.asset_name ?? "") === tokenName))
    ok(`Settings NFT at ${s.settingsAddress}`);
  else fail(`Settings NFT not found at ${s.settingsAddress}`);

  const holderStake = serializeRewardAddress(s.positionHolderHash, true, networkId);
  const accounts = await post<{ stake_address: string; status: string }[]>("account_info", {
    _stake_addresses: [holderStake],
  });
  if (accounts[0]?.status === "registered") ok(`position holder ${holderStake} registered`);
  else fail(`position holder ${holderStake} is not registered`);

  if (problems.length > 0) {
    console.log(`verify-deployment: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log("verify-deployment: all checks passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
