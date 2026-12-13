import { describe, expect, it } from "vitest";

import { breakEven, scrubAt, scrubDays, scrubGrant, scrubTime, type ScrubGrant } from "./scrub";

const DAY = 24 * 60 * 60 * 1000;
const ADA = 1_000_000n;

// A 100-day grant of 1,000 tADA, nothing claimed yet, listed at 760.
const g: ScrubGrant = { start: 0, end: 100 * DAY, total: 1000n * ADA, held: 1000n * ADA, price: 760n * ADA };

describe("scrubAt", () => {
  it("claims nothing before the start and everything held at the end", () => {
    expect(scrubAt(g, -DAY)).toMatchObject({ vested: 0, claimable: 0n, discountBps: null });
    expect(scrubAt(g, 100 * DAY)).toMatchObject({ vested: 1, claimable: 1000n * ADA, discountBps: 2400 });
    expect(scrubAt(g, 200 * DAY).claimable).toBe(1000n * ADA);
  });
  it("unlocks linearly and prices against what is claimable by then", () => {
    const p = scrubAt(g, 50 * DAY);
    expect(p.vested).toBe(0.5);
    expect(p.claimable).toBe(500n * ADA);
    expect(p.discountBps).toBe(-5200); // 760 for 500: 52% above
  });
  it("subtracts what was already claimed: the grant holds less than its total", () => {
    const claimed = { ...g, held: 700n * ADA };
    expect(scrubAt(claimed, 30 * DAY).claimable).toBe(0n);
    expect(scrubAt(claimed, 50 * DAY).claimable).toBe(200n * ADA);
  });
  it("never overstates a claim when the share is fractional", () => {
    const odd = { ...g, total: 3n, held: 3n };
    expect(scrubAt(odd, DAY * (100 / 3)).claimable).toBeLessThanOrEqual(1n);
  });
});

describe("range and break-even", () => {
  it("counts whole days to the end and caps the picked time", () => {
    expect(scrubDays(g, 10 * DAY + 1)).toBe(90);
    expect(scrubDays(g, 150 * DAY)).toBe(0);
    expect(scrubTime(g, 10 * DAY, 500)).toBe(100 * DAY);
  });
  it("finds the day the claimable amount reaches the price", () => {
    const t = breakEven(g, 0);
    expect(t).toBe(76 * DAY);
    expect(scrubAt(g, (t ?? 0) + DAY).claimable >= g.price).toBe(true);
    expect(scrubAt(g, (t ?? 0) - DAY).claimable < g.price).toBe(true);
  });
  it("is now when already covered, null when the grant holds less than the price", () => {
    expect(breakEven(g, 90 * DAY)).toBe(90 * DAY);
    expect(breakEven({ ...g, held: 500n * ADA }, 0)).toBeNull();
  });
});

describe("scrubGrant", () => {
  const datum = { startTime: 0, endTime: 100 * DAY, vesting: [{ policyId: "", assetName: "", total: 1000n * ADA }] };
  it("reads an ada listing's grant", () => {
    const row = { value: { kind: "ada", valueLovelace: 900n * ADA, priceLovelace: 760n * ADA }, health: { best: { datum } } };
    expect(scrubGrant(row)).toEqual({ start: 0, end: 100 * DAY, total: 1000n * ADA, held: 900n * ADA, price: 760n * ADA });
  });
  it("is null for token grants, unread values and broken schedules", () => {
    expect(scrubGrant({ value: { kind: "token", priceLovelace: 1n }, health: { best: { datum } } })).toBeNull();
    expect(scrubGrant({ value: null, health: { best: { datum } } })).toBeNull();
    const flat = { ...datum, endTime: 0 };
    expect(scrubGrant({ value: { kind: "ada", valueLovelace: 1n, priceLovelace: 1n }, health: { best: { datum: flat } } })).toBeNull();
  });
});
