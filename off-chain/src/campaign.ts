import { type BuiltTx, deserializeAddress, type UTxO } from "@meshsdk/core";
import { type Credential, vestedQuantity } from "@contracts-library/meshjs";

import { assetUnit, type HealthStatus, positionHealth } from "./position-health.js";
import {
  GRANT_MIN_LOVELACE,
  POSITION_OUTPUT_LOVELACE,
  type PositionContract,
  tagAddress,
} from "./position.js";

// Vesting reward campaigns: one sender gives many recipients a position each,
// all on the same schedule and in the same asset.
//
//   • A campaign starts from a CSV of `address,amount` rows.
//   • It is created as one transaction per recipient, chained: position_mint
//     accepts exactly one NFT per transaction (invariant I3), so N grants are
//     N transactions. Each grant is recorded in a manifest as soon as its
//     transaction is confirmed, so an interrupted run resumes where it stopped.
//   • The sender's wallet is the locker of every grant: after recoveryTime it
//     may take back whatever was never claimed.
//   • The report is computed from chain data only: what was allocated, what has
//     vested, what has left the grants (claimed), what is still locked, and
//     which positions are listed on the market.
//
// This module is browser-safe (no Node-only imports); the CLI does file I/O.

/** One CSV row: who gets a position, and how much it vests (base units). */
export type CampaignRow = { recipient: string; amount: bigint };

/** A vested asset id; `{ policyId: "", assetName: "" }` is ada. */
export type CampaignAsset = { policyId: string; assetName: string };

export type CampaignGrant = {
  recipient: string;
  /** Base units of the campaign asset, as a decimal string (JSON-safe). */
  amount: string;
  /** Position NFT asset name, once created. */
  position?: string;
  /** Creating transaction, once confirmed. */
  txHash?: string;
  /** Size of the signed creating transaction, in bytes. */
  sizeBytes?: number;
  /** Fee of the creating transaction, in lovelace. */
  fee?: string;
};

/** What a campaign is and how far its creation got. Saved as JSON. */
export type CampaignManifest = {
  version: 1;
  name: string;
  networkId: number;
  policyId: string;
  holderHash: string;
  vestingHash: string;
  locker: Credential;
  asset: CampaignAsset;
  startTime: number;
  endTime: number;
  recoveryTime: number;
  grants: CampaignGrant[];
};

const ADA: CampaignAsset = { policyId: "", assetName: "" };

/**
 * Parse campaign CSV. The header names the columns `address` and `amount`
 * (any order, any case; other columns are ignored). Blank lines and lines
 * starting with `#` are skipped. Amounts are whole base units (lovelace for
 * ada). Addresses must belong to `networkId`. Errors name the line.
 */
export function parseCampaignCsv(text: string, networkId: number): CampaignRow[] {
  const lines = text.split(/\r?\n/).map((line, i) => ({ line: line.trim(), no: i + 1 }));
  const content = lines.filter(({ line }) => line !== "" && !line.startsWith("#"));
  const header = content.shift();
  if (header === undefined) throw new Error("campaign CSV is empty");
  const columns = header.line.split(",").map((c) => c.trim().toLowerCase());
  const addressAt = columns.indexOf("address");
  const amountAt = columns.indexOf("amount");
  if (addressAt < 0 || amountAt < 0) {
    throw new Error(`line ${header.no}: the header must name the columns "address" and "amount"`);
  }
  const prefix = networkId === 1 ? "addr1" : "addr_test1";
  const rows = content.map(({ line, no }) => {
    const cells = line.split(",").map((c) => c.trim());
    const recipient = cells[addressAt] ?? "";
    const amount = cells[amountAt] ?? "";
    if (!recipient.startsWith(prefix)) {
      throw new Error(`line ${no}: "${recipient}" is not a ${prefix}… address`);
    }
    try {
      deserializeAddress(recipient);
    } catch {
      throw new Error(`line ${no}: "${recipient}" is not a valid address`);
    }
    if (!/^[0-9]+$/.test(amount) || BigInt(amount) === 0n) {
      throw new Error(`line ${no}: amount "${amount}" must be a positive whole number of base units`);
    }
    return { recipient, amount: BigInt(amount) };
  });
  if (rows.length === 0) throw new Error("campaign CSV has no rows");
  return rows;
}

export type CampaignTerms = {
  name: string;
  asset?: CampaignAsset;
  startTime: number;
  endTime: number;
  recoveryTime: number;
  locker: Credential;
};

