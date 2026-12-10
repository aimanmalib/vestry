import { describe, expect, it } from "vitest";

import { ada, amount, assetLabel, bpsPercent, percent, short } from "./format";

describe("format", () => {
  it("shows lovelace as ADA, trimming zeros", () => {
    expect(ada(950_000_000n)).toBe("950");
    expect(ada(898_500_000n)).toBe("898.5");
    expect(ada(1_234_567_890_123n)).toBe("1,234,567.890123");
    expect(ada(0n)).toBe("0");
  });

  it("labels assets by their printable name", () => {
    const policy = "ac".repeat(28);
    expect(assetLabel(`${policy}74564553`, "tADA")).toBe("tVES");
    expect(assetLabel("lovelace", "tADA")).toBe("tADA");
    expect(assetLabel(`${policy}00ff`, "tADA")).toBe(short(`${policy}00ff`, 6));
    expect(amount(`${policy}7456455354`, 124_792n, "tADA")).toBe("124,792 tVEST");
  });

  it("formats rates and shares", () => {
    expect(bpsPercent(100)).toBe("1");
    expect(bpsPercent(250)).toBe("2.5");
    expect(percent(0.594)).toBe("59");
    expect(percent(1.4)).toBe("100");
  });
});
