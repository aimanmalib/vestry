// The on-chain deployment the app reads: `deployments/<network>.json` at the
// repository root, written when the protocol is deployed. It may be absent
// (nothing deployed on that network yet); the app then says so instead of
// failing.
//
// Expected shape (extra fields are ignored):
//   { "network": "preprod",
//     "settings": { "seedUtxo": { "txHash": "…", "outputIndex": 0 },
//                   "admin": "…", "applyDelay": 600000 },  // or "authKeyHash"
//     "market": { "buyerWindowMs": 604800000 },        // optional
//     "txs": { "settings": "<64 hex>", … } }           // optional
// `market.buyerWindowMs` is the market script's buyer window; when absent the
// library default applies. `txs` names the transactions that set the
// deployment up; the Market page links them. Entries that are not a 64-hex
// hash are dropped.

import type { SettingsDeployment } from "vestry-off-chain";

export type Deployment = {
  network: string;
  settings: SettingsDeployment;
  market?: { buyerWindowMs: number };
  txs: { label: string; hash: string }[];
};

const HEX = (n: number) => new RegExp(`^[0-9a-f]{${n}}$`);

/** Validate a parsed deployment record; null when it is not one. */
export function parseDeployment(raw: unknown): Deployment | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const s = r.settings as Record<string, unknown> | undefined;
  const seed = s?.seedUtxo as Record<string, unknown> | undefined;
  if (typeof r.network !== "string" || !s || !seed) return null;
  if (typeof seed.txHash !== "string" || !HEX(64).test(seed.txHash)) return null;
  if (!Number.isInteger(seed.outputIndex) || (seed.outputIndex as number) < 0) return null;
  // `admin` is the committed name of the Settings key hash; `authKeyHash` the library's.
  const admin = s.authKeyHash ?? s.admin;
  if (typeof admin !== "string" || !HEX(56).test(admin)) return null;
  if (!Number.isInteger(s.applyDelay) || (s.applyDelay as number) < 0) return null;
  const m = r.market as Record<string, unknown> | undefined;
  if (m !== undefined && (!Number.isSafeInteger(m?.buyerWindowMs) || (m.buyerWindowMs as number) < 0)) return null;
  return {
    network: r.network,
    settings: {
      seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex as number },
      authKeyHash: admin,
      applyDelay: s.applyDelay as number,
    },
    ...(m !== undefined ? { market: { buyerWindowMs: m.buyerWindowMs as number } } : {}),
    txs: txsOf(r.txs),
  };
}

function txsOf(raw: unknown): { label: string; hash: string }[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>).flatMap(([label, hash]) =>
    typeof hash === "string" && HEX(64).test(hash) ? [{ label, hash }] : [],
  );
}

/** Pick the record for `network` from files keyed by path. */
export function pickDeployment(files: Record<string, unknown>, network: string): Deployment | null {
  for (const [path, mod] of Object.entries(files)) {
    if (!path.endsWith(`/${network}.json`)) continue;
    const raw = (mod as { default?: unknown }).default ?? mod;
    const d = parseDeployment(raw);
    if (d && d.network === network) return d;
  }
  return null;
}

/** Deployment records bundled at build time. */
export const deploymentFiles: Record<string, unknown> = import.meta.glob("../../deployments/*.json", {
  eager: true,
});