/** A fresh manifest: every row pending. */
export function newCampaign(
  positions: Pick<PositionContract, "scripts" | "networkId">,
  rows: CampaignRow[],
  terms: CampaignTerms,
): CampaignManifest {
  if (!(terms.startTime < terms.endTime && terms.endTime < terms.recoveryTime)) {
    throw new Error("Invalid schedule: require startTime < endTime < recoveryTime");
  }
  return {
    version: 1,
    name: terms.name,
    networkId: positions.networkId,
    policyId: positions.scripts.policyId,
    holderHash: positions.scripts.holderHash,
    vestingHash: positions.scripts.vestingHash,
    locker: terms.locker,
    asset: terms.asset ?? ADA,
    startTime: terms.startTime,
    endTime: terms.endTime,
    recoveryTime: terms.recoveryTime,
    grants: rows.map((r) => ({ recipient: r.recipient, amount: r.amount.toString() })),
  };
}

/** Fee headroom per grant transaction used by `campaignNeeds` (lovelace). */
export const GRANT_FEE_ALLOWANCE = 1_000_000n;

/**
 * What the sender's wallet must hold to create the pending grants, per unit:
 * the vested amounts, each grant's ada floor, the ada sent with each NFT and
 * a fee allowance.
 */
export function campaignNeeds(m: CampaignManifest): Map<string, bigint> {
  const unit = assetUnit(m.asset);
  const needs = new Map<string, bigint>();
  const add = (u: string, q: bigint) => needs.set(u, (needs.get(u) ?? 0n) + q);
  for (const g of m.grants) {
    if (g.txHash !== undefined) continue;
    const amount = BigInt(g.amount);
    if (unit === "lovelace") {
      add("lovelace", amount > GRANT_MIN_LOVELACE ? amount : GRANT_MIN_LOVELACE);
    } else {
      add(unit, amount);
      add("lovelace", GRANT_MIN_LOVELACE);
    }
    add("lovelace", POSITION_OUTPUT_LOVELACE + GRANT_FEE_ALLOWANCE);
  }
  return needs;
}

export type CampaignRunInput = {
  positions: PositionContract;
  manifest: CampaignManifest;
  /** Sign and submit; resolve with the tx hash once it is confirmed. */
  submit: (built: BuiltTx) => Promise<string>;
  /** Called after each confirmed grant (save the manifest here). */
  onGrant?: (manifest: CampaignManifest, index: number) => void | Promise<void>;
};

/**
 * Create every pending grant of the campaign, one confirmed transaction at a
 * time. Grants that already have a txHash are skipped, so a rerun resumes.
 */
export async function runCampaign(input: CampaignRunInput): Promise<CampaignManifest> {
  const { positions, manifest } = input;
  if (manifest.policyId !== positions.scripts.policyId || manifest.holderHash !== positions.scripts.holderHash) {
    throw new Error("This campaign was made for another position deployment");
  }
  for (const [index, grant] of manifest.grants.entries()) {
    if (grant.txHash !== undefined) continue;
    const created = await positions.createGrant({
      vesting: [{ ...manifest.asset, total: BigInt(grant.amount) }],
      startTime: manifest.startTime,
      endTime: manifest.endTime,
      recoveryTime: manifest.recoveryTime,
      locker: manifest.locker,
      recipient: grant.recipient,
    });
    const txHash = await input.submit(created.built);
    const signed = created.built.signedTx ?? created.built.tx;
    grant.position = created.name;
    grant.txHash = txHash;
    grant.sizeBytes = signed.length / 2;
    grant.fee = created.built.fee.toString();
    await input.onGrant?.(manifest, index);
  }
  return manifest;
}

// ---------------------------------------------------------------- report

/**
 * Status of one campaign grant:
 *   pending  — not created yet;
 *   closed   — created, but no backed grant UTxO is left (fully claimed, or
 *              taken back by the locker after recoveryTime);
 *   otherwise the position health of its best grant UTxO.
 */
export type CampaignGrantStatus = "pending" | "closed" | HealthStatus;

export type CampaignGrantReport = {
  recipient: string;
  position: string | null;
  status: CampaignGrantStatus;
  allocated: bigint;
  vested: bigint;
  /** What has left the grant so far (capped at `allocated`). */
  claimed: bigint;
  /** What the grant UTxO still holds of the campaign asset. */
  locked: bigint;
  listed: boolean;
};

