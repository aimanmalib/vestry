// What a built transaction does, in terms a wallet holder can check before
// signing: what the wallet gains or loses, who else gets paid, which scripts
// run, and the network fee. Pure: it reads the fields of a Mesh BuiltTx.

import type { Amount } from "./chain";

type Value = { readonly lovelace: bigint; readonly [unit: string]: bigint };
type Out = { address: string; value: Value; label?: string; change?: true };

/** The parts of a Mesh BuiltTx the preview reads. */
export type BuiltLike = {
  txHash: string;
  fee: bigint;
  inputs: readonly { address: string; value: Value }[];
  outputs: readonly Out[];
  referenceInputs: readonly unknown[];
  redeemers: readonly { label?: string }[];
  validity?: { invalidBefore?: number; invalidHereafter?: number } | Record<string, unknown>;
};

export type Payee = { address: string; label: string | null; amounts: Amount[] };

export type TxPreview = {
  txHash: string;
  fee: bigint;
  /** Net change of the wallet per asset: received minus spent (fee included). */
  net: Amount[];
  /** Outputs to addresses that are not the wallet's (scripts, sellers, treasury). */
  payees: Payee[];
  /** Plutus scripts the transaction runs. */
  scriptRuns: number;
  /** Inputs read without being spent (Settings, the backing grant). */
  references: number;
};

function amounts(v: Value): Amount[] {
  return Object.entries(v)
    .filter(([, q]) => q !== 0n)
    .map(([unit, quantity]) => ({ unit, quantity }));
}

function add(into: Map<string, bigint>, v: Value, sign: 1n | -1n) {
  for (const [unit, q] of Object.entries(v)) into.set(unit, (into.get(unit) ?? 0n) + sign * q);
}

/** Lovelace first, then tokens in a stable order. */
const byUnit = (a: Amount, b: Amount) =>
  a.unit === b.unit ? 0 : a.unit === "lovelace" ? -1 : b.unit === "lovelace" ? 1 : a.unit < b.unit ? -1 : 1;

export function txPreview(built: BuiltLike, walletAddresses: readonly string[]): TxPreview {
  const mine = new Set(walletAddresses);
  const net = new Map<string, bigint>();
  for (const i of built.inputs) if (mine.has(i.address)) add(net, i.value, -1n);
  const payees: Payee[] = [];
  for (const o of built.outputs) {
    if (mine.has(o.address)) add(net, o.value, 1n);
    else payees.push({ address: o.address, label: o.label ?? null, amounts: amounts(o.value).sort(byUnit) });
  }
  return {
    txHash: built.txHash,
    fee: built.fee,
    net: [...net.entries()]
      .filter(([, q]) => q !== 0n)
      .map(([unit, quantity]) => ({ unit, quantity }))
      .sort(byUnit),
    payees,
    scriptRuns: built.redeemers.length,
    references: built.referenceInputs.length,
  };
}
