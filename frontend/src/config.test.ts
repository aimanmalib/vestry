import { describe, expect, it } from "vitest";

import en from "./i18n/en.json";
import { NETWORK_DEFAULTS, resolveConfig, tokenUrl, txUrl } from "./config";

describe("resolveConfig", () => {
  it("defaults to preprod over public Koios, with no key", () => {
    const c = resolveConfig({});
    expect(c.network).toBe("preprod");
    expect(c.provider).toMatchObject({ kind: "koios", url: NETWORK_DEFAULTS.preprod.koiosUrl });
  });

  it("prefers Demeter, then Blockfrost, then Yaci, then Koios", () => {
    const all = { VITE_DEMETER_API_KEY: "k", VITE_BLOCKFROST_PROJECT_ID: "p", VITE_YACI_URL: "http://y/", VITE_KOIOS_URL: "http://k" };
    expect(resolveConfig(all).provider).toMatchObject({
      kind: "blockfrost",
      url: "https://k.cardano-preprod.blockfrost-m1.demeter.run/api/v0",
    });
    expect(resolveConfig({ ...all, VITE_DEMETER_API_KEY: " " }).provider.kind).toBe("blockfrost");
    expect(resolveConfig({ VITE_YACI_URL: "http://y/", VITE_KOIOS_URL: "http://k" }).provider).toMatchObject({ kind: "yaci", url: "http://y/" });
    expect(resolveConfig({ VITE_KOIOS_URL: "http://k/" }).provider).toMatchObject({ kind: "koios", url: "http://k" });
  });

  it("falls back to preprod for an unknown network and never picks mainnet", () => {
    expect(resolveConfig({ VITE_CARDANO_NETWORK: "mainnet" }).network).toBe("preprod");
    expect(resolveConfig({ VITE_CARDANO_NETWORK: "preview" }).network).toBe("preview");
  });

  it("reads a devnet from Yaci and has no explorer links there", () => {
    const c = resolveConfig({ VITE_CARDANO_NETWORK: "devnet" });
    expect(c.provider.kind).toBe("yaci");
    expect(tokenUrl(c, "ab")).toBeNull();
    expect(txUrl(resolveConfig({}), "ff")).toBe(`${NETWORK_DEFAULTS.preprod.explorerUrl}/transaction/ff`);
  });

  it("summarises only invariants that have a rule sentence", () => {
    const ids = resolveConfig({}).marketGuarantees;
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.filter((id) => !(`security.${id}.rule` in en))).toEqual([]);
  });
});
