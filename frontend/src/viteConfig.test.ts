import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { shims } from "../vite.config";

describe("polyfill shim aliases", () => {
  it("point at the ES module build of each shim", () => {
    const targets = Object.values(shims);
    expect(targets).toHaveLength(3);
    for (const target of targets) {
      expect(target).toMatch(/[\\/]dist[\\/]index\.js$/);
      expect(existsSync(target)).toBe(true);
      expect(readFileSync(target, "utf-8")).toMatch(/\bexport\b/);
    }
  });
});
