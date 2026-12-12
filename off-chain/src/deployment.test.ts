import { describe, expect, it } from "vitest";

import {
  type DeploymentRecord,
  deploymentScripts,
  deploymentTable,
  recordFromFile,
  recordToFile,
  replaceTableUnder,
  scriptMismatches,
} from "./deployment.js";

const SETTINGS = {
  seedUtxo: { txHash: "11".repeat(32), outputIndex: 0 },
  authKeyHash: "22".repeat(28),
  applyDelay: 600_000,
};
const WINDOW = 604_800_000;

function record(): DeploymentRecord {
  return {
    network: "preprod",
    settings: SETTINGS,
    market: { buyerWindowMs: WINDOW },
    params: { marketFeeBps: 100, treasury: "addr_test1treasury" },
    scripts: deploymentScripts(SETTINGS, WINDOW, 0),
    txs: { settings: "ab".repeat(32) },
  };
}

describe("deployment record", () => {
  it("derives hashes and testnet addresses from the blueprint", () => {
    const s = deploymentScripts(SETTINGS, WINDOW, 0);
    for (const h of [s.positionMintPolicyId, s.positionHolderHash, s.marketHash, s.settingsPolicyId, s.linearVestingHash])
      expect(h).toMatch(/^[0-9a-f]{56}$/);
    expect(s.marketAddress).toMatch(/^addr_test1/);
    expect(s.settingsAddress).toMatch(/^addr_test1/);
  });

  it("binds the market to its buyer window and Settings", () => {
    const base = deploymentScripts(SETTINGS, WINDOW, 0);
    expect(deploymentScripts(SETTINGS, WINDOW + 1, 0).marketHash).not.toBe(base.marketHash);
    const other = { ...SETTINGS, seedUtxo: { ...SETTINGS.seedUtxo, outputIndex: 1 } };
    expect(deploymentScripts(other, WINDOW, 0).marketHash).not.toBe(base.marketHash);
    expect(deploymentScripts(other, WINDOW, 0).positionMintPolicyId).toBe(base.positionMintPolicyId);
  });

  it("reports recorded hashes that differ from the blueprint", () => {
    expect(scriptMismatches(record(), 0)).toEqual([]);
    const r = record();
    r.scripts = { ...r.scripts!, marketHash: "00".repeat(28) };
    expect(scriptMismatches(r, 0)).toEqual(["marketHash"]);
    expect(scriptMismatches({ ...record(), scripts: undefined }, 0)).toHaveLength(7);
  });

  it("renders every hash and tx into the README table", () => {
    const r = record();
    const table = deploymentTable(r, "https://preprod.cardanoscan.io");
    for (const v of Object.values(r.scripts!)) expect(table).toContain(v);
    expect(table).toContain("https://preprod.cardanoscan.io/transaction/" + "ab".repeat(32));
    expect(table).not.toMatch(/pending/);
  });
});

describe("replaceTableUnder", () => {
  const md = ["# T", "", "## Preprod deployment", "", "| a | b |", "| - | - |", "| x | pending |", "", "after", "## Next", "| keep |"].join("\n");

  it("swaps only the first table under the heading", () => {
    const out = replaceTableUnder(md, "## Preprod deployment", "| new |");
    expect(out).toBe(["# T", "", "## Preprod deployment", "", "| new |", "", "after", "## Next", "| keep |"].join("\n"));
  });

  it("refuses a missing heading or table", () => {
    expect(() => replaceTableUnder(md, "## Nope", "|")).toThrow(/heading/);
    expect(() => replaceTableUnder("## A\ntext\n## B\n| t |", "## A", "|")).toThrow(/table/);
  });
});

describe("record file", () => {
  it("stores the Settings key hash as settings.admin and reads both names", () => {
    const r = record();
    const file = recordToFile(r) as { settings: Record<string, unknown> };
    expect(file.settings.admin).toBe(SETTINGS.authKeyHash);
    expect(JSON.stringify(file)).not.toMatch(/KeyHash/);
    expect(recordFromFile(JSON.parse(JSON.stringify(file)))).toEqual(r);
    expect(recordFromFile(r).settings.authKeyHash).toBe(SETTINGS.authKeyHash);
  });
});
