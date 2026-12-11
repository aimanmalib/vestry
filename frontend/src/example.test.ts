import { describe, expect, it } from "vitest";

import { exampleListing, type ExampleListingConfig } from "./example";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 12);
const base: ExampleListingConfig = {
  holdsLovelace: 1_000_000_000n,
  priceLovelace: 800_000_000n,
  startedAgoMs: 90 * DAY,
  durationMs: 360 * DAY,
  recoveryAfterEndMs: 30 * DAY,
  maxFeeBps: 100,
};

describe("exampleListing", () => {
  it("places the schedule around now and reports the share vested", () => {
    const e = exampleListing(base, NOW);
    expect(e.schedule.start).toBe(NOW - 90 * DAY);
    expect(e.schedule.end).toBe(NOW + 270 * DAY);
    expect(e.schedule.recovery).toBe(e.schedule.end + 30 * DAY);
    expect(e.schedule.vested).toBeCloseTo(0.25);
  });

  it("states the price against the grant like a real listing", () => {
    const v = exampleListing(base, NOW).value;
    expect(v).toMatchObject({ kind: "ada", discountBps: 2000, unlockMsLeft: 270 * DAY });
  });

  it("truncates the discount and reports a price above the grant as negative", () => {
    expect(exampleListing({ ...base, priceLovelace: 666_666_667n }, NOW).value).toMatchObject({ discountBps: 3333 });
    expect(exampleListing({ ...base, priceLovelace: 1_100_000_000n }, NOW).value).toMatchObject({ discountBps: -1000 });
  });

  it("clamps a finished or not-yet-started schedule", () => {
    expect(exampleListing({ ...base, startedAgoMs: 400 * DAY }, NOW)).toMatchObject({
      schedule: { vested: 1 },
      value: { unlockMsLeft: 0 },
    });
    expect(exampleListing({ ...base, startedAgoMs: -DAY }, NOW).schedule.vested).toBe(0);
  });
});
