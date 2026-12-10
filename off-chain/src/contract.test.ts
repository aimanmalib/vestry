import { describe, expect, it } from "vitest";

import { type Blueprint, findValidator, hasBundledBlueprint, requireBundledBlueprint } from "./contract.js";

// The blueprint is bundled before tests run (the npm "pretest" hook calls
// scripts/bundle-blueprint.mjs). The lookup tests need no blueprint; the
// bundled-blueprint test runs only once the on-chain component has been built.
const bundled = hasBundledBlueprint();

const fake: Blueprint = {
  validators: [
    { title: "position_mint.position_mint.mint", compiledCode: "aa" },
    { title: "market.market.spend", compiledCode: "bb" },
  ],
};

describe("blueprint lookup", () => {
  it("finds a validator by its <validator>.<purpose> suffix", () => {
    expect(findValidator(fake, "position_mint.mint")).toBe("aa");
    expect(findValidator(fake, "market.spend")).toBe("bb");
  });

  it("names the known validators when one is missing", () => {
    expect(() => findValidator(fake, "nope.spend")).toThrow(/position_mint\.position_mint\.mint/);
  });

  it.runIf(bundled)("bundles exactly the Vestry validators", () => {
    const titles = requireBundledBlueprint().validators.map((v) => v.title.split(".").slice(1).join("."));
    for (const suffix of ["position_mint.mint", "position_holder.withdraw", "position_holder.publish", "market.spend"]) {
      expect(titles).toContain(suffix);
    }
    expect(titles.every((t) => /^(position_mint|position_holder|market)\./.test(t))).toBe(true);
  });
});
