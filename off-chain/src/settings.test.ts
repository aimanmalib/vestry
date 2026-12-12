import { type IFetcher, mConStr0, serializeData } from "@meshsdk/core";
import { settingsDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  addressData,
  assertFeeBps,
  chainTime,
  decodeSettings,
  DEFAULT_APPLY_DELAY_MS,
  DEFAULT_MARKET_FEE_BPS,
  parseSettingsInitArgs,
  type Params,
  paramsData,
  protocolSettingsData,
  sameParams,
  type SettingsDeployment,
  settingsRefFor,
  tipTime,
} from "./settings.js";

// Offline: Settings script derivation and datum encoding are pure.
const DEPLOYMENT: SettingsDeployment = {
  seedUtxo: {
    txHash: "0000000000000000000000000000000000000000000000000000000000000000",
    outputIndex: 0,
  },
  authKeyHash: "00000000000000000000000000000000000000000000000000000000",
  applyDelay: 0,
};

describe("ProtocolSettings off-chain", () => {
  it("derives the settings NFT and address from a deployment", () => {
    const ref = settingsRefFor(DEPLOYMENT, 0);
    expect(ref.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(ref.tokenName).toBe("73657474696e6773"); // "settings"
    expect(ref.address.startsWith("addr_test")).toBe(true);
  });

  it("binds the instance to its seed UTxO", () => {
    const other = { ...DEPLOYMENT, seedUtxo: { ...DEPLOYMENT.seedUtxo, outputIndex: 1 } };
    expect(settingsRefFor(other, 0).policyId).not.toBe(
      settingsRefFor(DEPLOYMENT, 0).policyId,
    );
  });

  // Fixtures: an enterprise key address, a base address with a key stake
  // credential, and a script address (built from fixed hashes).
  const KEY_ADDR = "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";
  const PARAMS: Params = { paused: false, marketFeeBps: 100, treasury: KEY_ADDR };

  const datumCbor = (current: Params, next: Params | null, nextApply: number | null) =>
    serializeData(
      settingsDatumToData({
        current: protocolSettingsData(current),
        next: next ? protocolSettingsData(next) : null,
        nextApply,
      }),
      "Mesh",
    );

  it.each([true, false])("round-trips pause_protocol = %s through the datum", (paused) => {
    const current = { ...PARAMS, paused };
    const next = { ...PARAMS, paused: !paused, marketFeeBps: 250 };
    expect(decodeSettings(datumCbor(current, next, 1_700_000_000_000), 0).state).toEqual({
      params: current,
      pending: { params: next, applyAfter: 1_700_000_000_000 },
    });
  });

  it("decodes a datum with no pending proposal", () => {
    expect(decodeSettings(datumCbor(PARAMS, null, null), 0).state).toEqual({
      params: PARAMS,
      pending: null,
    });
  });

  it("re-encodes the decoded datum byte for byte", () => {
    const cbor = datumCbor(PARAMS, { ...PARAMS, paused: true }, 42);
    const { datum } = decodeSettings(cbor, 0);
    expect(serializeData(settingsDatumToData(datum), "Mesh")).toBe(cbor);
  });

  it("round-trips base and script treasury addresses", async () => {
    const { serializeAddressObj, pubKeyAddress, scriptAddress } = await import("@meshsdk/core");
    const key = "11".repeat(28);
    const stake = "22".repeat(28);
    const base = serializeAddressObj(pubKeyAddress(key, stake), 0);
    const script = serializeAddressObj(scriptAddress(key), 0);
    for (const treasury of [base, script]) {
      const params = { ...PARAMS, treasury };
      expect(decodeSettings(datumCbor(params, null, null), 0).state.params).toEqual(params);
    }
  });

  it("encodes Params as Constr 0 [Bool, Int, Address] inside ProtocolSettings", () => {
    expect(protocolSettingsData(PARAMS)).toEqual(mConStr0([paramsData(PARAMS)]));
    expect(paramsData(PARAMS)).toEqual(
      mConStr0([mConStr0([]), 100, addressData(KEY_ADDR)]),
    );
  });

  it("rejects fees outside 0..10000 bps", () => {
    for (const bad of [-1, 10_001, 1.5, Number.NaN]) {
      expect(() => assertFeeBps(bad)).toThrow(/basis points/);
    }
    expect(() => assertFeeBps(0)).not.toThrow();
    expect(() => assertFeeBps(10_000)).not.toThrow();
  });

  it("compares Params by value", () => {
    expect(sameParams(PARAMS, { ...PARAMS })).toBe(true);
    expect(sameParams(PARAMS, { ...PARAMS, marketFeeBps: 101 })).toBe(false);
  });

  it("rejects the scaffold's bare { pause_protocol } shape", () => {
    const cbor = serializeData(
      settingsDatumToData({ current: mConStr0([mConStr0([])]), next: null, nextApply: null }),
      "Mesh",
    );
    expect(() => decodeSettings(cbor, 0)).toThrow(/not a ProtocolSettings record/);
  });

  it("rejects a value that is not a ProtocolSettings record", () => {
    const cbor = serializeData(
      settingsDatumToData({ current: mConStr0([5]), next: null, nextApply: null }),
      "Mesh",
    );
    expect(() => decodeSettings(cbor, 0)).toThrow(/not a ProtocolSettings record/);
  });
});

describe("settings-init arguments", () => {
  it("launches with a non-zero apply delay when none is given", () => {
    const init = parseSettingsInitArgs([]);
    expect(init.applyDelay).toBe(DEFAULT_APPLY_DELAY_MS);
    expect(init.applyDelay).toBeGreaterThan(0);
    expect(init.marketFeeBps).toBe(DEFAULT_MARKET_FEE_BPS);
    expect(init.treasury).toBeUndefined();
  });

  it("treats empty arguments (just recipe defaults) as not given", () => {
    const init = parseSettingsInitArgs(["", "", ""], "addr_test1env");
    expect(init.applyDelay).toBe(DEFAULT_APPLY_DELAY_MS);
    expect(init.marketFeeBps).toBe(DEFAULT_MARKET_FEE_BPS);
    expect(init.treasury).toBe("addr_test1env");
  });

  it("takes explicit values, including a zero delay", () => {
    expect(parseSettingsInitArgs(["0", "250", "addr_test1arg"], "addr_test1env")).toEqual({
      applyDelay: 0,
      marketFeeBps: 250,
      treasury: "addr_test1arg",
    });
  });

  it("rejects a negative or fractional delay and an out-of-range fee", () => {
    expect(() => parseSettingsInitArgs(["-1"])).toThrow(/usage/);
    expect(() => parseSettingsInitArgs(["1.5"])).toThrow(/usage/);
    expect(() => parseSettingsInitArgs(["10", "10001"])).toThrow(/basis points/);
  });
});

describe("chainTime", () => {
  const fetcher = (routes: Record<string, unknown>) =>
    ({
      get: async (path: string) => {
        if (!(path in routes)) throw new Error(`404 ${path}`);
        return routes[path];
      },
    }) as unknown as IFetcher;

  it("reads a Blockfrost-style blocks/latest", async () => {
    expect(await chainTime(fetcher({ "blocks/latest": { time: 1_700_000_000 } }))).toBe(1_700_000_000_000);
  });

  it("falls back to the Koios tip when blocks/latest is missing", async () => {
    expect(await chainTime(fetcher({ tip: [{ block_time: 1_700_000_100 }] }))).toBe(1_700_000_100_000);
  });

  it("fails when neither route has a time", async () => {
    await expect(chainTime(fetcher({ tip: [] }))).rejects.toThrow(/chain time/);
  });

  it("tipTime ignores bodies without a time", () => {
    expect(tipTime(null)).toBeNull();
    expect(tipTime({ time: "x" })).toBeNull();
    expect(tipTime([{ block_time: 5 }])).toBe(5000);
  });
});
