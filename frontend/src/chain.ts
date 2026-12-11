// Chain reads for the app. Everything protocol-specific (script hashes,
// datum decoding, position health) comes from the vestry-off-chain library;
// this module only gathers UTxOs and shapes them for the views. No wallet is
// needed to read.

import type { UTxO } from "@meshsdk/core";
import {
  coversBacking,
  decodeListing,
  decodeSettings,
  findSettingsUtxo,
  hasBundledBlueprint,
  listingValue,
  marketScripts,
  positionHealth,
  positionScripts,
  settingsRefFor,
  tagAddress,
  type GrantReport,
  type Listing,
  type ListingValue,
  type PositionReport,
  type SettingsDeployment,
  type SettingsRef,
  type SettingsState,
} from "vestry-off-chain";

/** The reads the app needs; every Mesh provider has `fetchAddressUTxOs`. */
export type ChainReader = {
  fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]>;
  /** POSIX ms "now" of the chain tip. */
  now(): Promise<number>;
};

export type ProtocolAddresses = {
  policyId: string;
  holderHash: string;
  vestingHash: string;
  marketAddress: string;
  settings: SettingsRef;
  /** The market script's buyer window (ms); undefined = library default. */
  buyerWindowMs?: number;
};

/** Every script address of a deployment, derived from the bundled blueprint. */
export function protocolAddresses(
  settings: SettingsDeployment,
  networkId: number,
  buyerWindowMs?: number,
): ProtocolAddresses | null {
  if (!hasBundledBlueprint()) return null;
  const positions = positionScripts();
  const settingsRef = settingsRefFor(settings, networkId);
  return {
    policyId: positions.policyId,
    holderHash: positions.holderHash,
    vestingHash: positions.vestingHash,
    marketAddress: marketScripts(settingsRef, positions, networkId, buyerWindowMs).address,
    settings: settingsRef,
    buyerWindowMs,
  };
}

/** Where a grant stands on its linear schedule at `now`. */
export type Schedule = {
  start: number;
  end: number;
  recovery: number;
  /** 0 … 1, the share vested by `now`. */
  vested: number;
};

export function scheduleOf(grant: GrantReport | null, now: number): Schedule | null {
  const d = grant?.datum;
  if (!d) return null;
  const span = d.endTime - d.startTime;
  const raw = span <= 0 ? (now >= d.endTime ? 1 : 0) : (now - d.startTime) / span;
  return { start: d.startTime, end: d.endTime, recovery: d.recoveryTime, vested: Math.min(1, Math.max(0, raw)) };
}

/** An amount of one asset ("lovelace" or a policy id + hex name). */
export type Amount = { unit: string; quantity: bigint };

/** What the backing grant still holds, per asset (the NFT's real value). */
export function grantHoldings(grant: GrantReport | null): Amount[] {
  if (!grant) return [];
  return grant.utxo.output.amount.map((a) => ({ unit: a.unit, quantity: BigInt(a.quantity) }));
}

/** What the grant vests in total, per asset, from its datum. */
export function grantTotals(grant: GrantReport | null): Amount[] {
  if (!grant?.datum) return [];
  return grant.datum.vesting.map((v) => ({
    unit: v.policyId === "" ? "lovelace" : v.policyId + v.assetName,
    quantity: v.total,
  }));
}

export type MarketRow = {
  name: string;
  listing: Listing;
  ref: { txHash: string; outputIndex: number };
  /** The listing UTxO itself, spent by Buy. */
  utxo: UTxO;
  health: PositionReport;
  schedule: Schedule | null;
  /** Does the grant still hold the listing's minimum backing? */
  backed: boolean;
  /** The price against what the grant holds, or null when it cannot be stated. */
  value: ListingValue | null;
};

export type PositionRow = {
  name: string;
  health: PositionReport;
  schedule: Schedule | null;
  /** The wallet's own listing of this position, if any. */
  listing: Listing | null;
  /** Its UTxO, spent by Cancel. */
  listingUtxo: UTxO | null;
};