export type CampaignTotals = {
  grants: number;
  created: number;
  allocated: bigint;
  vested: bigint;
  claimed: bigint;
  locked: bigint;
  listed: number;
  /** Sum of `allocated` over the listed positions. */
  listedAllocated: bigint;
};

export type CampaignReport = { at: number; rows: CampaignGrantReport[]; totals: CampaignTotals };

/** Chain data a report needs: grant UTxOs per position, and listed positions. */
export type CampaignChain = { grants: Map<string, UTxO[]>; listed: Set<string> };

const quantityOf = (utxo: UTxO, unit: string): bigint =>
  utxo.output.amount.filter((a) => a.unit === unit).reduce((s, a) => s + BigInt(a.quantity), 0n);

const clamp = (x: bigint, lo: bigint, hi: bigint) => (x < lo ? lo : x > hi ? hi : x);

/** The campaign report at chain time `at`. Pure. */
export function campaignReport(m: CampaignManifest, chain: CampaignChain, at: number): CampaignReport {
  const unit = assetUnit(m.asset);
  const rows = m.grants.map((g): CampaignGrantReport => {
    const allocated = BigInt(g.amount);
    const vested = vestedQuantity(allocated, m.startTime, m.endTime, at);
    const position = g.position ?? null;
    if (position === null || g.txHash === undefined) {
      return { recipient: g.recipient, position, status: "pending", allocated, vested, claimed: 0n, locked: 0n, listed: false };
    }
    const health = positionHealth(chain.grants.get(position) ?? [], {
      positionName: position,
      holderHash: m.holderHash,
      vestingHash: m.vestingHash,
      now: at,
    });
    const backed = health.best !== null && health.status !== "Unbacked" ? health.best : null;
    const locked = backed === null ? 0n : quantityOf(backed.utxo, unit);
    // A small ada grant is locked with an ada floor, so more than `allocated`
    // may leave it; count at most `allocated` as claimed.
    const initial = unit === "lovelace" && allocated < GRANT_MIN_LOVELACE ? GRANT_MIN_LOVELACE : allocated;
    return {
      recipient: g.recipient,
      position,
      status: backed === null ? "closed" : backed.status,
      allocated,
      vested,
      claimed: clamp(initial - locked, 0n, allocated),
      locked,
      listed: chain.listed.has(position),
    };
  });
  const sum = (pick: (r: CampaignGrantReport) => bigint, rs = rows) => rs.reduce((s, r) => s + pick(r), 0n);
  const listedRows = rows.filter((r) => r.listed);
  return {
    at,
    rows,
    totals: {
      grants: rows.length,
      created: rows.filter((r) => r.status !== "pending").length,
      allocated: sum((r) => r.allocated),
      vested: sum((r) => r.vested),
      claimed: sum((r) => r.claimed),
      locked: sum((r) => r.locked),
      listed: listedRows.length,
      listedAllocated: sum((r) => r.allocated, listedRows),
    },
  };
}

/** Fetch the chain data for a campaign report. */
export async function readCampaignChain(
  provider: { fetchAddressUTxOs(address: string): Promise<UTxO[]> },
  m: CampaignManifest,
  listedPositions: Iterable<string> = [],
): Promise<CampaignChain> {
  const grants = new Map<string, UTxO[]>();
  for (const g of m.grants) {
    if (g.position === undefined) continue;
    grants.set(g.position, await provider.fetchAddressUTxOs(tagAddress(m.vestingHash, g.position, m.networkId)));
  }
  return { grants, listed: new Set(listedPositions) };
}

/** Parse a saved manifest, checking its shape. */
export function parseCampaignManifest(json: string): CampaignManifest {
  const m = JSON.parse(json) as CampaignManifest;
  const ok =
    m?.version === 1 &&
    typeof m.name === "string" &&
    typeof m.policyId === "string" &&
    typeof m.vestingHash === "string" &&
    typeof m.holderHash === "string" &&
    Number.isFinite(m.startTime) &&
    Number.isFinite(m.endTime) &&
    Number.isFinite(m.recoveryTime) &&
    Array.isArray(m.grants) &&
    m.grants.every((g) => typeof g.recipient === "string" && /^[0-9]+$/.test(g.amount));
  if (!ok) throw new Error("not a campaign manifest (version 1)");
  return m;
}
