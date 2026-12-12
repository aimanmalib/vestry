import {
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  type IFetcher,
  mConStr0,
  mConStr1,
  networkConfig,
  type NetworkInput,
  resolveScriptHash,
  serializeAddressObj,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  applyParts,
  launchParts,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScriptAddress,
  settingsTypedScript,
} from "@contracts-library/meshjs";

import { findSettingsUtxo, type ContractProvider, type SettingsRef } from "./contract.js";

// Version note: @contracts-library/meshjs (package.json) ships the Settings
// validator that the on-chain code reads through contracts-library-aiken
// (../on-chain/aiken.toml). Bump the two together.
//
// The protocol's Settings instance, driven through @contracts-library/meshjs
// (beta). It holds one value, `ProtocolSettings { params: Params }` with
// `Params { pause_protocol, market_fee_bps, treasury }` (see
// ../on-chain/lib/protocol_settings.ak), that the validators read. Changing it takes two transactions: `propose` writes
// the new value as pending, and `apply` makes it current once `applyDelay` ms
// have passed since the proposal's validity window closed. The library gives
// each transaction as Mesh `TxBuilder` parts; this module builds them, the same
// way ./position.ts and ./market.ts build theirs.
//
// Like ./contract.ts, this module has no Node-only dependencies.

/**
 * How long a propose transaction stays valid. It must outlast block production
 * (about 20 s on public networks) plus submission; apply waits for it to end.
 */
export const PROPOSE_TTL_MS = 180_000;

/**
 * Lovelace locked with the settings NFT. The output keeps this value for its
 * whole life (propose and apply carry it over unchanged), so it must cover
 * min-UTxO for the largest datum: a current value plus a pending proposal,
 * each with a base treasury address. The library default (1.5 ada) is sized
 * for a one-flag value and is too small here.
 */
export const SETTINGS_LOCK_LOVELACE = 3_000_000n;

/** Market fee a new Settings instance starts with, unless told otherwise (1%). */
export const DEFAULT_MARKET_FEE_BPS = 100;

/**
 * Minimum time between proposing a Settings change and applying it, for a new
 * instance unless told otherwise (10 minutes). A pause, a fee change or a new
 * treasury is visible on-chain as pending for at least this long before it
 * takes effect. Fixed at launch: the Settings script is parameterised by it.
 */
export const DEFAULT_APPLY_DELAY_MS = 10 * 60 * 1000;

export type SettingsInitArgs = {
  applyDelay: number;
  marketFeeBps: number;
  /** Undefined: the launching wallet's own address. */
  treasury: string | undefined;
};

const SETTINGS_INIT_USAGE = "usage: settings-init [applyDelayMs] [marketFeeBps] [treasuryAddress]";

/**
 * Read `settings-init [applyDelayMs] [marketFeeBps] [treasuryAddress]`. A
 * missing or empty argument takes its default: `DEFAULT_APPLY_DELAY_MS`,
 * `DEFAULT_MARKET_FEE_BPS`, then `envTreasury` (TREASURY_ADDRESS), else the wallet.
 */
export function parseSettingsInitArgs(
  args: readonly string[],
  envTreasury?: string,
): SettingsInitArgs {
  const given = (i: number) => {
    const v = args[i]?.trim();
    return v === undefined || v === "" ? undefined : v;
  };
  const delayArg = given(0);
  const applyDelay = delayArg === undefined ? DEFAULT_APPLY_DELAY_MS : Number(delayArg);
  if (!Number.isSafeInteger(applyDelay) || applyDelay < 0) throw new Error(SETTINGS_INIT_USAGE);
  const feeArg = given(1);
  const marketFeeBps = feeArg === undefined ? DEFAULT_MARKET_FEE_BPS : Number(feeArg);
  assertFeeBps(marketFeeBps);
  const treasury = given(2) ?? (envTreasury?.trim() || undefined);
  return { applyDelay, marketFeeBps, treasury };
}