async function healthOf(reader: ChainReader, a: ProtocolAddresses, name: string, now: number, warnMs: number) {
  const utxos = await reader.fetchAddressUTxOs(tagAddress(a.vestingHash, name, 0));
  return positionHealth(utxos, {
    positionName: name,
    holderHash: a.holderHash,
    vestingHash: a.vestingHash,
    now,
    recoveryWarningMs: warnMs,
  });
}

/** Decode the listings in `utxos`, skipping anything that is not one. */
export function listingsIn(utxos: UTxO[], policyId: string, networkId: number) {
  const found: { utxo: UTxO; listing: Listing }[] = [];
  for (const utxo of utxos) {
    if (!utxo.output.plutusData) continue;
    try {
      const listing = decodeListing(utxo.output.plutusData, networkId);
      const unit = listing.policyId + listing.positionName;
      if (listing.policyId === policyId && utxo.output.amount.some((x) => x.unit === unit)) {
        found.push({ utxo, listing });
      }
    } catch {
      // not a listing
    }
  }
  return found;
}

const STATUS_ORDER = { Healthy: 0, RecoverySoon: 1, Underfunded: 2, Unbacked: 3 } as const;

/** Every open listing with its backing grant's health, healthiest and cheapest first. */
export async function readMarket(
  reader: ChainReader,
  a: ProtocolAddresses,
  networkId: number,
  warnMs: number,
): Promise<{ now: number; rows: MarketRow[] }> {
  const [now, utxos] = await Promise.all([reader.now(), reader.fetchAddressUTxOs(a.marketAddress)]);
  const found = listingsIn(utxos, a.policyId, networkId);
  const rows = await Promise.all(
    found.map(async ({ utxo, listing }): Promise<MarketRow> => {
      const health = await healthOf(reader, a, listing.positionName, now, warnMs);
      return {
        name: listing.positionName,
        listing,
        ref: utxo.input,
        utxo,
        health,
        schedule: scheduleOf(health.best, now),
        backed: health.best !== null && coversBacking(health.best.utxo, listing.minBacking),
        value: listingValue(health.best, listing.priceLovelace, now),
      };
    }),
  );
  rows.sort(
    (x, y) =>
      STATUS_ORDER[x.health.status] - STATUS_ORDER[y.health.status] ||
      Number(x.listing.priceLovelace - y.listing.priceLovelace),
  );
  return { now, rows };
}

/** Position NFT names among a wallet's assets. */
export function positionNamesIn(units: string[], policyId: string): string[] {
  return [...new Set(units.filter((u) => u.startsWith(policyId) && u.length > policyId.length))].map((u) =>
    u.slice(policyId.length),
  );
}

/**
 * The wallet's positions: NFTs it holds, plus positions it has listed (the
 * NFT then sits at the market, paid out to one of the wallet's addresses).
 */
export async function readPositions(
  reader: ChainReader,
  a: ProtocolAddresses,
  networkId: number,
  warnMs: number,
  wallet: { units: string[]; addresses: string[] },
): Promise<{ now: number; rows: PositionRow[] }> {
  const [now, marketUtxos] = await Promise.all([reader.now(), reader.fetchAddressUTxOs(a.marketAddress)]);
  const mine = new Set(wallet.addresses);
  const listed = listingsIn(marketUtxos, a.policyId, networkId).filter((l) => mine.has(l.listing.sellerPayout));
  const names = [...new Set([...positionNamesIn(wallet.units, a.policyId), ...listed.map((l) => l.listing.positionName)])];
  const rows = await Promise.all(
    names.map(async (name): Promise<PositionRow> => {
      const health = await healthOf(reader, a, name, now, warnMs);
      const own = listed.find((l) => l.listing.positionName === name);
      return {
        name,
        health,
        schedule: scheduleOf(health.best, now),
        listing: own?.listing ?? null,
        listingUtxo: own?.utxo ?? null,
      };
    }),
  );
  return { now, rows };
}

/** The live protocol settings (fee, pause flag) and any pending change, or null when not on chain. */
export async function readSettings(
  reader: ChainReader,
  a: ProtocolAddresses,
  networkId: number,
): Promise<SettingsState | null> {
  const utxo = await findSettingsUtxo(reader as never, a.settings);
  if (!utxo?.output.plutusData) return null;
  return decodeSettings(utxo.output.plutusData, networkId).state;
}
