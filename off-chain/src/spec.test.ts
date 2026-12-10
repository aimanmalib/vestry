import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// The invariant table in spec/vestry.md names tests. Every name must exist, so
// the spec cannot drift from the code silently.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const spec = readFileSync(join(root, "spec", "vestry.md"), "utf-8");
const table = spec.slice(spec.indexOf("## Invariants and tests"), spec.indexOf("## Threat model"));

const akFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? akFiles(join(dir, e.name)) : e.name.endsWith(".ak") ? [join(dir, e.name)] : [],
  );
const aiken = [...akFiles(join(root, "on-chain", "lib")), ...akFiles(join(root, "on-chain", "validators"))]
  .map((f) => readFileSync(f, "utf-8"))
  .join("\n");

describe("spec/vestry.md invariant table", () => {
  it("names only Aiken tests that exist", () => {
    const names = [...table.matchAll(/`((?:i\d|j3|prop|holder)_[a-z0-9_]+)`/g)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(40);
    const missing = names.filter((n) => !new RegExp(`\\btest ${n}\\(`).test(aiken));
    expect(missing).toEqual([]);
  });

  it("names only devnet tests that exist", () => {
    const refs = [...table.matchAll(/`([a-z-]+\.integration\.test\.ts)` "([^"]+)"/g)];
    expect(refs.length).toBeGreaterThan(5);
    const missing = refs.filter(([, file, title]) => {
      const source = readFileSync(join(root, "off-chain", "src", file!), "utf-8");
      return !source.includes(`it("${title}`);
    });
    expect(missing.map((m) => m[0])).toEqual([]);
  });

  it("covers every invariant I1 to I9", () => {
    for (let i = 1; i <= 9; i++) expect(table).toMatch(new RegExp(`^\\| I${i} \\|`, "m"));
  });
});
