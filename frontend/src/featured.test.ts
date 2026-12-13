import { describe, expect, it } from "vitest";

import { featuredListing, listingAnchor } from "./featured";

type Row = Parameters<typeof featuredListing>[0][number] & { id: string };

const row = (id: string, over: { backed?: boolean; status?: string; discountBps?: number | null; token?: boolean } = {}): Row => ({
  id,
  backed: over.backed ?? true,
  health: { status: over.status ?? "Healthy" } as Row["health"],
  value:
    over.token
      ? ({ kind: "token" } as Row["value"])
      : over.discountBps === null
        ? null
        : ({ kind: "ada", discountBps: over.discountBps ?? 0 } as Row["value"]),
});

describe("featuredListing", () => {
  it("is null with no rows or no backed healthy row", () => {
    expect(featuredListing([])).toBeNull();
    expect(featuredListing([row("a", { backed: false }), row("b", { status: "RecoverySoon" })])).toBeNull();
  });
  it("picks the deepest discount among backed healthy rows", () => {
    const rows = [row("a", { discountBps: 1000 }), row("b", { discountBps: 1410 }), row("c", { discountBps: 5000, backed: false })];
    expect(featuredListing(rows)?.id).toBe("b");
  });
  it("prefers a stated discount over a token or unread value", () => {
    expect(featuredListing([row("t", { token: true }), row("n", { discountBps: null }), row("a", { discountBps: -200 })])?.id).toBe("a");
    expect(featuredListing([row("t", { token: true })])?.id).toBe("t");
  });
});

describe("listingAnchor", () => {
  it("is a stable id per output", () => {
    expect(listingAnchor({ txHash: "ab".repeat(32), outputIndex: 2 })).toBe(`listing-${"ab".repeat(8)}-2`);
  });
});
