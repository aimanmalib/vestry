import { readFileSync } from "node:fs";

import { pubKeyAddress, serializeAddressObj, serializeData, type UTxO } from "@meshsdk/core";
import { type VestingDatum, vestingDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  campaignNeeds,
  campaignReport,
  type CampaignManifest,
  newCampaign,
  parseCampaignCsv,
  parseCampaignManifest,
} from "./campaign.js";
import { GRANT_MIN_LOVELACE, POSITION_OUTPUT_LOVELACE, positionName, tagAddress } from "./position.js";

// Pure tests: no wallet, no network. The devnet end-to-end campaign test is in
// campaign.integration.test.ts.

const H = (byte: string) => byte.repeat(28);
const VESTING = H("22");
const HOLDER = H("1a");
const LOCKER = { kind: "key" as const, hash: H("0c") };
const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
// Test-network addresses: key only, and key + stake key.
const ADDR_A = serializeAddressObj(pubKeyAddress(H("a1")), 0);
const ADDR_B = serializeAddressObj(pubKeyAddress(H("b2"), H("b3")), 0);
const NAMES = [0, 1, 2].map((i) => positionName({ txHash: "ab".repeat(32), outputIndex: i }));

const scripts = {
  scripts: { policyId: H("99"), holderHash: HOLDER, vestingHash: VESTING },
  networkId: 0,
} as Parameters<typeof newCampaign>[0];

function manifest(amounts: bigint[], created = amounts.length): CampaignManifest {
  const m = newCampaign(
    scripts,
    amounts.map((amount, i) => ({ recipient: i % 2 ? ADDR_B : ADDR_A, amount })),
    { name: "test", startTime: T0, endTime: T0 + 10 * DAY, recoveryTime: T0 + 40 * DAY, locker: LOCKER },
  );
  m.grants.slice(0, created).forEach((g, i) => {
    g.position = NAMES[i];
    g.txHash = "cd".repeat(32);
  });
  return m;
}

function grantUtxo(m: CampaignManifest, i: number, lovelace: bigint, d: Partial<VestingDatum> = {}): UTxO {
  const datum: VestingDatum = {
    beneficiary: { kind: "script", hash: HOLDER },
    locker: LOCKER,
    vesting: [{ policyId: "", assetName: "", total: BigInt(m.grants[i]!.amount) }],
    startTime: m.startTime,
    endTime: m.endTime,
    recoveryTime: m.recoveryTime,
    ...d,
  };
  return {
    input: { txHash: "ef".repeat(32), outputIndex: i },
    output: {
      address: tagAddress(VESTING, NAMES[i]!, 0),
      amount: [{ unit: "lovelace", quantity: lovelace.toString() }],
      plutusData: serializeData(vestingDatumToData(datum), "Mesh"),
    },
  };
}

describe("parseCampaignCsv", () => {
  it("reads address,amount rows in any column order, skipping blanks and comments", () => {
    const csv = `# reward round 1\nAmount, Address, note\n100000000,${ADDR_A},alice\n\n5000000 , ${ADDR_B}\n`;
    expect(parseCampaignCsv(csv, 0)).toEqual([
      { recipient: ADDR_A, amount: 100_000_000n },
      { recipient: ADDR_B, amount: 5_000_000n },
    ]);
  });

  it("accepts the example campaign file", () => {
    const csv = readFileSync(new URL("../examples/campaign.example.csv", import.meta.url), "utf8");
    expect(parseCampaignCsv(csv, 0).length).toBeGreaterThan(0);
  });

  it("names the line of a bad row", () => {
    expect(() => parseCampaignCsv(`address,amount\n${ADDR_A},1\n${ADDR_A},1.5\n`, 0)).toThrow(/line 3: amount "1.5"/);
    expect(() => parseCampaignCsv(`address,amount\n${ADDR_A},0\n`, 0)).toThrow(/line 2: amount "0"/);
    expect(() => parseCampaignCsv(`address,amount\naddr_test1xyz,5\n`, 0)).toThrow(/line 2: .* not a valid address/);
  });

  it("refuses addresses of another network, a missing header or no rows", () => {
    expect(() => parseCampaignCsv(`address,amount\n${ADDR_A},5\n`, 1)).toThrow(/not a addr1… address/);
    expect(() => parseCampaignCsv(`recipient,qty\n${ADDR_A},5\n`, 0)).toThrow(/header must name/);
    expect(() => parseCampaignCsv(`address,amount\n# none\n`, 0)).toThrow(/no rows/);
    expect(() => parseCampaignCsv("", 0)).toThrow(/empty/);
  });
});

