import {
  applyParamsToScript,
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  mConStr0,
  mConStr1,
  minCoin,
  type NetworkInput,
  output,
  type PartEntry,
  type PlutusScript,
  pubKeyAddress,
  referenceInput,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  spend,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import { authorizationParts, claimParts, type Credential, requiredRemainder } from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";
import {
  findSettingsUtxo,
  findValidator,
  type ContractProvider,
  LANGUAGE_VERSION,
  type SettingsRef,
} from "./contract.js";
import {
  assetUnit,
  decodeVestingDatum,
  DEFAULT_BUYER_WINDOW_MS,
  type GrantReport,
  grantHealth,
  leavesBuyerWindow,
} from "./position-health.js";
import { GRANT_MIN_LOVELACE, outputReferenceData, type PositionContract, type SeedRef } from "./position.js";
import { addressData, chainTime, decodeSettings } from "./settings.js";

// The fixed-price market for position NFTs (validators/market.ak).
//
//   • list   — lock the NFT at the market script with a `Listing` datum. If
//              anything has vested, the same transaction claims it first, so
//              the buyer gets the grant as it stands and `min_backing` is what
//              the schedule still holds.
//   • buy    — pay the seller and the treasury, each output tagged with the
//              listing's own OutputReference; reference the Settings UTxO and
//              the grant that backs the NFT. The tx is valid until now +
//              buyTtlMs (10 min; 2 min on a devnet), and the grant's
//              recovery_time must leave the buyer window after
//              max(end_time, that bound) (I9). The builder
//              refuses positions whose health is not Healthy.
//   • cancel — the seller takes the NFT back. Works while paused.
//
// Browser-safe (no Node-only imports), like ./position.ts.

/** Hard cap on the market fee, in basis points (mirrors `fee_cap_bps`). */
export const FEE_CAP_BPS = 500;
const BPS = 10_000n;

/** How long a built Buy stays valid: 10 minutes (its validity upper bound). */
export const BUY_TTL_MS = 10 * 60 * 1000;

/**
 * Buy validity on a custom network (a local devnet): 2 minutes. A devnet's
 * stability window is short (Yaci: k = 100, f = 1, so 300 s), and the ledger
 * refuses a script transaction whose upper bound lies past it.
 */
export const CUSTOM_NETWORK_BUY_TTL_MS = 2 * 60 * 1000;

/** The Buy validity for `network`: a named public network or a custom one. */
export function buyTtlFor(network: NetworkInput): number {
  return typeof network === "string" ? BUY_TTL_MS : CUSTOM_NETWORK_BUY_TTL_MS;
}

/** A minimum quantity of one asset the backing grant must hold. */
export type Backing = { policyId: string; assetName: string; quantity: bigint };

/** A `Listing` datum, decoded. */
export type Listing = {
  sellerPayout: string;
  sellerAuth: Credential;
  policyId: string;
  positionName: string;
  priceLovelace: bigint;
  maxFeeBps: number;
  minBacking: Backing[];
};

/** A listing UTxO at the market address with its decoded datum. */
export type ListingUtxo = { utxo: UTxO; listing: Listing };

/** `MarketAction::Buy`. */
export const buyRedeemer = (): Data => mConStr0([]);
/** `MarketAction::Cancel`. */
export const cancelRedeemer = (): Data => mConStr1([]);

/** The fee rate charged: min(settings, listing, cap), floored at 0. */
export function effectiveFeeBps(settingsBps: number, listingBps: number): number {
  return Math.max(0, Math.min(settingsBps, listingBps, FEE_CAP_BPS));
}

/** The fee on `price` at `rateBps`, rounded down (as on-chain). */
export function feeFor(price: bigint, rateBps: number): bigint {
  return (price * BigInt(rateBps)) / BPS;
}

/**
 * What a buy must pay, per the validator: the seller gets `price - fee`
 * (the whole price when the seller's payout address is the treasury), the
 * treasury gets `fee`.
 */
export function buyAmounts(
  listing: Pick<Listing, "priceLovelace" | "maxFeeBps" | "sellerPayout">,
  settings: { marketFeeBps: number; treasury: string },
): { fee: bigint; sellerDue: bigint; rateBps: number } {
  const rateBps = effectiveFeeBps(settings.marketFeeBps, listing.maxFeeBps);
  const fee = feeFor(listing.priceLovelace, rateBps);
  const sellerDue = listing.sellerPayout === settings.treasury ? listing.priceLovelace : listing.priceLovelace - fee;
  return { fee, sellerDue, rateBps };
}

const credentialData = (c: Credential): Data => (c.kind === "key" ? mConStr0([c.hash]) : mConStr1([c.hash]));

/** `Listing` as Plutus data (field order of `vestry/market.Listing`). */
export function listingData(l: Listing): Data {
  return mConStr0([
    addressData(l.sellerPayout),
    credentialData(l.sellerAuth),
    // Aiken tuples are Plutus lists.
    [l.policyId, l.positionName],
    l.priceLovelace,
    l.maxFeeBps,
    l.minBacking.map((b) => mConStr0([b.policyId, b.assetName, b.quantity])),
  ]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  list?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
};

const ctor = (v: PlutusJson | undefined): number | null =>
  typeof v?.constructor === "number" || typeof v?.constructor === "bigint" ? Number(v.constructor) : null;

function bytesOf(v: PlutusJson | undefined, what: string): string {
  if (typeof v?.bytes !== "string") throw new Error(`bad ${what}`);
  return v.bytes;
}

function intOf(v: PlutusJson | undefined, what: string): bigint {
  if (v?.int === undefined) throw new Error(`bad ${what}`);
  return BigInt(v.int);
}

function credentialOf(v: PlutusJson | undefined): Credential {
  const i = ctor(v);
  if ((i !== 0 && i !== 1) || v?.fields?.length !== 1) throw new Error("bad credential");
  return { kind: i === 0 ? "key" : "script", hash: bytesOf(v.fields[0], "credential hash") };
}

/** A Plutus `Address` back to bech32. Pointer stake parts are rejected. */
function addressOf(v: PlutusJson | undefined, networkId: number): string {
  if (ctor(v) !== 0 || v?.fields?.length !== 2) throw new Error("bad address");
  const payment = credentialOf(v.fields[0]);
  const stakeOpt = v.fields[1];
  let stake: Credential | null = null;
  if (ctor(stakeOpt) === 0) {
    const inline = stakeOpt?.fields?.[0];
    if (ctor(inline) !== 0) throw new Error("unsupported stake credential");
    stake = credentialOf(inline?.fields?.[0]);
  } else if (ctor(stakeOpt) !== 1) {
    throw new Error("bad stake credential");
  }
  const isScriptStake = stake?.kind === "script";
  return serializeAddressObj(
    payment.kind === "script"
      ? scriptAddress(payment.hash, stake?.hash, isScriptStake)
      : pubKeyAddress(payment.hash, stake?.hash, isScriptStake),
    networkId,
  );
}

/** Decode a `Listing` from inline datum CBOR. Throws on any other shape. */
export function decodeListing(datumCbor: string, networkId: number): Listing {
  const v = deserializeDatum<PlutusJson>(datumCbor);
  if (ctor(v) !== 0 || v.fields?.length !== 6) throw new Error("bad listing");
  const [payout, auth, position, price, maxFee, backing] = v.fields;
  const pair = position?.list;
  if (pair?.length !== 2) throw new Error("bad position");
  return {
    sellerPayout: addressOf(payout, networkId),
    sellerAuth: credentialOf(auth),
    policyId: bytesOf(pair[0], "policy"),
    positionName: bytesOf(pair[1], "name"),
    priceLovelace: intOf(price, "price"),
    maxFeeBps: Number(intOf(maxFee, "max fee")),
    minBacking: (backing?.list ?? []).map((b) => {
      if (ctor(b) !== 0 || b.fields?.length !== 3) throw new Error("bad backing");
      return {
        policyId: bytesOf(b.fields[0], "backing policy"),
        assetName: bytesOf(b.fields[1], "backing name"),
        quantity: intOf(b.fields[2], "backing quantity"),
      };
    }),
  };
}

/** What a grant must still hold at `at`, per asset (zero quantities dropped). */
export function backingAt(grant: GrantReport, at: number): Backing[] {
  if (grant.datum === null) return [];
  return requiredRemainder(grant.datum, at)
    .filter((a) => a.total > 0n)
    .map((a) => ({ policyId: a.policyId, assetName: a.assetName, quantity: a.total }));
}

/** Does the grant UTxO hold every `minBacking` quantity? */
export function coversBacking(utxo: UTxO, minBacking: Backing[]): boolean {
  return minBacking.every((b) => {
    const unit = assetUnit(b);
    const held = utxo.output.amount.filter((a) => a.unit === unit).reduce((s, a) => s + BigInt(a.quantity), 0n);
    return held >= b.quantity;
  });
}

/** The grant datum a UTxO carries inline, or null. */
function decodeGrantDatum(utxo: UTxO) {
  if (!utxo.output.plutusData) return null;
  try {
    return decodeVestingDatum(utxo.output.plutusData);
  } catch {
    return null;
  }
}

export type MarketScripts = { script: PlutusScript; hash: string; address: string };

/**
 * The market script, bound to a Settings instance, a position deployment and
 * the buyer window (ms; default `DEFAULT_BUYER_WINDOW_MS`).
 */
export function marketScripts(
  settings: SettingsRef,
  positions: { policyId: string; holderHash: string; vestingHash: string },
  networkId: number,
  buyerWindowMs: number = DEFAULT_BUYER_WINDOW_MS,
): MarketScripts {
  if (!Number.isSafeInteger(buyerWindowMs) || buyerWindowMs < 0) {
    throw new Error(`Buyer window must be a non-negative integer of ms, got ${buyerWindowMs}`);
  }
  if (bundledBlueprint === null) {
    throw new Error("No blueprint was bundled into this build. Build the on-chain component, then the off-chain one.");
  }
  const script: PlutusScript = {
    code: applyParamsToScript(findValidator(bundledBlueprint, "market.spend"), [
      settings.policyId,
      settings.tokenName,
      positions.policyId,
      positions.holderHash,
      positions.vestingHash,
      buyerWindowMs,
    ]),
    version: LANGUAGE_VERSION,
  };
  const hash = resolveScriptHash(script.code, LANGUAGE_VERSION);
  return { script, hash, address: serializeAddressObj(scriptAddress(hash), networkId) };
}

export type ListTerms = {
  priceLovelace: bigint;
  /** Highest fee the seller accepts. Default: the current Settings fee. */
  maxFeeBps?: number;
  /** Override what the backing grant must hold (tests use it). */
  minBacking?: Backing[];
  /** Where the price is paid. Default: the wallet's change address. */
  sellerPayout?: string;
};

export type BuyOptions = {
  /** Build even when the position is not Healthy (tests use it). */
  force?: boolean;
  /** Reference this grant UTxO instead of the position's best one. */
  grant?: UTxO;
};

export type MarketContractInput = {
  provider: ContractProvider;
  wallet: TxWallet;
  network: NetworkInput;
  settings: SettingsRef;
  positions: PositionContract;
  /** Positions this close to `recoveryTime` are not Healthy. Default 7 days. */
  recoveryWarningMs?: number;
  /** The market script's buyer window, in ms. Default `DEFAULT_BUYER_WINDOW_MS`. */
  buyerWindowMs?: number;
  /** How long a built Buy stays valid, in ms. Default `buyTtlFor(network)`. */
  buyTtlMs?: number;
};

export class MarketContract {
  readonly scripts: MarketScripts;
  private readonly provider: ContractProvider;
  private readonly wallet: TxWallet;
  private readonly settings: SettingsRef;
  private readonly positions: PositionContract;
  private readonly builder: TxBuilder;
  private readonly recoveryWarningMs: number | undefined;
  readonly buyerWindowMs: number;
  readonly buyTtlMs: number;

  constructor(input: MarketContractInput) {
    this.buyTtlMs = input.buyTtlMs ?? buyTtlFor(input.network);
    this.buyerWindowMs = input.buyerWindowMs ?? DEFAULT_BUYER_WINDOW_MS;
    this.recoveryWarningMs = input.recoveryWarningMs;
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.settings = input.settings;
    this.positions = input.positions;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.scripts = marketScripts(
      input.settings,
      input.positions.scripts,
      input.positions.networkId,
      this.buyerWindowMs,
    );
  }

  get address(): string {
    return this.scripts.address;
  }

  private async settingsState() {
    const utxo = await findSettingsUtxo(this.provider, this.settings);
    if (utxo === undefined) throw new Error(`Settings UTxO not found at ${this.settings.address}`);
    return { utxo, ...decodeSettings(utxo.output.plutusData!, this.positions.networkId) };
  }

  /** The current Settings value (fee, treasury, kill switch). */
  currentParams = async () => (await this.settingsState()).state.params;

  /** Every well-formed listing at the market address (others are skipped). */
  listings = async (): Promise<ListingUtxo[]> => {
    const utxos = await this.provider.fetchAddressUTxOs(this.address);
    const found: ListingUtxo[] = [];
    for (const utxo of utxos) {
      if (!utxo.output.plutusData) continue;
      try {
        const listing = decodeListing(utxo.output.plutusData, this.positions.networkId);
        const unit = listing.policyId + listing.positionName;
        if (listing.policyId === this.positions.scripts.policyId && utxo.output.amount.some((a) => a.unit === unit)) {
          found.push({ utxo, listing });
        }
      } catch {
        // not a listing
      }
    }
    return found;
  };

  /** The listing of position `name`, if it is listed. */
  listingOf = async (name: string): Promise<ListingUtxo | undefined> =>
    (await this.listings()).find((l) => l.listing.positionName === name);

  /**
   * List a position the wallet holds at `priceLovelace`. Claims whatever has
   * vested in the same transaction; `min_backing` = what the grant must still
   * hold. Refuses positions that are not Healthy.
   */
  list = async (name: string, terms: ListTerms): Promise<{ built: BuiltTx; listing: Listing }> => {
    if (terms.priceLovelace <= 0n) throw new Error("Price must be positive");
    const validFrom = await chainTime(this.provider);
    const report = await this.positions.health(name, validFrom, this.recoveryWarningMs);
    if (report.status !== "Healthy" || report.best === null) {
      throw new Error(`Position ${name} is ${report.status} (${report.reasons.join(", ")}); not listing it`);
    }
    const grant = report.best;
    const minBacking = terms.minBacking ?? backingAt(grant, validFrom);
    if (minBacking.length === 0) throw new Error(`Position ${name} has nothing left to vest; claim and close it`);

    const { utxos, changeAddress } = await this.builder.readPayer(this.wallet);
    const unit = this.positions.unit(name);
    const held = utxos.find((u) => (u.value[unit] ?? 0n) > 0n);
    if (held === undefined) throw new Error(`This wallet does not hold position ${name}`);
    const keyHash = deserializeAddress(changeAddress).pubKeyHash;
    if (!keyHash) throw new Error("The wallet's change address has no key payment part");

    const settings = terms.maxFeeBps === undefined ? (await this.settingsState()).state.params : null;
    const listing: Listing = {
      sellerPayout: terms.sellerPayout ?? changeAddress,
      sellerAuth: { kind: "key", hash: keyHash },
      policyId: this.positions.scripts.policyId,
      positionName: name,
      priceLovelace: terms.priceLovelace,
      maxFeeBps: terms.maxFeeBps ?? settings!.marketFeeBps,
      minBacking,
    };

    const parts: PartEntry[] = [spend.pubKey({ utxo: held, label: "position" })];
    if (grant.claimable.length > 0) {
      parts.push(
        ...claimParts({
          vestingUtxo: grant.utxo,
          datum: grant.datum!,
          validFrom,
          authorizer: { scriptCbor: this.positions.scripts.holderScript.code, redeemer: mConStr0([]) },
          minUtxoLovelace: GRANT_MIN_LOVELACE,
        }),
      );
    }
    parts.push(
      output({
        address: this.address,
        value: [{ unit, quantity: "1" }],
        datum: { type: "inline", data: listingData(listing) },
        label: "listing",
      }),
    );
    return { built: await this.builder.build(parts, { payer: this.wallet }), listing };
  };

  /**
   * The parts of a purchase of `l`: spend the listing, pay seller and
   * treasury (tagged with the listing's reference), reference Settings and
   * the backing grant. Exposed so tests can compose attacks from it.
   */
  buyParts = async (l: ListingUtxo, options: BuyOptions = {}): Promise<PartEntry[]> => {
    const { listing, utxo } = l;
    let grant = options.grant;
    if (grant === undefined) {
      const report = await this.positions.health(listing.positionName, undefined, this.recoveryWarningMs);
      const backed = report.grants.find((g) => g.status === report.status && coversBacking(g.utxo, listing.minBacking));
      if (!options.force && (report.status !== "Healthy" || backed === undefined)) {
        throw new Error(
          `Position ${listing.positionName} is ${report.status} (${report.reasons.join(", ") || "below min backing"}); not buying it`,
        );
      }
      grant = backed?.utxo ?? report.best?.utxo;
      if (grant === undefined) throw new Error(`Position ${listing.positionName} has no grant to reference`);
    } else if (!options.force) {
      const ctx = this.positions.healthContext(
        listing.positionName,
        await chainTime(this.provider),
        this.recoveryWarningMs,
      );
      const report = grantHealth(grant, ctx);
      if (report.status !== "Healthy" || !coversBacking(grant, listing.minBacking)) {
        throw new Error(`Grant is ${report.status}; not buying it`);
      }
    }

    // The latest time this purchase can land; the script checks the grant
    // still leaves the buyer window after it (I9).
    const until = (await chainTime(this.provider)) + this.buyTtlMs;
    const datum = decodeGrantDatum(grant);
    if (
      !options.force &&
      (datum === null || !leavesBuyerWindow(datum.endTime, datum.recoveryTime, until, this.buyerWindowMs))
    ) {
      throw new Error(`Grant recovery is inside the buyer window; not buying position ${listing.positionName}`);
    }

    const settings = await this.settingsState();
    const { fee, sellerDue } = buyAmounts(listing, settings.state.params);
    const params = await this.provider.fetchProtocolParameters(Number.NaN);
    const tag = outputReferenceData(utxo.input as SeedRef);
    const pay = (address: string, due: bigint, label: string) => {
      const draft = output({ address, value: [], datum: { type: "inline", data: tag } });
      const floor = minCoin(draft, params);
      return output({
        address,
        value: [{ unit: "lovelace", quantity: (due > floor ? due : floor).toString() }],
        datum: { type: "inline", data: tag },
        label,
      });
    };
    const parts: PartEntry[] = [
      spend.plutus({ utxo, script: this.scripts.script, redeemer: { data: buyRedeemer() }, label: "listing" }),
      referenceInput({ utxo: settings.utxo, label: "settings" }),
      referenceInput({ utxo: grant, label: "grant" }),
      validity({ until }),
      pay(listing.sellerPayout, sellerDue, "seller"),
    ];
    if (fee > 0n && listing.sellerPayout !== settings.state.params.treasury) {
      parts.push(pay(settings.state.params.treasury, fee, "treasury"));
    }
    return parts;
  };

  /** Buy listing `l`: the NFT goes to the wallet (as change). */
  buy = async (l: ListingUtxo, options: BuyOptions = {}): Promise<BuiltTx> =>
    this.builder.build(await this.buyParts(l, options), { payer: this.wallet });

  /** Cancel listing `l`: the seller signs and takes the NFT back. */
  cancel = async (l: ListingUtxo): Promise<BuiltTx> => {
    const auth = l.listing.sellerAuth;
    if (auth.kind !== "key") throw new Error("Only key-authorised listings can be cancelled from a wallet");
    // A key credential becomes a required signer; the wallet signs for it.
    return this.builder.build(
      [
        spend.plutus({ utxo: l.utxo, script: this.scripts.script, redeemer: { data: cancelRedeemer() }, label: "listing" }),
        ...authorizationParts(auth, undefined),
      ],
      { payer: this.wallet },
    );
  };
}
