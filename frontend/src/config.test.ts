import { describe, expect, it } from "vitest";

import en from "./i18n/en.json";
import { KOIOS_UPSTREAMS, NETWORK_DEFAULTS, keylessFallback, resolveConfig, tokenUrl, txUrl } from "./config";
import { createProvider, probeProvider } from "./reader";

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

describe("Koios through the app's origin", () => {
  it("defaults to /koios/<network>, forwarded to public Koios by Vite and nginx", async () => {
    const { readFileSync } = await import("node:fs");
    const nginx = readFileSync(new URL("../../deploy/nginx/default.conf", import.meta.url), "utf-8");
    for (const network of ["preprod", "preview"] as const) {
      expect(NETWORK_DEFAULTS[network].koiosUrl).toBe(`/koios/${network}`);
      expect(KOIOS_UPSTREAMS[network]).toBe(`https://${network}.koios.rest/api/v1`);
      expect(nginx).toContain(`location ^~ /koios/${network}/`);
      expect(nginx).toContain(`proxy_pass ${KOIOS_UPSTREAMS[network]}/;`);
    }
  });
});

describe("provider keys, as the cardano-init scaffold passes them", () => {
  const demeterHost = (key: string, network = "preprod") => `https://${key}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

  it("sends a dmtr_ key in VITE_BLOCKFROST_PROJECT_ID to Demeter, with no project_id header", () => {
    const p = resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: "dmtr_abc123" }).provider;
    expect(p).toEqual({ kind: "blockfrost", url: demeterHost("dmtr_abc123"), label: "Demeter" });
  });

  it("sends an older blockfrost1 key to Demeter on the configured network", () => {
    const p = resolveConfig({ VITE_CARDANO_NETWORK: "preview", VITE_BLOCKFROST_PROJECT_ID: "blockfrost1xyz" }).provider;
    expect(p).toEqual({ kind: "blockfrost", url: demeterHost("blockfrost1xyz", "preview"), label: "Demeter" });
  });

  it("sends a Blockfrost project id to blockfrost.io for the app's network, as a header", () => {
    const p = resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: "preprodAbC" }).provider;
    expect(p).toEqual({ kind: "blockfrost", url: "https://cardano-preprod.blockfrost.io/api/v0", label: "Blockfrost", projectId: "preprodAbC" });
  });

  it("lets VITE_BLOCKFROST_URL replace the derived URL for either kind of key", () => {
    const url = "https://bf.example.org/api/v0/";
    expect(resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: "preprodAbC", VITE_BLOCKFROST_URL: url }).provider).toMatchObject({
      url: "https://bf.example.org/api/v0",
      projectId: "preprodAbC",
    });
    expect(resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: "dmtr_k", VITE_BLOCKFROST_URL: url }).provider.url).toBe("https://bf.example.org/api/v0");
    expect(resolveConfig({ VITE_BLOCKFROST_URL: url }).provider.kind).toBe("koios");
  });

  it("points the Mesh provider at the configured URL, keeping the id as a header", () => {
    const at = (p: unknown) => (p as { _axiosInstance: { defaults: { baseURL?: string; headers: Record<string, unknown> } } })._axiosInstance.defaults;
    const blockfrost = at(createProvider(resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: "preprodAbC" })));
    expect(blockfrost.baseURL).toBe("https://cardano-preprod.blockfrost.io/api/v0");
    expect(blockfrost.headers.project_id).toBe("preprodAbC");
    const demeter = at(createProvider(resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: "dmtr_k" })));
    expect(demeter.baseURL).toBe(demeterHost("dmtr_k"));
    expect(demeter.headers.project_id).toBeUndefined();
  });

  it("falls back to public Koios when the keyed provider refuses, and says which one", async () => {
    const keyed = resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: "dmtr_bad" });
    const status = (code: number) => async () => ({ status: code });
    expect(await probeProvider(keyed, status(403))).toBe("refused");
    expect(await probeProvider(keyed, status(401))).toBe("refused");
    expect(await probeProvider(keyed, async () => { throw new TypeError("Failed to fetch"); })).toBe("refused");
    expect(await probeProvider(keyed, () => new Promise(() => {}), 10)).toBe("refused");
    expect(await probeProvider(keyed, status(200))).toBe("ok");
    const fell = keylessFallback(keyed);
    expect(fell.provider).toEqual({ kind: "koios", url: NETWORK_DEFAULTS.preprod.koiosUrl, label: "Koios" });
    expect(fell.fallbackFrom).toBe("Demeter");
    expect(en["footer.fallback"]).toContain("{provider}");
  });

  it("probes only keyed providers and never falls back on a devnet", async () => {
    let called = false;
    const spy = async () => ((called = true), { status: 403 });
    expect(await probeProvider(resolveConfig({}), spy)).toBe("ok");
    expect(called).toBe(false);
    const sent: Record<string, string>[] = [];
    await probeProvider(resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: "preprodAbC" }), async (_u, init) => (sent.push(init?.headers ?? {}), { status: 200 }));
    expect(sent).toEqual([{ project_id: "preprodAbC" }]);
    const dev = resolveConfig({ VITE_CARDANO_NETWORK: "devnet" });
    expect(keylessFallback(dev)).toBe(dev);
  });
});
