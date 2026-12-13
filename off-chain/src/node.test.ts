import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import { koiosUrl, loadDeployment, loadEnv, recordFileFor } from "./node.js";

const KEYS = ["CARDANO_NETWORK", "MNEMONIC", "INDEXER_URL", "YACI_ADMIN_URL", "DEMETER_API_KEY", "KOIOS_URL"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

function withEnv(vars: Record<string, string>) {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, { MNEMONIC: "a b c", ...vars });
  return loadEnv([]);
}

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("loadEnv provider choice", () => {
  it("uses a local devnet when INDEXER_URL is set", () => {
    const r = withEnv({ CARDANO_NETWORK: "preprod", INDEXER_URL: "http://localhost:8080/api/v1/", DEMETER_API_KEY: "k" });
    expect(r.ok && r.env.provider.kind).toBe("yaci");
  });

  it("uses Demeter when a key is set", () => {
    const r = withEnv({ CARDANO_NETWORK: "preprod", DEMETER_API_KEY: "k" });
    expect(r.ok && r.env.provider).toEqual({ kind: "blockfrost", url: "https://k.cardano-preprod.blockfrost-m1.demeter.run/api/v0" });
  });

  it("falls back to public Koios on preprod with no key", () => {
    const r = withEnv({ CARDANO_NETWORK: "preprod" });
    expect(r.ok && r.env.provider).toEqual({ kind: "koios", url: koiosUrl("preprod") });
  });

  it("takes KOIOS_URL when given", () => {
    const r = withEnv({ CARDANO_NETWORK: "preview", KOIOS_URL: "https://koios.example/api/v1/" });
    expect(r.ok && r.env.provider).toEqual({ kind: "koios", url: "https://koios.example/api/v1" });
  });

  it("has no keyless fallback on mainnet", () => {
    const r = withEnv({ CARDANO_NETWORK: "mainnet" });
    expect(r.ok).toBe(false);
  });
});

describe("loadDeployment", () => {
  const dir = mkdtempSync(join(tmpdir(), "vestry-deployment-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const local = { seedUtxo: { txHash: "aa".repeat(32), outputIndex: 0 }, applyDelay: 1, authKeyHash: "11".repeat(28) };
  const recorded = { seedUtxo: { txHash: "bb".repeat(32), outputIndex: 1 }, applyDelay: 600000, admin: "22".repeat(28) };
  const settingsFile = join(dir, "settings.json");
  const recordPath = join(dir, "preprod.json");
  writeFileSync(recordPath, JSON.stringify({ network: "preprod", settings: recorded, txs: {} }));

  it("falls back to the deployment record's Settings when settings.json is missing", () => {
    expect(loadDeployment(join(dir, "missing.json"), recordPath)).toEqual({
      seedUtxo: recorded.seedUtxo,
      applyDelay: 600000,
      authKeyHash: "22".repeat(28),
    });
  });

  it("prefers a local settings.json over the record", () => {
    writeFileSync(settingsFile, JSON.stringify(local));
    expect(loadDeployment(settingsFile, recordPath)).toEqual(local);
  });

  it("is null without either file, and without a record to fall back to", () => {
    expect(loadDeployment(join(dir, "missing.json"), join(dir, "none.json"))).toBeNull();
    expect(loadDeployment(join(dir, "missing.json"))).toBeNull();
  });

  it("names the record by network, relative to off-chain/", () => {
    expect(recordFileFor("preprod")).toBe("../deployments/preprod.json");
  });
});