describe("newCampaign / campaignNeeds", () => {
  it("refuses a broken schedule", () => {
    expect(() =>
      newCampaign(scripts, [{ recipient: ADDR_A, amount: 1n }], {
        name: "x",
        startTime: T0,
        endTime: T0,
        recoveryTime: T0 + DAY,
        locker: LOCKER,
      }),
    ).toThrow(/startTime < endTime < recoveryTime/);
  });

  it("counts only pending grants, with the ada floor for small grants", () => {
    const m = manifest([100_000_000n, 1_000_000n, 7_000_000n], 1);
    const perGrant = POSITION_OUTPUT_LOVELACE + 1_000_000n;
    expect(campaignNeeds(m).get("lovelace")).toBe(GRANT_MIN_LOVELACE + 7_000_000n + 2n * perGrant);
  });

  it("needs the token plus ada for a token campaign", () => {
    const m = manifest([10n, 20n], 0);
    m.asset = { policyId: H("77"), assetName: "74" };
    const needs = campaignNeeds(m);
    expect(needs.get(H("77") + "74")).toBe(30n);
    expect(needs.get("lovelace")).toBe(2n * (GRANT_MIN_LOVELACE + POSITION_OUTPUT_LOVELACE + 1_000_000n));
  });
});

describe("campaignReport", () => {
  const m = manifest([100_000_000n, 200_000_000n, 300_000_000n], 2);

  it("reports allocated, vested, claimed, locked and listed from chain data", () => {
    const at = T0 + 5 * DAY; // half vested
    const chain = {
      grants: new Map([
        [NAMES[0]!, [grantUtxo(m, 0, 100_000_000n)]], // nothing claimed yet
        [NAMES[1]!, [grantUtxo(m, 1, 120_000_000n)]], // 80 ADA claimed
      ]),
      listed: new Set([NAMES[1]!]),
    };
    const r = campaignReport(m, chain, at);
    expect(r.rows.map((x) => [x.status, x.vested, x.claimed, x.locked, x.listed])).toEqual([
      ["Healthy", 50_000_000n, 0n, 100_000_000n, false],
      ["Healthy", 100_000_000n, 80_000_000n, 120_000_000n, true],
      ["pending", 150_000_000n, 0n, 0n, false],
    ]);
    expect(r.totals).toEqual({
      grants: 3,
      created: 2,
      allocated: 600_000_000n,
      vested: 300_000_000n,
      claimed: 80_000_000n,
      locked: 220_000_000n,
      listed: 1,
      listedAllocated: 200_000_000n,
    });
  });

  it("marks a grant with no backed UTxO left as closed and fully claimed", () => {
    const fake = grantUtxo(m, 0, 100_000_000n, { beneficiary: { kind: "key", hash: H("0c") } });
    const r = campaignReport(m, { grants: new Map([[NAMES[0]!, [fake]]]), listed: new Set() }, T0 + 11 * DAY);
    expect(r.rows[0]).toMatchObject({ status: "closed", claimed: 100_000_000n, locked: 0n });
    expect(r.rows[1]).toMatchObject({ status: "closed", claimed: 200_000_000n });
  });

  it("caps claimed at the allocation when a small ada grant carried a floor", () => {
    const small = manifest([1_000_000n], 1);
    const r = campaignReport(small, { grants: new Map(), listed: new Set() }, T0 + 11 * DAY);
    expect(r.rows[0]!.claimed).toBe(1_000_000n);
  });

  it("flags an underfunded grant", () => {
    const short = { grants: new Map([[NAMES[0]!, [grantUtxo(m, 0, 10_000_000n)]]]), listed: new Set<string>() };
    expect(campaignReport(m, short, T0 + DAY).rows[0]!.status).toBe("Underfunded");
  });
});

describe("parseCampaignManifest", () => {
  it("round-trips a manifest and rejects other JSON", () => {
    const m = manifest([5_000_000n], 1);
    expect(parseCampaignManifest(JSON.stringify(m))).toEqual(m);
    expect(() => parseCampaignManifest('{"version":2}')).toThrow(/not a campaign manifest/);
    expect(() => parseCampaignManifest(JSON.stringify({ ...m, grants: [{ recipient: ADDR_A, amount: "1.5" }] }))).toThrow();
  });
});
