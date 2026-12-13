// The hero's date slider: pick a day, see what an ada listing's grant lets its
// buyer claim by then, and how the price compares with that. Pure; tested.
//
// Linear Vesting keeps `total × (1 − vested(t))` locked at time t, so what the
// holder can claim at t is what the grant holds minus that, floored at zero.

const DAY_MS = 24 * 60 * 60 * 1000;
const BPS = 10_000n;

export type ScrubGrant = {
  start: number;
  end: number;
  /** Lovelace the schedule vests in total (from the datum). */
  total: bigint;
  /** Lovelace the grant UTxO holds now. */
  held: bigint;
  price: bigint;
};

export type ScrubPoint = {
  at: number;
  /** 0 … 1, the share of the schedule unlocked at `at`. */
  vested: number;
  /** Lovelace claimable at `at`. */
  claimable: bigint;
  /** `(claimable − price) / claimable` in bps, truncated; null while nothing is claimable. */
  discountBps: number | null;
};

/** The ada grant behind a listing, or null for token grants and unread grants. */
export function scrubGrant(row: {
  value: { kind: string; valueLovelace?: bigint; priceLovelace: bigint } | null;
  health: { best: { datum: { startTime: number; endTime: number; vesting: { policyId: string; assetName: string; total: bigint }[] } | null } | null };
}): ScrubGrant | null {
  const v = row.value;
  const d = row.health.best?.datum;
  if (!v || v.kind !== "ada" || v.valueLovelace === undefined || !d) return null;
  const total = d.vesting.filter((a) => a.policyId === "" && a.assetName === "").reduce((s, a) => s + a.total, 0n);
  if (total <= 0n || d.endTime <= d.startTime) return null;
  return { start: d.startTime, end: d.endTime, total, held: v.valueLovelace, price: v.priceLovelace };
}

function vestedAt(g: ScrubGrant, t: number): number {
  return Math.min(1, Math.max(0, (t - g.start) / (g.end - g.start)));
}

/** Locked lovelace at `t`, rounded up as the validator does: a claim never overstates. */
function lockedAt(g: ScrubGrant, t: number): bigint {
  const v = vestedAt(g, t);
  if (v >= 1) return 0n;
  const ppm = BigInt(Math.floor(v * 1_000_000));
  return (g.total * (1_000_000n - ppm) + 999_999n) / 1_000_000n;
}

export function scrubAt(g: ScrubGrant, t: number): ScrubPoint {
  const locked = lockedAt(g, t);
  const claimable = g.held > locked ? g.held - locked : 0n;
  return {
    at: t,
    vested: vestedAt(g, t),
    claimable,
    discountBps: claimable > 0n ? Number(((claimable - g.price) * BPS) / claimable) : null,
  };
}

/** Whole days from `now` to the schedule's end, at least 0: the slider's range. */
export function scrubDays(g: ScrubGrant, now: number): number {
  return Math.max(0, Math.ceil((g.end - now) / DAY_MS));
}

/** The instant `days` whole days after `now`, capped at the schedule's end. */
export function scrubTime(g: ScrubGrant, now: number, days: number): number {
  return Math.min(g.end, now + days * DAY_MS);
}

/**
 * First instant the claimable amount reaches the price, or null when the grant
 * never holds enough. Once `held ≥ price`, claimable grows linearly to `held`.
 */
export function breakEven(g: ScrubGrant, now: number): number | null {
  if (g.held < g.price) return null;
  if (scrubAt(g, now).claimable >= g.price) return now;
  // held − total × (1 − v) = price  ⇒  v = 1 − (held − price) / total
  const v = 1 - Number(g.held - g.price) / Number(g.total);
  const t = Math.ceil(g.start + Math.min(1, Math.max(0, v)) * (g.end - g.start));
  return Math.max(now, Math.min(g.end, t));
}
