// The "Create grant" form as data: what the holder picks, checked and turned
// into the off-chain library's GrantTerms. Pure, so every rule is tested.

import type { GrantTerms } from "vestry-off-chain";

import type { GrantPresets } from "./config";

/** "lovelace" or a token unit (policy id + hex asset name). */
export type GrantForm = {
  unit: string;
  /** As typed: ADA with up to 6 decimals, or a whole token count. */
  amount: string;
  startOffsetMs: number;
  durationMs: number;
  /** Bech32 address of the first holder; blank = the connected wallet. */
  recipient: string;
};

export type GrantError = "amount" | "recipient";

/** Parse a decimal ADA string to lovelace; null when malformed or not positive. */
export function parseAda(text: string): bigint | null {
  const m = /^\s*(\d+)(?:\.(\d{1,6}))?\s*$/.exec(text);
  if (!m) return null;
  const v = BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0") || "0");
  return v > 0n ? v : null;
}

/** Parse a whole positive token count; null otherwise. */
export function parseCount(text: string): bigint | null {
  const m = /^\s*(\d+)\s*$/.exec(text);
  if (!m) return null;
  const v = BigInt(m[1]);
  return v > 0n ? v : null;
}

const ADDRESS = /^addr(_test)?1[02-9ac-hj-np-z]{20,}$/;

export function defaultForm(presets: GrantPresets): GrantForm {
  return {
    unit: "lovelace",
    amount: "",
    startOffsetMs: presets.starts[0] ?? 0,
    durationMs: presets.durations[0] ?? 600_000,
    recipient: "",
  };
}

/**
 * The terms to build, or the first field that is wrong. `now` is the chain
 * time; a start of "now" is backdated a minute so the first claim can follow
 * right away.
 */
export function grantTerms(
  form: GrantForm,
  now: number,
  presets: GrantPresets,
): { ok: true; terms: GrantTerms } | { ok: false; error: GrantError } {
  const total = form.unit === "lovelace" ? parseAda(form.amount) : parseCount(form.amount);
  if (total === null) return { ok: false, error: "amount" };
  const recipient = form.recipient.trim();
  if (recipient !== "" && !ADDRESS.test(recipient)) return { ok: false, error: "recipient" };
  const startTime = form.startOffsetMs === 0 ? now - 60_000 : now + form.startOffsetMs;
  const endTime = startTime + form.durationMs;
  const policyId = form.unit === "lovelace" ? "" : form.unit.slice(0, 56);
  const assetName = form.unit === "lovelace" ? "" : form.unit.slice(56);
  return {
    ok: true,
    terms: {
      vesting: [{ policyId, assetName, total }],
      startTime,
      endTime,
      recoveryTime: endTime + presets.recoveryAfterEndMs,
      ...(recipient ? { recipient } : {}),
    },
  };
}

/** A preset length as words: "10 min", "1 hour", "30 days". */
export function spanLabel(ms: number): { n: number; unit: "minute" | "hour" | "day" } {
  if (ms % 86_400_000 === 0) return { n: ms / 86_400_000, unit: "day" };
  if (ms % 3_600_000 === 0) return { n: ms / 3_600_000, unit: "hour" };
  return { n: Math.round(ms / 60_000), unit: "minute" };
}
