import { deserializeAddress, serializeData, type UTxO } from "@meshsdk/core";
import { vestingDatumToData, type VestingDatum } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import {
  decodeVestingDatum,
  DEFAULT_BUYER_WINDOW_MS,
  DEFAULT_RECOVERY_WARNING_MS,
  leavesBuyerWindow,
  grantHealth,
  type HealthContext,
  positionHealth,
} from "./position-health.js";
import {
  grantLockAssets,
  positionName,
  positionScripts,
  tagAddress,
} from "./position.js";

// Pure tests: no wallet, no network. The devnet end-to-end tests are in
// position.integration.test.ts.

const SEED = { txHash: "ab".repeat(32), outputIndex: 1 };
const H = (byte: string) => byte.repeat(28);
const VESTING = H("22");
const HOLDER = H("1a");
const NAME = positionName(SEED);
const T0 = 1_800_000_000_000;
const DAY = 86_400_000;

const datum = (over: Partial<VestingDatum> = {}): VestingDatum => ({
  beneficiary: { kind: "script", hash: HOLDER },
  locker: { kind: "key", hash: H("0c") },
  vesting: [{ policyId: "", assetName: "", total: 100_000_000n }],
  startTime: T0,
  endTime: T0 + 10 * DAY,
  recoveryTime: T0 + 40 * DAY,
  ...over,
});

const ctx = (now: number): HealthContext => ({
  positionName: NAME,
  holderHash: HOLDER,
  vestingHash: VESTING,
  now,
});

function grant(
  d: VestingDatum | null,
  lovelace: bigint,
  address = tagAddress(VESTING, NAME, 0),
): UTxO {
  return {
    input: { txHash: "cd".repeat(32), outputIndex: 0 },
    output: {
      address,
      amount: [{ unit: "lovelace", quantity: lovelace.toString() }],
      plutusData: d === null ? undefined : serializeData(vestingDatumToData(d), "Mesh"),
    },
  };
}

describe("positionName", () => {
  it("matches the on-chain vector (position.test.ak)", () => {
    expect(serializeData({ alternative: 0, fields: [SEED.txHash, 1] }, "Mesh")).toBe(
      `d8799f5820${"ab".repeat(32)}01ff`,
    );
    expect(NAME).toBe("542ec953b22cd4ab07bfb19876f5ad756ef5c8ab9ea00a8a7e4d9d6b");
  });

  it("differs per seed", () => {
    expect(positionName({ ...SEED, outputIndex: 0 })).not.toBe(NAME);
  });
});

describe("tagAddress", () => {
  it("is the vesting script with the NFT name as a script stake part", () => {
    const a = deserializeAddress(tagAddress(VESTING, NAME, 0));
    expect(a.scriptHash).toBe(VESTING);
    expect(a.stakeScriptCredentialHash).toBe(NAME);
  });
});

describe("grantLockAssets", () => {
  it("floors ada and lists tokens", () => {
    const unit = H("aa") + "01";
    expect(
      grantLockAssets([
        { policyId: "", assetName: "", total: 1n },
        { policyId: H("aa"), assetName: "01", total: 5n },
      ]),
    ).toEqual([
      { unit: "lovelace", quantity: "2000000" },
      { unit, quantity: "5" },
    ]);
  });
});

describe("decodeVestingDatum", () => {
  it("round-trips the library encoding", () => {
    const d = datum();
    expect(decodeVestingDatum(serializeData(vestingDatumToData(d), "Mesh"))).toEqual(d);
  });

  it("rejects other shapes", () => {
    expect(() => decodeVestingDatum(serializeData({ alternative: 0, fields: [] }, "Mesh"))).toThrow();
  });
});

