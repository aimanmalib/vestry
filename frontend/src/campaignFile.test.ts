import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { readManifest, saveManifest, savedManifest } from "./campaignFile";

const sample = readFileSync(new URL("../e2e/fixtures/sample.campaign.json", import.meta.url), "utf8");

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe("campaign file", () => {
  it("reads a campaign file for this network", () => {
    const r = readManifest(sample, 0);
    expect(r.ok && r.manifest.grants.length).toBe(2);
  });

  it("refuses another network and anything that is not a campaign file", () => {
    expect(readManifest(sample, 1)).toEqual({ ok: false, error: "network" });
    expect(readManifest("{}", 0)).toEqual({ ok: false, error: "format" });
    expect(readManifest("not json", 0)).toEqual({ ok: false, error: "format" });
  });

  it("keeps the last file per network, and forgets it", () => {
    const store = memory();
    expect(savedManifest(0, store)).toBeNull();
    saveManifest(0, sample, store);
    expect(savedManifest(0, store)?.name).toBe("Contributor rewards (sample)");
    expect(savedManifest(1, store)).toBeNull();
    saveManifest(0, null, store);
    expect(savedManifest(0, store)).toBeNull();
  });
});
