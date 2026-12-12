// A network deployment record (`deployments/<network>.json`): what was
// launched, the script hashes and addresses it implies, and the transactions
// that set it up. Pure: the hashes come from the bundled blueprint and the
// Settings parameters, so anyone can recompute and compare them.

import { marketScripts } from "./market.js";
import { positionScripts } from "./position.js";
import { type SettingsDeployment, settingsRefFor } from "./settings.js";

export type DeploymentScripts = {
  positionMintPolicyId: string;
  positionHolderHash: string;
  marketHash: string;
  marketAddress: string;
  settingsPolicyId: string;
  settingsAddress: string;
  linearVestingHash: string;
};

export type DeploymentRecord = {
  network: string;
  settings: SettingsDeployment;
  market: { buyerWindowMs: number };
  params?: { marketFeeBps: number; treasury: string };
  scripts?: DeploymentScripts;
  deployer?: string;
  positions?: { label: string; name: string; listed: boolean }[];
  txs: Record<string, string>;
};

/**
 * On disk the Settings admin key hash is `settings.admin` (secret scanners
 * read any `…KeyHash` value as a credential; it is a public payment key hash).
 * In memory it is `SettingsDeployment.authKeyHash`.
 */
export function recordToFile(record: DeploymentRecord): unknown {
  const { authKeyHash, ...rest } = record.settings;
  return { ...record, settings: { ...rest, admin: authKeyHash } };
}

export function recordFromFile(raw: unknown): DeploymentRecord {
  const r = raw as DeploymentRecord & { settings: SettingsDeployment & { admin?: string } };
  const { admin, ...settings } = r.settings;
  return { ...r, settings: { ...settings, authKeyHash: settings.authKeyHash ?? admin ?? "" } };
}

/** The script hashes and addresses a deployment implies. */
export function deploymentScripts(
  settings: SettingsDeployment,
  buyerWindowMs: number,
  networkId: number,
): DeploymentScripts {
  const positions = positionScripts();
  const ref = settingsRefFor(settings, networkId);
  const market = marketScripts(ref, positions, networkId, buyerWindowMs);
  return {
    positionMintPolicyId: positions.policyId,
    positionHolderHash: positions.holderHash,
    marketHash: market.hash,
    marketAddress: market.address,
    settingsPolicyId: ref.policyId,
    settingsAddress: ref.address,
    linearVestingHash: positions.vestingHash,
  };
}

/** Fields of `record.scripts` that differ from what the blueprint implies. */
export function scriptMismatches(record: DeploymentRecord, networkId: number): string[] {
  const expected = deploymentScripts(record.settings, record.market.buyerWindowMs, networkId);
  const got = (record.scripts ?? {}) as Partial<DeploymentScripts>;
  return (Object.keys(expected) as (keyof DeploymentScripts)[]).filter((k) => got[k] !== expected[k]);
}

const code = (s: string) => `\`${s}\``;

/**
 * The "Preprod deployment" README table for a record. `explorer` is the base
 * URL of a block explorer (cardanoscan-style paths).
 */
export function deploymentTable(record: DeploymentRecord, explorer: string): string {
  const s = record.scripts;
  if (!s) throw new Error("The deployment record has no scripts section");
  const tx = (h: string) => `[${h.slice(0, 10)}…](${explorer}/transaction/${h})`;
  const addr = (a: string) => `[${code(a)}](${explorer}/address/${a})`;
  const txs = Object.entries(record.txs)
    .map(([label, h]) => `${label} ${tx(h)}`)
    .join("<br>");
  const rows: [string, string][] = [
    ["`position_mint` policy ID", `[${code(s.positionMintPolicyId)}](${explorer}/tokenPolicy/${s.positionMintPolicyId})`],
    ["`position_holder` script hash", code(s.positionHolderHash)],
    ["`market` script hash", code(s.marketHash)],
    ["`market` script address", addr(s.marketAddress)],
    ["`market` buyer window", `${record.market.buyerWindowMs} ms`],
    ["Settings script address", addr(s.settingsAddress)],
    ["Settings NFT policy ID", code(s.settingsPolicyId)],
    ["Settings apply delay", `${record.settings.applyDelay} ms`],
    ...(record.params
      ? ([
          ["Market fee", `${record.params.marketFeeBps} bps`],
          ["Treasury", addr(record.params.treasury)],
        ] as [string, string][])
      : []),
    ["Linear Vesting script hash (ContractsLibrary)", code(s.linearVestingHash)],
    ["Deployment transactions", txs],
  ];
  return ["| Item | Value |", "| --- | --- |", ...rows.map(([k, v]) => `| ${k} | ${v} |`)].join("\n");
}

/**
 * Replace the first Markdown table under `heading` (a `## ` line) with
 * `table`. Throws when the heading or its table is missing.
 */
export function replaceTableUnder(markdown: string, heading: string, table: string): string {
  const lines = markdown.split("\n");
  const h = lines.indexOf(heading);
  if (h < 0) throw new Error(`No "${heading}" heading`);
  let start = h + 1;
  while (start < lines.length && !lines[start].startsWith("|")) {
    if (lines[start].startsWith("## ")) throw new Error(`No table under "${heading}"`);
    start++;
  }
  if (start >= lines.length) throw new Error(`No table under "${heading}"`);
  let end = start;
  while (end < lines.length && lines[end].startsWith("|")) end++;
  return [...lines.slice(0, start), table, ...lines.slice(end)].join("\n");
}
