import { describe, expect, it } from "vitest";
import { waitLanded } from "./components/TxDialog";

const cannotObserve = Object.assign(new Error("no validity"), { code: "CANNOT_OBSERVE" });

describe("waitLanded", () => {
  it("is true when Mesh sees the transaction in a block", async () => {
    const built = { txHash: "aa", awaitInclusion: async () => ({}) as never };
    expect(await waitLanded(built, async () => false, 50, 5)).toBe(true);
  });

  it("asks the provider when Mesh cannot say whether the scripts passed", async () => {
    let asked = 0;
    const built = { txHash: "aa", awaitInclusion: async () => { throw cannotObserve; } };
    expect(await waitLanded(built, async (h) => (asked++, h === "aa" && asked > 1), 500, 5)).toBe(true);
  });

  it("is false on a timeout or when the provider never finds it", async () => {
    const timeout = { txHash: "aa", awaitInclusion: async () => { throw new Error("timeout"); } };
    expect(await waitLanded(timeout, async () => true, 50, 5)).toBe(false);
    const unseen = { txHash: "aa", awaitInclusion: async () => { throw cannotObserve; } };
    expect(await waitLanded(unseen, async () => false, 30, 5)).toBe(false);
  });
});
