import { afterEach, describe, expect, it } from "vitest";

import { koiosUrl, loadEnv } from "./node.js";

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
