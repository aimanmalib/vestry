import {
  applyParamsToScript,
  type BuiltTx,
  type Data,
  deserializeAddress,
  mConStr0,
  mConStr1,
  mint,
  type NetworkInput,
  output,
  type PlutusScript,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  serializeData,
  spend,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  assertLockValue,
  assertValidBundle,
  claimParts,
  type Credential,
  registerWithdrawalScript,
  sortVestingBundle,
  type VestedAsset,
  type VestingDatum,
  vestingDatumToData,
  vestingScript,
} from "@contracts-library/meshjs";
import blake from "blakejs";

import { walletChangeAddress } from "./address.js";
import { bundledBlueprint } from "./blueprint.generated.js";
import { findValidator, type ContractProvider, LANGUAGE_VERSION } from "./contract.js";
import {
  assetUnit,
  decodeVestingDatum,
  type HealthContext,
  positionHealth,
  type PositionReport,
} from "./position-health.js";
import { chainTime } from "./settings.js";

// Positions: a library Linear Vesting grant whose claim right is a
// transferable NFT.
//
//   • position_mint (one global policy) mints exactly one token per seed UTxO;
//     the token name is blake2b_224(cbor(seed)), so it never repeats.
//   • The grant is locked at the library's vesting script, under a "tagged"
//     address: payment = Script(vesting_hash), stake = Script(<token name>).
//     The stake part is a permanent label (never registered): the library
//     keeps it on every remainder output.
//   • The grant's beneficiary is Script(holder_hash): one global
//     position_holder, registered once. It approves a claim (withdraw-0) only
//     if the transaction also spends an input holding the matching NFT.
//
// So whoever holds the NFT can claim, and selling the NFT sells the grant.
// This module is browser-safe (no Node-only imports).

/** Ada floor of the NFT output sent to the position's first owner. */
export const POSITION_OUTPUT_LOVELACE = 2_000_000n;
/** Ada floor of a grant output when the bundle holds less ada than this. */
export const GRANT_MIN_LOVELACE = 2_000_000n;

export type SeedRef = { txHash: string; outputIndex: number };

/** `OutputReference` as Plutus data: `Constr 0 [tx id, index]`. */
export function outputReferenceData(seed: SeedRef): Data {
  return mConStr0([seed.txHash, seed.outputIndex]);
}

