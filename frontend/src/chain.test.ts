import { pubKeyAddress, serializeAddressObj, serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { hasBundledBlueprint, listingData, type Listing } from "vestry-off-chain";

import { listingsIn, positionNamesIn, protocolAddresses, readMarket, readPositions, scheduleOf, type ChainReader } from "./chain";
import { axisLabelsFit, lanesFor } from "./components/VestingField";
import { tipTime } from "./reader";
import { routeOf } from "./route";

const SELLER = serializeAddressObj(pubKeyAddress("9a".repeat(28)), 0);
const POLICY = "a1".repeat(28);
const NAME = "b2".repeat(28);
const T0 = 1_800_000_000_000;

const listing = (over: Partial<Listing> = {}): Listing => ({
  sellerPayout: SELLER,
  sellerAuth: { kind: "key", hash: "ec".repeat(28) },
  policyId: POLICY,
  positionName: NAME,
  priceLovelace: 400_000_000n,
  maxFeeBps: 100,
  minBacking: [{ policyId: "", assetName: "", quantity: 100n }],
  ...over,
});

const utxo = (address: string, l: Listing | null, units: string[], i = 0): UTxO => ({
  input: { txHash: "cd".repeat(32), outputIndex: i },
  output: {
    address,
    amount: [{ unit: "lovelace", quantity: "2000000" }, ...units.map((unit) => ({ unit, quantity: "1" }))],
    plutusData: l ? serializeData(listingData(l), "Mesh") : undefined,
  },
});

describe("listingsIn", () => {
  it("keeps listings of this policy that hold their NFT", () => {
    const ok = utxo("m", listing(), [POLICY + NAME]);
    const noNft = utxo("m", listing(), []);
    const otherPolicy = utxo("m", listing({ policyId: "c3".repeat(28) }), ["c3".repeat(28) + NAME]);
    const noDatum = utxo("m", null, [POLICY + NAME]);
    const found = listingsIn([ok, noNft, otherPolicy, noDatum], POLICY, 0);
    expect(found.map((f) => f.utxo)).toEqual([ok]);
    expect(found[0].listing.priceLovelace).toBe(400_000_000n);
  });
});

describe("positionNamesIn", () => {
  it("returns names under the policy, once each", () => {
    expect(positionNamesIn([POLICY + NAME, POLICY + NAME, "lovelace", POLICY, "c3".repeat(28) + NAME], POLICY)).toEqual([NAME]);
  });
});

describe("scheduleOf", () => {
  const grant = (start: number, end: number) =>
    ({ datum: { startTime: start, endTime: end, recoveryTime: end + 1, vesting: [] } }) as never;
  it("clamps the vested share to 0…1", () => {
    expect(scheduleOf(grant(T0, T0 + 100), T0 - 5)?.vested).toBe(0);
    expect(scheduleOf(grant(T0, T0 + 100), T0 + 25)?.vested).toBe(0.25);
    expect(scheduleOf(grant(T0, T0 + 100), T0 + 500)?.vested).toBe(1);
    expect(scheduleOf(null, T0)).toBeNull();
  });
});

describe("lanesFor", () => {
  it("draws example lanes when nothing is listed", () => {
    expect(lanesFor([], T0).lanes.length).toBeGreaterThan(0);
  });
  it("maps real schedules into the window, now included", () => {
    const { lanes, now } = lanesFor([{ start: T0, end: T0 + 1000, recovery: T0 + 5000, vested: 0 }], T0 + 2000);
    expect(lanes[0].start).toBeGreaterThan(0);
    expect(lanes[0].end).toBeLessThan(now);
    expect(now).toBeLessThan(1);
  });
  it("returns the real time window for axis dates, none for the examples", () => {
    expect(lanesFor([], T0).window).toBeNull();
    const { window } = lanesFor([{ start: T0, end: T0 + 1000, recovery: T0 + 5000, vested: 0 }], T0 + 2000);
    expect(window!.from).toBeLessThan(T0);
    expect(window!.to).toBeGreaterThan(T0 + 2000);
  });
});

describe("axisLabelsFit", () => {
  const widths = { start: 60, end: 60, now: 40 };
  it("keeps both dates when Today sits in the middle", () => {
    expect(axisLabelsFit({ left: 0, right: 400, now: 200 }, widths)).toEqual({ start: true, end: true });
  });
  it("drops the date Today would overlap", () => {
    expect(axisLabelsFit({ left: 0, right: 400, now: 50 }, widths)).toEqual({ start: false, end: true });
    expect(axisLabelsFit({ left: 0, right: 400, now: 370 }, widths)).toEqual({ start: true, end: false });
  });
});

describe("tipTime and routes", () => {
  it("reads chain time from Koios and Blockfrost-style bodies", () => {
    expect(tipTime("koios", [{ block_time: 1_800_000_000 }])).toBe(T0);
    expect(tipTime("blockfrost", { time: 1_800_000_000 })).toBe(T0);
    expect(tipTime("yaci", {})).toBeNull();
  });
  it("routes unknown hashes to the market", () => {
    expect(routeOf("#/positions")).toBe("positions");
    expect(routeOf("#/nope")).toBe("market");
  });
});

(hasBundledBlueprint() ? describe : describe.skip)("reads against the bundled scripts", () => {
  const settings = { seedUtxo: { txHash: "ab".repeat(32), outputIndex: 0 }, authKeyHash: "cd".repeat(28), applyDelay: 0 };
  const a = protocolAddresses(settings, 0)!;
  const name = "e4".repeat(28);
  const l = listing({ policyId: a.policyId, positionName: name });
  const reader = (byAddress: Record<string, UTxO[]>): ChainReader => ({
    fetchAddressUTxOs: async (addr) => byAddress[addr] ?? [],
    now: async () => T0,
  });

  it("derives distinct script addresses", () => {
    expect(new Set([a.marketAddress, a.settings.address]).size).toBe(2);
  });

  it("binds the market address to the deployment's buyer window", () => {
    expect(protocolAddresses(settings, 0, 86_400_000)!.marketAddress).not.toBe(a.marketAddress);
    expect(protocolAddresses(settings, 0, 7 * 86_400_000)!.marketAddress).toBe(a.marketAddress);
  });

  it("shows a listing with no grant behind it as Unbacked, not backed", async () => {
    const r = reader({ [a.marketAddress]: [utxo(a.marketAddress, l, [a.policyId + name])] });
    const { rows, now } = await readMarket(r, a, 0, 0);
    expect(now).toBe(T0);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name, backed: false, schedule: null });
    expect(rows[0].health.status).toBe("Unbacked");
  });

  it("lists a wallet's held and listed positions", async () => {
    const held = "f5".repeat(28);
    const r = reader({ [a.marketAddress]: [utxo(a.marketAddress, l, [a.policyId + name])] });
    const mine = await readPositions(r, a, 0, 0, { units: [a.policyId + held, "lovelace"], addresses: [SELLER] });
    expect(mine.rows.map((x) => [x.name, x.listing !== null])).toEqual([
      [held, false],
      [name, true],
    ]);
    const other = await readPositions(r, a, 0, 0, { units: [], addresses: ["addr_test1other"] });
    expect(other.rows).toEqual([]);
  });
});

describe("absoluteUrl", () => {
  it("resolves the same-origin Koios path and keeps full URLs", async () => {
    const { absoluteUrl } = await import("./reader");
    expect(absoluteUrl("/koios/preprod", "https://vestry.example")).toBe("https://vestry.example/koios/preprod");
    expect(absoluteUrl("https://k.example/api/v1", "https://vestry.example")).toBe("https://k.example/api/v1");
    expect(absoluteUrl("/koios/preprod", undefined)).toBe("/koios/preprod");
  });
});
