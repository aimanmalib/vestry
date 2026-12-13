import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { t } from "./i18n";
import { ROUTES } from "./route";
import en from "./i18n/en.json";

const STATUSES = ["Healthy", "RecoverySoon", "Underfunded", "Unbacked"];
// Mirrors HealthReason in the off-chain library (position-health.ts).
const REASONS = [
  "no-grant",
  "wrong-script",
  "wrong-tag",
  "no-inline-datum",
  "bad-datum",
  "beneficiary-not-holder",
  "locker-is-holder",
  "bad-schedule",
  "short-value",
  "recovery-soon",
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(f) && !f.endsWith(".test.ts") ? [p] : [];
  });
}

describe("UI text", () => {
  it("has a label for every health status and reason", () => {
    for (const s of STATUSES) expect(en).toHaveProperty([`health.${s}`]);
    for (const r of REASONS) expect(en).toHaveProperty([`reason.${r}`]);
  });

  it("has every key the source code looks up", () => {
    const keys = sources(join(__dirname)).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\bt\(\s*"([\w.-]+)"/g)].map((m) => m[1]));
    expect(keys.length).toBeGreaterThan(20);
    expect(keys.filter((k) => !(k in en))).toEqual([]);
  });

  it("has every key built from a template in the source code", () => {
    const families: Record<string, string[]> = {
      "nav.": [...ROUTES],
      "campaign.error.": ["format", "network"],
      "campaign.status.": ["pending", "closed"],
      "tx.fail.": ["build", "sign", "submit"],
      "tx.kind.": ["declined", "behind", "collateral", "funds", "paused", "other"],
      "tx.step.": ["review", "sign", "chain"],
      "wallet.": ["refused", "notReady", "accountChanged"],
      "security.assume.": ["trust", "delegation", "tag", "recovery", "floor", "demo"],
    };
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9]) families[`security.i${i}.`] = ["rule", "how"];
    for (const p of ["in", "for"]) families[`span.${p}.`] = ["minute", "minutes", "hour", "hours", "day", "days"];
    const missing = Object.entries(families).flatMap(([pre, ends]) => ends.map((e) => pre + e).filter((k) => !(k in en)));
    expect(missing).toEqual([]);
    // Every template prefix used in the source is one of the families above.
    const used = sources(join(__dirname)).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\bt\(\s*`([\w.-]+)\$\{/g)].map((m) => m[1]));
    expect(used.length).toBeGreaterThan(5);
    // health.* and reason.* are checked by the first test; span.<in|for>. and security.i<n>. are covered above.
    const known = [...Object.keys(families), "health.", "reason.", "span.", "security."];
    expect(used.filter((pre) => !known.includes(pre))).toEqual([]);
  });

  it("fills variables and leaves unknown ones visible", () => {
    expect(t("market.count", { count: 3 })).toBe("3 listed");
    expect(t("market.count")).toBe("{count} listed");
  });
});
