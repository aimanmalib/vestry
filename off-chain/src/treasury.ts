import {
  type Asset,
  type BuiltTx,
  certificate,
  deserializeAddress,
  guard,
  mConStr0,
  type NativeScript,
  type NetworkInput,
  output,
  type PartEntry,
  type PlutusScript,
  referenceInput,
  resolveNativeScriptHash,
  resolveScriptHash,
  serializeNativeScript,
  serializeRewardAddress,
  spend,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
  withdrawal,
} from "@meshsdk/core";
import {
  claimParts,
  type Credential,
  launchParts,
  requiredRemainder,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  walletConfigToData,
  type WalletDatum,
  walletDatumToData,
  walletDepositParts,
  walletMintParts,
  walletSpendRedeemer,
} from "@contracts-library/meshjs";

import { cancelRedeemer, type Listing, listingData, type ListingUtxo, type MarketContract, backingAt } from "./market.js";
import { assetUnit } from "./position-health.js";
import { GRANT_MIN_LOVELACE, type PositionContract } from "./position.js";
import { chainTime } from "./settings.js";

// A team treasury that holds positions: a contracts-library Smart Wallet
// whose spends need M of N member signatures.
//
//   • The members' keys also form a native M-of-N script ("multisig"). It is
//     the wallet's admin, the seller credential of the treasury's listings
//     (cancel = a withdraw-0 from its registered stake credential) and the
//     address that receives sale proceeds. No single key controls anything.
//   • The wallet reads its M-of-N config from its own Settings UTxO (an
//     untyped contracts-library Settings instance, applyAuth = multisig).
//   • Deposit: anyone may add value to the wallet (it has no depositor
//     scripts). That covers receiving a position NFT and claiming: the claim
//     spends the wallet with the Deposit action and puts the vested value
//     back into it, and position_holder sees the NFT on the wallet input.
//   • List: a Spend, signed by M members, moves the NFT to the market.
//   • Limit: a Smart Wallet only accepts value through a Deposit that spends
//     it, so a buyer's payment cannot go to the wallet address (it would be
//     locked for good). Proceeds go to the multisig address instead.
//
// Browser-safe (no Node-only imports).

/** Default M of N. */
export const TREASURY_THRESHOLD = 2;
/** The Smart Wallet NFT's asset name: "treasury". */
export const TREASURY_TOKEN_NAME = "7472656173757279";
/** Ada locked with the wallet's config Settings NFT. */
export const TREASURY_CONFIG_LOVELACE = 3_000_000n;
/** Apply delay of the config Settings (it is never changed by this module). */
export const TREASURY_CONFIG_APPLY_DELAY_MS = 10 * 60 * 1000;

/** How often an empty indexer answer is asked again, and how far apart. */
const FIND_ATTEMPTS = 4;
const FIND_RETRY_MS = 3000;

type OutRef = { txHash: string; outputIndex: number };

/** What identifies a treasury; persisted after `create`. */
export type TreasuryRecord = {
  /** Member payment key hashes. */
  members: string[];
  threshold: number;
  /** Seed of the config Settings NFT. */
  configSeed: OutRef;
  /** Seed of the Smart Wallet NFT. */
  walletSeed: OutRef;
  walletTokenName: string;
};

export type TreasuryScripts = {
  multisig: NativeScript;
  multisigCbor: string;
  multisigHash: string;
  /** Where sale proceeds go: payment = multisig, no stake part. */
  multisigAddress: string;
  multisigRewardAddress: string;
  configScript: PlutusScript;
  configPolicy: string;
  configAddress: string;
  walletScript: PlutusScript;
  walletPolicy: string;
  walletAddress: string;
};

/** The native M-of-N script of `members` (key hashes, sorted). */
export function multisigScript(members: string[], threshold: number): NativeScript {
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > members.length) {
    throw new Error(`Threshold must be 1..${members.length}, got ${threshold}`);
  }
  if (new Set(members).size !== members.length) throw new Error("Members must be distinct");
  for (const m of members) {
    if (!/^[0-9a-f]{56}$/.test(m)) throw new Error(`Member ${m} is not a 28-byte key hash`);
  }
  return {
    type: "atLeast",
    required: threshold,
    scripts: [...members].sort().map((keyHash) => ({ type: "sig", keyHash })),
  };
}