/**
 * The chain's "now": the latest block's time (POSIX ms). Validity ranges built
 * from it never start ahead of the slot the node checks them against, as the
 * local clock can while the next block is pending.
 */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  // Blockfrost-style APIs (Demeter, Yaci) serve `blocks/latest`; Koios has
  // no such route and serves the tip at `tip` instead.
  let time: number | null = null;
  try {
    time = tipTime(await fetcher.get("blocks/latest"));
  } catch {
    // not a Blockfrost-style API
  }
  if (time === null) time = tipTime(await fetcher.get("tip"));
  if (time === null) throw new Error("Could not read the chain time from the provider");
  return time;
}

/**
 * The time (POSIX ms) in a Blockfrost `blocks/latest` body (`time`, seconds)
 * or a Koios `tip` body (`[{ block_time }]`, seconds); null for anything else.
 */
export function tipTime(body: unknown): number | null {
  const block = (Array.isArray(body) ? body[0] : body) as
    | { time?: unknown; block_time?: unknown }
    | null
    | undefined;
  const seconds = Number(block?.time ?? block?.block_time);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

/**
 * Everything needed to re-derive a Settings instance: its one-shot seed UTxO,
 * the key that may propose and apply changes, and the apply delay. Persist it
 * (see `saveDeployment` in ./node.ts); the market is bound to it.
 */
export type SettingsDeployment = {
  seedUtxo: { txHash: string; outputIndex: number };
  /** Payment key hash allowed to propose and apply changes. */
  authKeyHash: string;
  /** Minimum ms between a proposal's validity window and its apply. */
  applyDelay: number;
};

/**
 * The protocol settings (on-chain `Params`).
 *
 * - `paused`: the kill switch (`pause_protocol`).
 * - `marketFeeBps`: market fee in basis points (`market_fee_bps`).
 * - `treasury`: bech32 address that receives market fees (`treasury`).
 */
export type Params = {
  paused: boolean;
  marketFeeBps: number;
  treasury: string;
};

/** The current value and any pending proposal. */
export type SettingsState = {
  params: Params;
  pending: { params: Params; applyAfter: number } | null;
};

/** The contracts-library parameters of a deployment. */
export function settingsParams(deployment: SettingsDeployment): SettingsParams {
  const auth = { kind: "key", hash: deployment.authKeyHash } as const;
  return {
    seedUtxo: deployment.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/**
 * The parameterised settings script. The typed variant only accepts values
 * shaped `Constr(0, [_])`, which `ProtocolSettings` is.
 */
export function settingsScriptFor(deployment: SettingsDeployment) {
  return settingsTypedScript(settingsParams(deployment));
}

/** The settings NFT and address the `market` validator reads. */
export function settingsRefFor(
  deployment: SettingsDeployment,
  networkId: number,
): SettingsRef {
  const script = settingsScriptFor(deployment);
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

const bool = (value: boolean): Data => (value ? mConStr1([]) : mConStr0([]));

/** A Plutus `Credential`: `VerificationKey` = Constr 0, `Script` = Constr 1. */
const credential = (hash: string, script: boolean): Data =>
  script ? mConStr1([hash]) : mConStr0([hash]);

/**
 * A bech32 address as a Plutus `Address`:
 * `Constr 0 [payment Credential, Option<StakeCredential>]`, where a stake
 * credential is `Some(Inline(Credential))`. Pointer addresses are rejected.
 */
export function addressData(address: string): Data {
  const a = deserializeAddress(address);
  const payment = a.pubKeyHash
    ? credential(a.pubKeyHash, false)
    : a.scriptHash
      ? credential(a.scriptHash, true)
      : null;
  if (payment === null) throw new Error(`Not a payment address: ${address}`);
  const stake = a.stakeCredentialHash
    ? mConStr0([mConStr0([credential(a.stakeCredentialHash, false)])])
    : a.stakeScriptCredentialHash
      ? mConStr0([mConStr0([credential(a.stakeScriptCredentialHash, true)])])
      : mConStr1([]);
  return mConStr0([payment, stake]);
}

/** Basis points are whole numbers in [0, 10000]. */
export function assertFeeBps(bps: number): void {
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
    throw new Error(`Market fee must be a whole number of basis points in 0..10000, got ${bps}`);
  }
}

/** `Params { pause_protocol, market_fee_bps, treasury }` as Plutus data. */
export function paramsData(params: Params): Data {
  assertFeeBps(params.marketFeeBps);
  return mConStr0([
    bool(params.paused),
    params.marketFeeBps,
    addressData(params.treasury),
  ]);
}

/**
 * `ProtocolSettings { params }` as Plutus data: `Constr 0 [Params]`, the
 * single-field record the typed Settings validator accepts.
 */
export function protocolSettingsData(params: Params): Data {
  return mConStr0([paramsData(params)]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
};

/**
 * A Plutus constructor index, or null for any other value. Every JS object
 * inherits a `constructor` property, so check its type, not its presence.
 */
function constrIndex(value: PlutusJson | undefined): number | null {
  const index = value?.constructor;
  return typeof index === "number" || typeof index === "bigint" ? Number(index) : null;
}

const NOT_SETTINGS = "Settings value is not a ProtocolSettings record";

function decodeBool(value: PlutusJson | undefined): boolean {
  const index = constrIndex(value);
  if ((index !== 0 && index !== 1) || (value?.fields?.length ?? 0) !== 0) {
    throw new Error(NOT_SETTINGS);
  }
  return index === 1;
}

function decodeParams(value: PlutusJson | undefined, networkId: number): Params {
  if (constrIndex(value) !== 0 || value?.fields?.length !== 1) throw new Error(NOT_SETTINGS);
  const inner = value.fields[0];
  if (constrIndex(inner) !== 0 || inner?.fields?.length !== 3) throw new Error(NOT_SETTINGS);
  const [paused, fee, treasury] = inner.fields;
  if (fee?.int === undefined || constrIndex(treasury) !== 0) throw new Error(NOT_SETTINGS);
  let address: string;
  try {
    address = serializeAddressObj(treasury as never, networkId);
  } catch {
    throw new Error(NOT_SETTINGS);
  }
  return { paused: decodeBool(paused), marketFeeBps: Number(fee.int), treasury: address };
}

/** Plutus `Option`: `Constr 0 [x]` is Some(x), `Constr 1 []` is None. */
function decodeOption(value: PlutusJson | undefined): PlutusJson | null {
  return constrIndex(value) === 0 ? (value?.fields?.[0] ?? null) : null;
}

/**
 * Decode the Settings UTxO's inline datum. `networkId` (0 = testnets,
 * 1 = mainnet) renders the treasury as a bech32 address.
 */
export function decodeSettings(
  datumCbor: string,
  networkId: number,
): {
  state: SettingsState;
  datum: SettingsDatum;
} {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const [current, next, nextApply] = json.fields ?? [];
  const params = decodeParams(current, networkId);
  const nextValue = decodeOption(next);
  const nextApplyValue = decodeOption(nextApply);
  const pending =
    nextValue && nextApplyValue?.int !== undefined
      ? { params: decodeParams(nextValue, networkId), applyAfter: Number(nextApplyValue.int) }
      : null;
  return {
    state: { params, pending },
    datum: {
      current: protocolSettingsData(params),
      next: pending ? protocolSettingsData(pending.params) : null,
      nextApply: pending ? pending.applyAfter : null,
    },
  };
}

/** True when two `Params` hold the same values. */
export function sameParams(a: Params, b: Params): boolean {
  return (
    a.paused === b.paused &&
    a.marketFeeBps === b.marketFeeBps &&
    a.treasury === b.treasury
  );
}

/** The payment key hash behind a change address. */
function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error("The wallet's change address has no payment key");
  return pubKeyHash;
}

export type SettingsInput = {
  /**
   * Reads chain state (UTxOs, protocol parameters, cost models) and submits.
   * Give the wallet the same provider object (see `ContractProvider`).
   */
  provider: ContractProvider;
  /** The wallet that pays, signs, and holds the key that may change Settings. */
  wallet: TxWallet;
  /**
   * "preview", "preprod", "mainnet", or a devnet's `customNetwork(...)` (see
   * `resolveNetwork` in ./node.ts). Its slot clock turns the propose/apply
   * validity ranges into slots, and the local evaluator runs the scripts on it.
   */
  network: NetworkInput;
};

/**
 * Build the transaction that launches a new Settings instance owned by the
 * wallet's key: it spends a wallet UTxO as the one-shot seed, mints the settings
 * NFT and locks it with `params`. Defaults: apply delay
 * `DEFAULT_APPLY_DELAY_MS`, not paused, fee `DEFAULT_MARKET_FEE_BPS`,
 * treasury = the wallet's change address. Returns the built, UNSIGNED
 * transaction (`await built.sign()` then `await built.submit()`) and the
 * deployment to persist once it is submitted.
 */
export async function launchSettings(
  input: SettingsInput & {
    applyDelay?: number;
    params?: Partial<Params>;
    lockLovelace?: bigint;
  },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment; params: Params }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("No UTxOs found in wallet");

  const authKeyHash = paymentKeyHash(changeAddress);
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash,
    applyDelay: input.applyDelay ?? DEFAULT_APPLY_DELAY_MS,
  };

  const params: Params = {
    paused: input.params?.paused ?? false,
    marketFeeBps: input.params?.marketFeeBps ?? DEFAULT_MARKET_FEE_BPS,
    treasury: input.params?.treasury ?? changeAddress,
  };
  const parts = launchParts({
    script: settingsScriptFor(deployment),
    seedUtxo: toMeshUtxo(seed),
    datum: {
      current: protocolSettingsData(params),
      next: null,
      nextApply: null,
    },
    applyAuth: { kind: "key", hash: authKeyHash },
    networkId: networkConfig(input.network).networkId === 1 ? 1 : 0,
    minUtxoLovelace: input.lockLovelace ?? SETTINGS_LOCK_LOVELACE,
  });
  const built = await builder.build(parts, { payer: input.wallet });
  return { built, deployment, params };
}

/** A launched Settings instance: read it, propose a change, apply it. */
export class ProtocolSettings {
  readonly ref: SettingsRef;
  private readonly input: SettingsInput;
  private readonly deployment: SettingsDeployment;
  private readonly builder: TxBuilder;

  constructor(input: SettingsInput & { deployment: SettingsDeployment }) {
    this.input = input;
    this.deployment = input.deployment;
    this.ref = settingsRefFor(input.deployment, networkConfig(input.network).networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  /** The Settings UTxO and its decoded datum. */
  async fetch(): Promise<{ utxo: UTxO; state: SettingsState; datum: SettingsDatum }> {
    const utxo = await findSettingsUtxo(this.input.provider, this.ref);
    if (utxo === undefined) {
      throw new Error(
        `Settings UTxO not found at ${this.ref.address}. ` +
          "Launch it first (`just settings-init`).",
      );
    }
    const networkId = networkConfig(this.input.network).networkId;
    return { utxo, ...decodeSettings(utxo.output.plutusData!, networkId) };
  }

  /** The current value and any pending proposal. */
  async read(): Promise<SettingsState> {
    return (await this.fetch()).state;
  }

  /**
   * Build the transaction that proposes new settings: the current `Params`
   * with `changes` applied, valid from `now` (default: the chain's). Returns
   * the built, UNSIGNED transaction, the proposed value and the earliest time
   * (POSIX ms) it can be applied. The Settings validator rejects a proposal
   * equal to the current value.
   */
  async propose(
    changes: Partial<Params>,
    now?: number,
  ): Promise<{ built: BuiltTx; params: Params; applyAfter: number }> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum, state } = await this.fetch();
    const params: Params = { ...state.params, ...changes };
    const timing = {
      validFrom,
      applyDelay: this.deployment.applyDelay,
      ttlMs: PROPOSE_TTL_MS,
    };
    const parts = proposeParts({
      ...timing,
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      newValue: protocolSettingsData(params),
      proposeAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, params, applyAfter: proposalTiming(timing).nextApply };
  }

  /** Propose flipping the kill switch only. See `propose`. */
  async proposePaused(
    paused: boolean,
    now?: number,
  ): Promise<{ built: BuiltTx; params: Params; applyAfter: number }> {
    return this.propose({ paused }, now);
  }

  /**
   * Build the transaction that makes the pending proposal current, valid from
   * `now` (default: the chain's). Fails if there is none, or if that time has
   * not reached its `applyAfter`. Returns the built, UNSIGNED transaction.
   */
  async apply(now?: number): Promise<BuiltTx> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const parts = applyParts({
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}