describe("position health", () => {
  it("Healthy: funded real grant, recovery far away", () => {
    const r = grantHealth(grant(datum(), 100_000_000n), ctx(T0 + DAY));
    expect(r.status).toBe("Healthy");
    expect(r.reasons).toEqual([]);
    expect(r.msToRecovery).toBe(39 * DAY);
    // A tenth of the schedule has passed: 10 ADA is claimable.
    expect(r.claimable).toEqual([{ policyId: "", assetName: "", total: 10_000_000n }]);
  });

  it("Underfunded: less than the schedule still requires", () => {
    const r = grantHealth(grant(datum(), 50_000_000n), ctx(T0 + DAY));
    expect(r.status).toBe("Underfunded");
    expect(r.reasons).toContain("short-value");
  });

  it("Underfunded is fine once that much has vested", () => {
    const r = grantHealth(grant(datum(), 50_000_000n), ctx(T0 + 5 * DAY));
    expect(r.status).toBe("Healthy");
  });

  it("RecoverySoon: inside the warning window", () => {
    const now = T0 + 40 * DAY - DEFAULT_RECOVERY_WARNING_MS + 1;
    expect(grantHealth(grant(datum(), 100_000_000n), ctx(now)).status).toBe("RecoverySoon");
    expect(
      grantHealth(grant(datum(), 100_000_000n), { ...ctx(now), recoveryWarningMs: 0 }).status,
    ).toBe("Healthy");
  });

  it("RecoverySoon: recovery too close to the schedule's end, even early on", () => {
    // Ends at day 10, recoverable from day 12: the holder gets 2 days after
    // the end to claim the rest, less than the 7-day buyer window.
    const tight = datum({ recoveryTime: T0 + 12 * DAY });
    expect(grantHealth(grant(tight, 100_000_000n), ctx(T0 + DAY)).status).toBe("RecoverySoon");
    // Exactly the window after the end is enough.
    const edge = datum({ recoveryTime: T0 + 10 * DAY + DEFAULT_BUYER_WINDOW_MS });
    expect(grantHealth(grant(edge, 100_000_000n), ctx(T0 + DAY)).status).toBe("Healthy");
  });

  it("leavesBuyerWindow mirrors the on-chain rule", () => {
    const W = 500;
    // Lands before the end: the window runs from the end.
    expect(leavesBuyerWindow(2_000, 2_500, 1_500, W)).toBe(true);
    expect(leavesBuyerWindow(2_000, 2_499, 1_500, W)).toBe(false);
    // Lands after the end: the window runs from the landing time.
    expect(leavesBuyerWindow(2_000, 3_000, 2_500, W)).toBe(true);
    expect(leavesBuyerWindow(2_000, 3_000, 2_501, W)).toBe(false);
  });

  it("Unbacked: a different script with the same tag", () => {
    const r = grantHealth(grant(datum(), 100_000_000n, tagAddress(H("99"), NAME, 0)), ctx(T0));
    expect(r.status).toBe("Unbacked");
    expect(r.reasons).toContain("wrong-script");
  });

  it("Unbacked: the real script under another position's tag", () => {
    const r = grantHealth(grant(datum(), 100_000_000n, tagAddress(VESTING, H("77"), 0)), ctx(T0));
    expect(r.reasons).toEqual(["wrong-tag"]);
    expect(r.status).toBe("Unbacked");
  });

  it("Unbacked: datum problems", () => {
    const cases: [VestingDatum | null, string][] = [
      [null, "no-inline-datum"],
      [datum({ beneficiary: { kind: "key", hash: H("0c") } }), "beneficiary-not-holder"],
      [datum({ locker: { kind: "script", hash: HOLDER } }), "locker-is-holder"],
      [datum({ recoveryTime: T0 + 10 * DAY }), "bad-schedule"],
    ];
    for (const [d, reason] of cases) {
      const r = grantHealth(grant(d, 100_000_000n), ctx(T0));
      expect(r.status, reason).toBe("Unbacked");
      expect(r.reasons, reason).toContain(reason);
    }
  });

  it("a position is as healthy as its best grant; none = Unbacked", () => {
    const fake = grant(datum({ locker: { kind: "script", hash: HOLDER } }), 1n);
    const real = grant(datum(), 100_000_000n);
    expect(positionHealth([fake, real], ctx(T0)).status).toBe("Healthy");
    expect(positionHealth([fake], ctx(T0)).status).toBe("Unbacked");
    expect(positionHealth([], ctx(T0))).toMatchObject({ status: "Unbacked", reasons: ["no-grant"] });
  });
});

describe.skipIf(!hasBundledBlueprint())("positionScripts", () => {
  it("binds the holder to the mint policy and the library vesting script", () => {
    const s = positionScripts();
    expect(s.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(s.holderHash).toMatch(/^[0-9a-f]{56}$/);
    expect(s.vestingHash).toBe("22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1");
  });
});
