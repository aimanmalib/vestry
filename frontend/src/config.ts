// App configuration, resolved from Vite env vars (see .env.example). Every
// value that can change between deployments lives here or in the env, not in
// components. Pure: `resolveConfig` takes the env object, so it is testable.

export type Network = "preprod" | "preview" | "devnet";

import type { ExampleListingConfig } from "./example";

export type ProviderConfig =
  | {
      kind: "blockfrost";
      url: string;
      label: string;
      /** Blockfrost project id, sent as the `project_id` header. Demeter keys ride in the URL instead. */
      projectId?: string;
    }
  | { kind: "yaci"; url: string; label: string }
  | { kind: "koios"; url: string; label: string };

export type AppConfig = {
  network: Network;
  /** 0 on every test network. */
  networkId: 0;
  provider: ProviderConfig;
  /** Set when a keyed provider refused the first read and the app reads public Koios instead. */
  fallbackFrom?: string;
  /** Wait this long for a keyed provider's first read before falling back (ms). */
  providerProbeMs: number;
  /** Base URL of the block explorer; `txUrl` / `addressUrl` build links. */
  explorerUrl: string;
  /** Positions this close to their recovery time are flagged (ms). */
  recoveryWarningMs: number;
  /** How often the market view re-reads the chain (ms). */
  refreshMs: number;
  /** Source of the code, linked from the footer. */
  repoUrl: string;
  /** The protocol specification, linked from the footer. */
  specUrl: string;
  /** The recorded proof run on preprod (every transaction and refused attack), linked from the hero. */
  proofUrl: string;
  /** Invariants (spec ids, lower case) summarised on the Market page. */
  marketGuarantees: readonly Invariant[];
  /** Choices offered when creating a grant (ms). */
  grant: GrantPresets;
  /** tVEST minted by one press of "Mint demo token" (smallest units). */
  demoMintAmount: bigint;
  /** Give up waiting for a submitted transaction after this long (ms). */
  inclusionTimeoutMs: number;
  /**
   * A wallet's own view of its UTxOs can trail the chain by a block or two
   * (Lace does). Claim, List and Close wait this long for the wallet to show
   * the position NFT before building without it (ms).
   */
  walletSyncWaitMs: number;
  /** The illustrative row shown while nothing is listed. */
  exampleListing: ExampleListingConfig;
};

export type GrantPresets = {
  /** Start offsets from now. */
  starts: number[];
  /** Schedule lengths, start to end. */
  durations: number[];
  /** Recovery time = end + this. */
  recoveryAfterEndMs: number;
};

export type Invariant = "i1" | "i2" | "i3" | "i4" | "i5" | "i6" | "i7" | "i8" | "i9";

export type EnvInput = Partial<Record<string, string | undefined>>;

/**
 * Per-network defaults. Public endpoints only: no key ships in a build.
 * Koios is read through the app's own origin (`/koios/<network>`): public
 * Koios answers the CORS preflight but not the request itself, so a browser
 * cannot read it directly. The Vite dev and preview servers and the hosted
 * nginx forward that path to `KOIOS_UPSTREAMS`.
 */
export const NETWORK_DEFAULTS: Record<Network, { koiosUrl: string; explorerUrl: string }> = {
  preprod: {
    koiosUrl: "/koios/preprod",
    explorerUrl: "https://preprod.cardanoscan.io",
  },
  preview: {
    koiosUrl: "/koios/preview",
    explorerUrl: "https://preview.cardanoscan.io",
  },
  // A local Yaci DevKit devnet: no Koios, no public explorer.
  devnet: { koiosUrl: "", explorerUrl: "" },
};

export { KOIOS_UPSTREAMS } from "./koiosUpstreams";

