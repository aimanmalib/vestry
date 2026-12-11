import { deserializeAddress, deserializeDatum, type UTxO } from "@meshsdk/core";
import {
  type Credential,
  requiredRemainder,
  type VestedAsset,
  type VestingDatum,
} from "@contracts-library/meshjs";

// Position health: does a grant UTxO really back a position NFT, and how
// well? Pure functions over chain data, shared by the CLI and the frontend.
// They answer the questions a buyer has before paying for a position:
//
//   • Unbacked      — the UTxO is not a real grant for this position: wrong
//                     script, wrong tag, no or malformed datum, a beneficiary
//                     other than the position holder, a holder-owned locker,
//                     or a broken schedule. Also: no grant UTxO at all.
//   • Underfunded   — a real grant, but it holds less than the schedule says
//                     must still be locked now. Partial claims would fail.
//   • RecoverySoon  — a real, funded grant whose recovery time (after which
//                     the locker may take back the remainder) is near.
//   • Healthy       — none of the above.
//
// Reasons are short codes, not sentences, so a frontend can translate them.

export type HealthStatus = "Healthy" | "RecoverySoon" | "Underfunded" | "Unbacked";

export type HealthReason =
  | "no-grant"
  | "wrong-script"
  | "wrong-tag"
  | "no-inline-datum"
  | "bad-datum"
  | "beneficiary-not-holder"
  | "locker-is-holder"
  | "bad-schedule"
  | "short-value"
  | "recovery-soon";

/**
 * The buyer window: how long a buyer is guaranteed to claim before the grant's
 * locker may recover it. It is a parameter of the `market` script (a Buy needs
 * `recoveryTime >= max(endTime, latest) + window`), so changing it changes the
 * market address. 7 days.
 */
export const DEFAULT_BUYER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Default warning window before `recoveryTime`: the buyer window. */
export const DEFAULT_RECOVERY_WARNING_MS = DEFAULT_BUYER_WINDOW_MS;

/**
 * Does a grant ending at `endTime` and recoverable from `recoveryTime` leave
 * `windowMs` after the later of `endTime` and `at`? Mirrors
 * `leaves_buyer_window` in on-chain/lib/vestry/market.ak.
 */
export function leavesBuyerWindow(endTime: number, recoveryTime: number, at: number, windowMs: number): boolean {
  return recoveryTime >= Math.max(endTime, at) + windowMs;
}

export type HealthContext = {
  /** Hex asset name of the position NFT (= the tag stake credential). */
  positionName: string;
  /** Script hash of the global position holder (the grant's beneficiary). */
  holderHash: string;
  /** Script hash of the library's linear vesting validator. */
  vestingHash: string;
  /** POSIX ms to evaluate at (use chain time, not the local clock). */
  now: number;
  /**
   * Warn when `recoveryTime - max(endTime, now)` is below this: the holder
   * would have less than this to claim the rest. Default 7 days.
   */
  recoveryWarningMs?: number;
};

export type GrantReport = {
  status: HealthStatus;
  reasons: HealthReason[];
  utxo: UTxO;
  datum: VestingDatum | null;
  /** Quantity that must still be locked at `now`, per asset. */
  required: VestedAsset[];
  /** Quantity claimable at `now` (held minus required, floored at 0). */
  claimable: VestedAsset[];
  /** Milliseconds until `recoveryTime` (negative once passed). */
  msToRecovery: number | null;
};

export type PositionReport = {
  status: HealthStatus;
  /** Reasons behind `status` ("no-grant" when there is no UTxO at all). */
  reasons: HealthReason[];
  /** The grant the status describes (the healthiest one), if any. */
  best: GrantReport | null;
  grants: GrantReport[];
};

const RANK: Record<HealthStatus, number> = {
  Healthy: 3,
  RecoverySoon: 2,
  Underfunded: 1,
  Unbacked: 0,
};

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  list?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
};

function constrIndex(value: PlutusJson | undefined): number | null {
  const index = value?.constructor;
  return typeof index === "number" || typeof index === "bigint" ? Number(index) : null;
}

const HASH28 = /^[0-9a-f]{56}$/;

function decodeCredential(value: PlutusJson | undefined): Credential {
  const index = constrIndex(value);
  const hash = value?.fields?.[0]?.bytes;
  if ((index !== 0 && index !== 1) || value?.fields?.length !== 1 || !hash || !HASH28.test(hash)) {
    throw new Error("bad credential");
  }
  return { kind: index === 0 ? "key" : "script", hash };
}

function decodeInt(value: PlutusJson | undefined): bigint {
  if (value?.int === undefined) throw new Error("bad int");
  return BigInt(value.int);
}

