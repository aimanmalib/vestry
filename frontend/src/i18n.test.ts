import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { t } from "./i18n";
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

  it("fills variables and leaves unknown ones visible", () => {
    expect(t("market.count", { count: 3 })).toBe("3 listed");
    expect(t("market.count")).toBe("{count} listed");
  });
});