/** The NFT name for a seed: blake2b_224 of the seed's CBOR (as on-chain). */
export function positionName(seed: SeedRef): string {
  const cbor = serializeData(outputReferenceData(seed), "Mesh");
  const bytes = new Uint8Array(cbor.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(cbor.slice(2 * i, 2 * i + 2), 16);
  return Array.from(blake.blake2b(bytes, undefined, 28), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** `PositionAction::Mint { seed }`. */
export const mintRedeemer = (seed: SeedRef): Data => mConStr0([outputReferenceData(seed)]);
/** `PositionAction::Burn`. */
export const burnRedeemer = (): Data => mConStr1([]);

/** The scripts and hashes of a position deployment. Pure. */
export type PositionScripts = {
  mintScript: PlutusScript;
  policyId: string;
  holderScript: PlutusScript;
  holderHash: string;
  vestingHash: string;
};

export function positionScripts(): PositionScripts {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component, " +
        "then the off-chain one.",
    );
  }
  const mintScript: PlutusScript = {
    code: applyParamsToScript(findValidator(bundledBlueprint, "position_mint.mint"), []),
    version: LANGUAGE_VERSION,
  };
  const policyId = resolveScriptHash(mintScript.code, LANGUAGE_VERSION);
  const vesting = vestingScript();
  const vestingHash = resolveScriptHash(vesting.code, vesting.version);
  const holderScript: PlutusScript = {
    code: applyParamsToScript(findValidator(bundledBlueprint, "position_holder.withdraw"), [
      policyId,
      vestingHash,
    ]),
    version: LANGUAGE_VERSION,
  };
  const holderHash = resolveScriptHash(holderScript.code, LANGUAGE_VERSION);
  return { mintScript, policyId, holderScript, holderHash, vestingHash };
}

/** The tagged vesting address of a position. */
export function tagAddress(vestingHash: string, name: string, networkId: number): string {
  return serializeAddressObj(scriptAddress(vestingHash, name, true), networkId);
}

/** The assets a grant output must hold: the bundle, with an ada floor. */
export function grantLockAssets(vesting: VestedAsset[], minLovelace = GRANT_MIN_LOVELACE) {
  const ada = vesting.find((a) => assetUnit(a) === "lovelace")?.total ?? 0n;
  const assets = [
    { unit: "lovelace", quantity: (ada > minLovelace ? ada : minLovelace).toString() },
  ];
  for (const a of vesting) {
    if (assetUnit(a) !== "lovelace") assets.push({ unit: assetUnit(a), quantity: a.total.toString() });
  }
  return assets;
}

export type GrantTerms = {
  vesting: VestedAsset[];
  startTime: number;
  endTime: number;
  recoveryTime: number;
  /** Who may take back the remainder after recoveryTime. Default: the wallet's key. */
  locker?: Credential;
  /** Who receives the position NFT. Default: the wallet's change address. */
  recipient?: string;
};

export type PositionContractInput = {
  provider: ContractProvider;
  wallet: TxWallet;
  network: NetworkInput;
  /** 0 for test networks, 1 for mainnet. Default 0. */
  networkId?: number;
};

export class PositionContract {
  readonly scripts: PositionScripts;
  readonly networkId: number;
  private readonly provider: ContractProvider;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;

  constructor(input: PositionContractInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.networkId = input.networkId ?? 0;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.scripts = positionScripts();
  }

  /** Full asset unit of a position NFT. */
  unit(name: string): string {
    return this.scripts.policyId + name;
  }

  tagAddress(name: string): string {
    return tagAddress(this.scripts.vestingHash, name, this.networkId);
  }

  /**
   * Register the global holder's stake credential (its `publish` handler
   * accepts registration only). Done once per deployment; the deposit stays.
   */
  registerHolder = async (): Promise<BuiltTx> =>
    this.builder.build([registerWithdrawalScript(this.scripts.holderScript)], {
      payer: this.wallet,
    });

  /**
   * One transaction: mint the position NFT from a wallet seed UTxO, lock the
   * grant at the tagged address with the holder as beneficiary, and send the
   * NFT to `recipient`.
   */
  createGrant = async (
    terms: GrantTerms,
  ): Promise<{ built: BuiltTx; name: string; unit: string; datum: VestingDatum; address: string }> => {
    const { utxos } = await this.builder.readPayer(this.wallet);
    const seed = utxos[0];
    if (seed === undefined) throw new Error("No UTxOs found in wallet");
    const name = positionName(seed);
    const unit = this.unit(name);

    const vesting = sortVestingBundle(terms.vesting);
    assertValidBundle(vesting);
    const locker: Credential = terms.locker ?? {
      kind: "key",
      hash: await walletKeyHash(this.wallet),
    };
    const datum: VestingDatum = {
      beneficiary: { kind: "script", hash: this.scripts.holderHash },
      locker,
      vesting,
      startTime: terms.startTime,
      endTime: terms.endTime,
      recoveryTime: terms.recoveryTime,
    };
    if (locker.kind === "script" && locker.hash === this.scripts.holderHash) {
      throw new Error("The locker cannot be the position holder");
    }
    if (!(datum.startTime < datum.endTime && datum.endTime < datum.recoveryTime)) {
      throw new Error("Invalid schedule: require startTime < endTime < recoveryTime");
    }
    const lockAssets = grantLockAssets(vesting);
    assertLockValue(datum, lockAssets, { minLovelace: GRANT_MIN_LOVELACE });

    const address = this.tagAddress(name);
    const recipient = terms.recipient ?? (await walletChangeAddress(this.wallet));
    const built = await this.builder.build(
      [
        spend.pubKey({ utxo: seed, label: "seed" }),
        mint.plutus({
          script: this.scripts.mintScript,
          redeemer: { data: mintRedeemer(seed) },
          assets: { [name]: 1n },
        }),
        output({
          address,
          value: lockAssets,
          datum: { type: "inline", data: vestingDatumToData(datum) },
          label: "grant",
        }),
        output({
          address: recipient,
          value: [
            { unit: "lovelace", quantity: POSITION_OUTPUT_LOVELACE.toString() },
            { unit, quantity: "1" },
          ],
          label: "position",
        }),
      ],
      { payer: this.wallet },
    );
    return { built, name, unit, datum, address };
  };

  /** Every UTxO at the position's tagged address. */
  grantUtxos = async (name: string): Promise<UTxO[]> =>
    this.provider.fetchAddressUTxOs(this.tagAddress(name));

  healthContext(name: string, now: number, recoveryWarningMs?: number): HealthContext {
    return {
      positionName: name,
      holderHash: this.scripts.holderHash,
      vestingHash: this.scripts.vestingHash,
      now,
      recoveryWarningMs,
    };
  }

  /** Health of a position, at chain time unless `now` is given. */
  health = async (name: string, now?: number, recoveryWarningMs?: number): Promise<PositionReport> => {
    const at = now ?? (await chainTime(this.provider));
    return positionHealth(await this.grantUtxos(name), this.healthContext(name, at, recoveryWarningMs));
  };

  /** The wallet UTxO that holds the position NFT, if any. */
  private async heldPosition(name: string) {
    const { utxos } = await this.builder.readPayer(this.wallet);
    const unit = this.unit(name);
    return utxos.find((u) => (u.value[unit] ?? 0n) > 0n);
  }

  /** Whether this wallet holds the position NFT. */
  holds = async (name: string): Promise<boolean> => (await this.heldPosition(name)) !== undefined;

  /**
   * Claim what has vested on the position's best grant. The wallet must hold
   * the NFT: it is spent and returns as change, which is what the holder
   * checks. `grant` overrides the grant UTxO (tests use it to try fakes).
   */
  claim = async (name: string, options: { grant?: UTxO; validFrom?: number } = {}): Promise<BuiltTx> => {
    const validFrom = options.validFrom ?? (await chainTime(this.provider));
    let grant = options.grant;
    if (grant === undefined) {
      const report = await this.health(name, validFrom);
      if (report.best === null || report.status === "Unbacked") {
        throw new Error(`Position ${name} has no valid grant (${report.reasons.join(", ")})`);
      }
      grant = report.best.utxo;
    }
    const datum = decodeVestingDatum(grant.output.plutusData ?? "");
    const held = await this.heldPosition(name);
    const parts = claimParts({
      vestingUtxo: grant,
      datum,
      validFrom,
      authorizer: { scriptCbor: this.scripts.holderScript.code, redeemer: mConStr0([]) },
      minUtxoLovelace: GRANT_MIN_LOVELACE,
    });
    // Without the NFT the holder rejects the claim; still build it so the
    // failure comes from the chain rules, not from this library.
    if (held !== undefined) parts.push(spend.pubKey({ utxo: held, label: "position" }));
    return this.builder.build(parts, { payer: this.wallet });
  };

  /**
   * Burn the position NFT. Refused off-chain while a real grant still holds
   * value (burning would orphan it until recoveryTime).
   */
  close = async (name: string, options: { force?: boolean } = {}): Promise<BuiltTx> => {
    if (!options.force) {
      const report = await this.health(name);
      const live = report.grants.filter((g) => g.status !== "Unbacked");
      if (live.length > 0) {
        throw new Error(`Position ${name} still backs ${live.length} grant UTxO(s); claim them first`);
      }
    }
    const held = await this.heldPosition(name);
    if (held === undefined) throw new Error(`This wallet does not hold position ${name}`);
    return this.builder.build(
      [
        spend.pubKey({ utxo: held, label: "position" }),
        mint.plutus({
          script: this.scripts.mintScript,
          redeemer: { data: burnRedeemer() },
          assets: { [name]: -1n },
        }),
      ],
      { payer: this.wallet },
    );
  };
}

/** Payment key hash of a wallet's change address. */
async function walletKeyHash(wallet: TxWallet): Promise<string> {
  const hash = deserializeAddress(await walletChangeAddress(wallet)).pubKeyHash;
  if (!hash) throw new Error("The wallet's change address has no key payment part");
  return hash;
}