function decodeTime(value: PlutusJson | undefined): number {
  const t = decodeInt(value);
  if (t < 0n || t > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("bad time");
  return Number(t);
}

/**
 * Decode a library `VestingDatum` from inline datum CBOR:
 * `Constr 0 [beneficiary, locker, [Constr 0 [policy, name, total]], start, end, recovery]`.
 * Throws on any other shape.
 */
export function decodeVestingDatum(datumCbor: string): VestingDatum {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  if (constrIndex(json) !== 0 || json.fields?.length !== 6) throw new Error("bad datum");
  const [beneficiary, locker, vesting, start, end, recovery] = json.fields;
  const items = vesting?.list;
  if (!Array.isArray(items)) throw new Error("bad datum");
  return {
    beneficiary: decodeCredential(beneficiary),
    locker: decodeCredential(locker),
    vesting: items.map((item) => {
      const [policy, name, total] = item.fields ?? [];
      if (constrIndex(item) !== 0 || item.fields?.length !== 3) throw new Error("bad asset");
      if (policy?.bytes === undefined || name?.bytes === undefined) throw new Error("bad asset");
      return { policyId: policy.bytes, assetName: name.bytes, total: decodeInt(total) };
    }),
    startTime: decodeTime(start),
    endTime: decodeTime(end),
    recoveryTime: decodeTime(recovery),
  };
}

/** The Mesh asset unit of a vested asset ("lovelace" for ada). */
export function assetUnit(a: { policyId: string; assetName: string }): string {
  return a.policyId === "" && a.assetName === "" ? "lovelace" : a.policyId + a.assetName;
}

function heldQuantity(utxo: UTxO, unit: string): bigint {
  return utxo.output.amount
    .filter((a) => a.unit === unit)
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
}

/** Report on one UTxO claimed to back the position `ctx.positionName`. */
export function grantHealth(utxo: UTxO, ctx: HealthContext): GrantReport {
  const reasons: HealthReason[] = [];
  const report = (datum: VestingDatum | null, extra: Partial<GrantReport> = {}): GrantReport => {
    const status: HealthStatus = reasons.some((r) => r !== "short-value" && r !== "recovery-soon")
      ? "Unbacked"
      : reasons.includes("short-value")
        ? "Underfunded"
        : reasons.includes("recovery-soon")
          ? "RecoverySoon"
          : "Healthy";
    return {
      status,
      reasons,
      utxo,
      datum,
      required: [],
      claimable: [],
      msToRecovery: null,
      ...extra,
    };
  };

  let address: ReturnType<typeof deserializeAddress>;
  try {
    address = deserializeAddress(utxo.output.address);
  } catch {
    reasons.push("wrong-script");
    return report(null);
  }
  if (address.scriptHash !== ctx.vestingHash) reasons.push("wrong-script");
  if (address.stakeScriptCredentialHash !== ctx.positionName) reasons.push("wrong-tag");

  if (!utxo.output.plutusData) {
    reasons.push("no-inline-datum");
    return report(null);
  }
  let datum: VestingDatum;
  try {
    datum = decodeVestingDatum(utxo.output.plutusData);
  } catch {
    reasons.push("bad-datum");
    return report(null);
  }

  const holder: Credential = { kind: "script", hash: ctx.holderHash };
  const same = (a: Credential, b: Credential) => a.kind === b.kind && a.hash === b.hash;
  if (!same(datum.beneficiary, holder)) reasons.push("beneficiary-not-holder");
  if (same(datum.locker, holder)) reasons.push("locker-is-holder");
  if (!(datum.startTime < datum.endTime && datum.endTime < datum.recoveryTime)) {
    reasons.push("bad-schedule");
    return report(datum);
  }

  const required = requiredRemainder(datum, ctx.now);
  if (required.some((a) => heldQuantity(utxo, assetUnit(a)) < a.total)) {
    reasons.push("short-value");
  }
  const claimable = datum.vesting
    .map((a) => {
      const req = required.find((r) => assetUnit(r) === assetUnit(a))?.total ?? 0n;
      const free = heldQuantity(utxo, assetUnit(a)) - req;
      return { ...a, total: free > 0n ? free : 0n };
    })
    .filter((a) => a.total > 0n);

  const msToRecovery = datum.recoveryTime - ctx.now;
  if (!leavesBuyerWindow(datum.endTime, datum.recoveryTime, ctx.now, ctx.recoveryWarningMs ?? DEFAULT_RECOVERY_WARNING_MS)) {
    reasons.push("recovery-soon");
  }
  return report(datum, { required, claimable, msToRecovery });
}

/**
 * Report on every UTxO offered as backing for a position; the position's status
 * is that of its healthiest grant. Anyone can send an extra UTxO to a tag
 * address, so one bad UTxO must not hide a good one.
 */
export function positionHealth(utxos: UTxO[], ctx: HealthContext): PositionReport {
  const grants = utxos.map((u) => grantHealth(u, ctx));
  if (grants.length === 0) {
    return { status: "Unbacked", reasons: ["no-grant"], best: null, grants };
  }
  const best = grants.reduce((a, b) => (RANK[b.status] > RANK[a.status] ? b : a));
  return { status: best.status, reasons: best.reasons, best, grants };
}