/** Every script and address a treasury record implies. Pure. */
export function treasuryScripts(record: TreasuryRecord, networkId: number): TreasuryScripts {
  const multisig = multisigScript(record.members, record.threshold);
  const { address: multisigAddress, scriptCbor } = serializeNativeScript(multisig, undefined, networkId);
  const multisigHash = resolveNativeScriptHash(multisig);
  const admin: Credential = { kind: "script", hash: multisigHash };
  const configScript = settingsScript({
    seedUtxo: record.configSeed,
    proposeAuth: admin,
    applyAuth: admin,
    applyDelay: TREASURY_CONFIG_APPLY_DELAY_MS,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const configPolicy = resolveScriptHash(configScript.code, configScript.version);
  const walletScript = smartWalletScript({
    seedUtxo: record.walletSeed,
    settingsPolicy: configPolicy,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: record.walletTokenName,
    admin,
  });
  return {
    multisig,
    multisigCbor: scriptCbor!,
    multisigHash,
    multisigAddress,
    multisigRewardAddress: serializeRewardAddress(multisigHash, true, networkId as 0 | 1),
    configScript,
    configPolicy,
    configAddress: settingsScriptAddress(configScript, networkId),
    walletScript,
    walletPolicy: resolveScriptHash(walletScript.code, walletScript.version),
    walletAddress: smartWalletScriptAddress(walletScript, networkId),
  };
}

/** The wallet's datum: no delegated spender or depositor scripts. */
export const EMPTY_WALLET_DATUM: WalletDatum = { spenders: [], depositors: [] };

/** `base` minus `less`, per unit; refuses to go below zero. */
export function subtractAssets(base: Asset[], less: Asset[]): Asset[] {
  const out = new Map(base.map((a) => [a.unit, BigInt(a.quantity)]));
  for (const a of less) {
    const left = (out.get(a.unit) ?? 0n) - BigInt(a.quantity);
    if (left < 0n) throw new Error(`Not enough ${a.unit} to remove ${a.quantity}`);
    out.set(a.unit, left);
  }
  return [...out].filter(([, q]) => q > 0n).map(([unit, q]) => ({ unit, quantity: q.toString() }));
}

/**
 * What a claim at `validFrom` releases from `grant`: the grant's value minus
 * the remainder output the vesting script requires (same floor rule as the
 * library's claim builder). Pure.
 */
export function claimedValue(grant: UTxO, datum: Parameters<typeof requiredRemainder>[0], validFrom: number): Asset[] {
  const remainder = requiredRemainder(datum, validFrom);
  if (remainder.length === 0) return grant.output.amount;
  const kept: Asset[] = [];
  let hasAda = false;
  for (const a of remainder) {
    const unit = assetUnit(a);
    if (unit === "lovelace") {
      hasAda = true;
      const q = a.total < GRANT_MIN_LOVELACE ? GRANT_MIN_LOVELACE : a.total;
      kept.push({ unit, quantity: q.toString() });
    } else if (a.total > 0n) {
      kept.push({ unit, quantity: a.total.toString() });
    }
  }
  if (!hasAda) kept.unshift({ unit: "lovelace", quantity: GRANT_MIN_LOVELACE.toString() });
  return subtractAssets(grant.output.amount, kept);
}

export type TreasuryInput = {
  provider: ConstructorParameters<typeof TxBuilder>[0]["provider"] & {
    fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]>;
  };
  /** Pays fees and collateral; signs every transaction. */
  payer: TxWallet;
  network: NetworkInput;
  networkId: number;
  positions: PositionContract;
  market: MarketContract;
};

export class TreasuryContract {
  readonly record: TreasuryRecord;
  readonly scripts: TreasuryScripts;
  private readonly input: TreasuryInput;
  private readonly builder: TxBuilder;

  constructor(input: TreasuryInput & { record: TreasuryRecord }) {
    this.input = input;
    this.record = input.record;
    this.scripts = treasuryScripts(input.record, input.networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  /**
   * Step 1 of 2: register the multisig's stake credential (a 2 ADA deposit),
   * so it can authorise with a withdraw-0. Payer only.
   */
  static async register(
    input: TreasuryInput,
    members: string[],
    threshold = TREASURY_THRESHOLD,
  ): Promise<BuiltTx> {
    const multisig = multisigScript(members, threshold);
    const hash = resolveNativeScriptHash(multisig);
    const builder = new TxBuilder({ network: input.network, provider: input.provider });
    return builder.build(
      [certificate.legacyStakeRegistration({ stake: serializeRewardAddress(hash, true, input.networkId as 0 | 1) })],
      { payer: input.payer },
    );
  }

  /**
   * Step 2 of 2: launch the config Settings (M-of-N) and mint the wallet, in
   * one transaction. The multisig authorises both, so M members sign.
   */
  static async create(
    input: TreasuryInput,
    members: string[],
    threshold = TREASURY_THRESHOLD,
  ): Promise<{ built: BuiltTx; record: TreasuryRecord }> {
    const builder = new TxBuilder({ network: input.network, provider: input.provider });
    const { utxos } = await builder.readPayer(input.payer);
    const seeds = utxos.filter((u) => Object.keys(u.value).length === 1).slice(0, 2);
    if (seeds.length < 2) throw new Error("The payer needs two ada-only UTxOs (the two seeds)");
    const ref = (u: (typeof utxos)[number]): OutRef => ({ txHash: u.txHash, outputIndex: u.outputIndex });
    const record: TreasuryRecord = {
      members: [...members].sort(),
      threshold,
      configSeed: ref(seeds[0]!),
      walletSeed: ref(seeds[1]!),
      walletTokenName: TREASURY_TOKEN_NAME,
    };
    const s = treasuryScripts(record, input.networkId);
    const admin: Credential = { kind: "script", hash: s.multisigHash };
    const parts: PartEntry[] = [
      ...launchParts({
        script: s.configScript,
        seedUtxo: toMeshUtxo(seeds[0]!),
        datum: { current: walletConfigToData({ members: record.members, threshold }), next: null, nextApply: null },
        applyAuth: admin,
        authorizer: { manual: true },
        networkId: input.networkId === 1 ? 1 : 0,
        minUtxoLovelace: TREASURY_CONFIG_LOVELACE,
      }),
    ];
    // One multisig withdrawal below authorises both the launch and the mint.
    parts.push(
      ...walletMintParts({
        script: s.walletScript,
        walletTokenName: record.walletTokenName,
        seedUtxo: toMeshUtxo(seeds[1]!),
        datum: EMPTY_WALLET_DATUM,
        admin,
        authorizer: { manual: true },
        networkId: input.networkId === 1 ? 1 : 0,
      }),
      ...multisigApproval(s, record.members.slice(0, threshold)),
    );
    return { built: await builder.build(parts, { payer: input.payer }), record };
  }

  get address(): string {
    return this.scripts.walletAddress;
  }

  /** The NFT-bearing wallet UTxO. */
  walletUtxo = async (): Promise<UTxO> => {
    const found = await this.findNft(this.address, this.scripts.walletPolicy + this.record.walletTokenName);
    if (found === undefined) throw new Error(`Treasury wallet UTxO not found at ${this.address}`);
    return found;
  };

  /** The config Settings UTxO the wallet reads its M-of-N from. */
  configUtxo = async (): Promise<UTxO> => {
    const found = await this.findNft(this.scripts.configAddress, this.scripts.configPolicy + SETTINGS_TOKEN_NAME);
    if (found === undefined) throw new Error(`Treasury config UTxO not found at ${this.scripts.configAddress}`);
    return found;
  };

  /**
   * The UTxO at `address` holding `unit`. A public indexer sometimes answers
   * an address query with an empty list, so an empty answer is asked again.
   */
  private async findNft(address: string, unit: string): Promise<UTxO | undefined> {
    for (let attempt = 0; attempt < FIND_ATTEMPTS; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, FIND_RETRY_MS));
      const found = (await this.input.provider.fetchAddressUTxOs(address)).find((u) =>
        u.output.amount.some((a) => a.unit === unit),
      );
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /** Does the wallet hold position `name`? */
  holds = async (name: string): Promise<boolean> => {
    const unit = this.input.positions.unit(name);
    return (await this.walletUtxo()).output.amount.some((a) => a.unit === unit && BigInt(a.quantity) > 0n);
  };

  /** Receive: move position `name` from the payer's wallet into the treasury. */
  deposit = async (name: string): Promise<BuiltTx> => {
    const unit = this.input.positions.unit(name);
    const { utxos } = await this.builder.readPayer(this.input.payer);
    const held = utxos.find((u) => (u.value[unit] ?? 0n) > 0n);
    if (held === undefined) throw new Error(`The paying wallet does not hold position ${name}`);
    return this.builder.build(
      [
        spend.pubKey({ utxo: held }),
        ...walletDepositParts({
          script: this.scripts.walletScript,
          walletUtxo: await this.walletUtxo(),
          datum: EMPTY_WALLET_DATUM,
          deposit: [{ unit, quantity: "1" }],
        }),
      ],
      { payer: this.input.payer },
    );
  };

  /**
   * Claim what has vested on position `name`, into the treasury. Needs no
   * member signature: the wallet is spent with Deposit, so its value can only
   * grow, and the claimed value lands in it.
   */
  claim = async (name: string): Promise<{ built: BuiltTx; claimed: Asset[] }> => {
    const validFrom = await chainTime(this.input.provider as never);
    const report = await this.input.positions.health(name, validFrom);
    if (report.best === null || report.best.datum === null || report.status === "Unbacked") {
      throw new Error(`Position ${name} has no valid grant (${report.reasons.join(", ")})`);
    }
    const grant = report.best.utxo;
    const datum = report.best.datum;
    const claimed = claimedValue(grant, datum, validFrom);
    if (claimed.length === 0) throw new Error(`Nothing has vested on position ${name} yet`);
    const parts: PartEntry[] = [
      ...claimParts({
        vestingUtxo: grant,
        datum,
        validFrom,
        authorizer: { scriptCbor: this.input.positions.scripts.holderScript.code, redeemer: mConStr0([]) },
        minUtxoLovelace: GRANT_MIN_LOVELACE,
      }),
      ...walletDepositParts({
        script: this.scripts.walletScript,
        walletUtxo: await this.walletUtxo(),
        datum: EMPTY_WALLET_DATUM,
        deposit: claimed,
      }),
    ];
    return { built: await this.builder.build(parts, { payer: this.input.payer }), claimed };
  };

  /**
   * List position `name` at `priceLovelace`. A Smart Wallet Spend: the first
   * `threshold` members (or `signers`) must sign. Proceeds go to the multisig
   * address; the listing's seller credential is the multisig.
   */
  list = async (
    name: string,
    terms: { priceLovelace: bigint; maxFeeBps: number; signers?: string[] },
  ): Promise<{ built: BuiltTx; listing: Listing }> => {
    if (terms.priceLovelace <= 0n) throw new Error("Price must be positive");
    const validFrom = await chainTime(this.input.provider as never);
    const report = await this.input.positions.health(name, validFrom);
    if (report.status !== "Healthy" || report.best === null) {
      throw new Error(`Position ${name} is ${report.status} (${report.reasons.join(", ")}); not listing it`);
    }
    const minBacking = backingAt(report.best, validFrom);
    if (minBacking.length === 0) throw new Error(`Position ${name} has nothing left to vest`);
    const unit = this.input.positions.unit(name);
    const wallet = await this.walletUtxo();
    if (!wallet.output.amount.some((a) => a.unit === unit)) throw new Error(`The treasury does not hold position ${name}`);

    const listing: Listing = {
      sellerPayout: this.scripts.multisigAddress,
      sellerAuth: { kind: "script", hash: this.scripts.multisigHash },
      policyId: this.input.positions.scripts.policyId,
      positionName: name,
      priceLovelace: terms.priceLovelace,
      maxFeeBps: terms.maxFeeBps,
      minBacking,
    };
    const signers = terms.signers ?? this.record.members.slice(0, this.record.threshold);
    const parts: PartEntry[] = [
      ...signers.map((keyHash) => guard.pubKey({ keyHash })),
      spend.plutus({ utxo: wallet, script: this.scripts.walletScript, redeemer: { data: walletSpendRedeemer() } }),
      referenceInput({ utxo: await this.configUtxo() }),
      output({
        address: this.input.market.address,
        value: [{ unit, quantity: "1" }],
        datum: { type: "inline", data: listingData(listing) },
        label: "listing",
      }),
      output({
        address: this.address,
        value: subtractAssets(wallet.output.amount, [{ unit, quantity: "1" }]),
        datum: { type: "inline", data: walletDatumToData(EMPTY_WALLET_DATUM) },
      }),
    ];
    return { built: await this.builder.build(parts, { payer: this.input.payer }), listing };
  };

  /**
   * Cancel the treasury's listing `l`: the multisig authorises (M members
   * sign) and the NFT goes back into the wallet with a Deposit.
   */
  cancel = async (l: ListingUtxo, signers?: string[]): Promise<BuiltTx> => {
    if (l.listing.sellerAuth.kind !== "script" || l.listing.sellerAuth.hash !== this.scripts.multisigHash) {
      throw new Error("This listing is not the treasury's");
    }
    const unit = l.listing.policyId + l.listing.positionName;
    return this.builder.build(
      [
        spend.plutus({
          utxo: l.utxo,
          script: this.input.market.scripts.script,
          redeemer: { data: cancelRedeemer() },
          label: "listing",
        }),
        ...multisigApproval(this.scripts, signers ?? this.record.members.slice(0, this.record.threshold)),
        ...walletDepositParts({
          script: this.scripts.walletScript,
          walletUtxo: await this.walletUtxo(),
          datum: EMPTY_WALLET_DATUM,
          deposit: [{ unit, quantity: "1" }],
        }),
      ],
      { payer: this.input.payer },
    );
  };
}

/** A withdraw-0 from the multisig's stake credential, signed by `signers`. */
function multisigApproval(s: TreasuryScripts, signers: string[]): PartEntry[] {
  return [
    withdrawal.native({ rewardAddress: s.multisigRewardAddress, amount: 0n, script: s.multisigCbor }),
    ...signers.map((keyHash) => guard.pubKey({ keyHash })),
  ];
}

/** The payment key hash of a key address. */
export function memberKeyHash(address: string): string {
  const hash = deserializeAddress(address).pubKeyHash;
  if (!hash) throw new Error(`${address} has no key payment part`);
  return hash;
}
