import { describe, expect, it } from "vitest";

import { parseDeployment, pickDeployment } from "./deployment";

const good = {
  network: "preprod",
  settings: { seedUtxo: { txHash: "ab".repeat(32), outputIndex: 0 }, authKeyHash: "cd".repeat(28), applyDelay: 600000 },
  extra: "ignored",
};

describe("deployment records", () => {
  it("accepts the documented shape and drops extra fields", () => {
    expect(parseDeployment(good)).toEqual({ network: "preprod", settings: good.settings, txs: [] });
  });

  it("keeps the named setup transactions and drops entries that are not a hash", () => {
    const txs = { settings: "ef".repeat(32), "grant-a": "01".repeat(32), short: "ab", num: 7 };
    expect(parseDeployment({ ...good, txs })?.txs).toEqual([
      { label: "settings", hash: "ef".repeat(32) },
      { label: "grant-a", hash: "01".repeat(32) },
    ]);
    expect(parseDeployment({ ...good, txs: ["ef".repeat(32)] })?.txs).toEqual([]);
  });

  it("keeps the market's buyer window when present", () => {
    expect(parseDeployment({ ...good, market: { buyerWindowMs: 86_400_000 } })?.market).toEqual({
      buyerWindowMs: 86_400_000,
    });
  });

  it.each([
    ["no settings", { network: "preprod" }],
    ["short tx hash", { ...good, settings: { ...good.settings, seedUtxo: { txHash: "ab", outputIndex: 0 } } }],
    ["negative index", { ...good, settings: { ...good.settings, seedUtxo: { txHash: "ab".repeat(32), outputIndex: -1 } } }],
    ["bad key hash", { ...good, settings: { ...good.settings, authKeyHash: "zz" } }],
    ["bad delay", { ...good, settings: { ...good.settings, applyDelay: "10" } }],
    ["bad buyer window", { ...good, market: { buyerWindowMs: -1 } }],
    ["buyer window not a number", { ...good, market: { buyerWindowMs: "7d" } }],
  ])("rejects %s", (_label, raw) => {
    expect(parseDeployment(raw)).toBeNull();
  });

  it("picks the file named after the network, and only if its network matches", () => {
    const files = {
      "../../deployments/preview.json": { default: { ...good, network: "preview" } },
      "../../deployments/preprod.json": { default: good },
      "../../deployments/devnet.json": { default: good },
    };
    expect(pickDeployment(files, "preprod")?.network).toBe("preprod");
    expect(pickDeployment(files, "devnet")).toBeNull();
    expect(pickDeployment({}, "preprod")).toBeNull();
  });
});

describe("deployment record field names", () => {
  it("reads the Settings key hash from settings.admin", () => {
    const raw = { network: "preprod", settings: { seedUtxo: { txHash: "ab".repeat(32), outputIndex: 0 }, admin: "cd".repeat(28), applyDelay: 600000 } };
    expect(parseDeployment(raw)?.settings.authKeyHash).toBe("cd".repeat(28));
  });
});