/** The Yaci DevKit store when a devnet build names none. */
export const DEVNET_STORE_URL = "http://localhost:8080/api/v1/";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const APP_DEFAULTS = {
  recoveryWarningMs: 7 * DAY,
  refreshMs: 30_000,
  repoUrl: "https://github.com/aimanmalib/vestry",
  specUrl: "https://github.com/aimanmalib/vestry/blob/master/spec/vestry.md",
  proofUrl: "https://github.com/aimanmalib/vestry/blob/master/docs/preprod-proof.md",
  marketGuarantees: ["i1", "i5", "i6", "i7", "i9"] as const,
  grant: {
    starts: [0, 10 * MINUTE, HOUR, DAY],
    durations: [10 * MINUTE, HOUR, DAY, 30 * DAY, 365 * DAY],
    recoveryAfterEndMs: 30 * DAY,
  },
  demoMintAmount: 1_000_000n,
  inclusionTimeoutMs: 180_000,
  walletSyncWaitMs: 90_000,
  providerProbeMs: 8_000,
  exampleListing: {
    holdsLovelace: 1_000_000_000n,
    priceLovelace: 820_000_000n,
    startedAgoMs: 120 * DAY,
    durationMs: 365 * DAY,
    recoveryAfterEndMs: 30 * DAY,
    maxFeeBps: 100,
  },
};

const NETWORKS: Network[] = ["preprod", "preview", "devnet"];

const clean = (v: string | undefined) => (v ?? "").trim();
const noSlash = (url: string) => url.replace(/\/+$/, "");

/**
 * Demeter's Blockfrost-compatible keys start `dmtr_` (or `blockfrost1` for
 * older ones). The cardano-init scaffold passes either kind of key in
 * `VITE_BLOCKFROST_PROJECT_ID`, so the prefix decides where it goes.
 */
export const isDemeterKey = (key: string) => key.startsWith("dmtr_") || key.startsWith("blockfrost1");

const demeterUrl = (key: string, network: Network) => `https://${key}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

export function resolveConfig(env: EnvInput): AppConfig {
  const asked = clean(env.VITE_CARDANO_NETWORK);
  const network: Network = (NETWORKS as string[]).includes(asked) ? (asked as Network) : "preprod";
  const defaults = NETWORK_DEFAULTS[network];

  const demeter = clean(env.VITE_DEMETER_API_KEY);
  const blockfrost = clean(env.VITE_BLOCKFROST_PROJECT_ID);
  const blockfrostUrl = noSlash(clean(env.VITE_BLOCKFROST_URL));
  const yaci = clean(env.VITE_YACI_URL);
  const koios = clean(env.VITE_KOIOS_URL);

  let provider: ProviderConfig;
  const demeterKey = demeter || (isDemeterKey(blockfrost) ? blockfrost : "");
  if (demeterKey) {
    provider = { kind: "blockfrost", url: blockfrostUrl || demeterUrl(demeterKey, network), label: "Demeter" };
  } else if (blockfrost) {
    provider = {
      kind: "blockfrost",
      url: blockfrostUrl || `https://cardano-${network}.blockfrost.io/api/v0`,
      label: "Blockfrost",
      projectId: blockfrost,
    };
  } else if (yaci || network === "devnet") {
    provider = { kind: "yaci", url: yaci || DEVNET_STORE_URL, label: "Yaci DevKit" };
  } else {
    provider = { kind: "koios", url: noSlash(koios || defaults.koiosUrl), label: "Koios" };
  }

  return {
    network,
    networkId: 0,
    provider,
    explorerUrl: noSlash(clean(env.VITE_EXPLORER_URL) || defaults.explorerUrl),
    ...APP_DEFAULTS,
  };
}

/** The same config reading public Koios, after a keyed provider refused (none on devnet). */
export function keylessFallback(c: AppConfig): AppConfig {
  if (c.provider.kind !== "blockfrost" || c.network === "devnet") return c;
  return {
    ...c,
    provider: { kind: "koios", url: NETWORK_DEFAULTS[c.network].koiosUrl, label: "Koios" },
    fallbackFrom: c.provider.label,
  };
}

// Explorer links; null when the network has no explorer (devnet).
const link = (c: AppConfig, path: string) => (c.explorerUrl ? `${c.explorerUrl}/${path}` : null);
export const txUrl = (c: AppConfig, hash: string) => link(c, `transaction/${hash}`);
export const addressUrl = (c: AppConfig, address: string) => link(c, `address/${address}`);
export const tokenUrl = (c: AppConfig, unit: string) => link(c, `token/${unit}`);
export const policyUrl = (c: AppConfig, policyId: string) => link(c, `tokenPolicy/${policyId}`);

/**
 * The app's config. `let` so `applyKeylessFallback` (run once in main.tsx,
 * before the first render) can swap the provider for every importer.
 */
export let config: AppConfig = resolveConfig(import.meta.env as EnvInput);

export function applyKeylessFallback(): void {
  config = keylessFallback(config);
}
