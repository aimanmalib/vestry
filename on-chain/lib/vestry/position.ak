//// Position NFT minting policy — validation logic.
//// See `spec/` for the protocol. `validators/position_mint.ak` is a thin
//// wrapper over `validate_mint`.
////
//// A position NFT marks one vesting grant. Each NFT is unique: its asset name
//// is derived from a seed UTxO that the minting transaction must spend, and a
//// UTxO can be spent only once.

use aiken/cbor
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{blake2b_224}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}

/// Redeemer of the position minting policy.
pub type PositionAction {
  /// Mint one position NFT, made unique by spending `seed`.
  Mint { seed: OutputReference }
  /// Burn position NFTs. Nothing can be minted under this redeemer.
  Burn
}

/// The asset name of the position NFT minted with `seed`:
/// `blake2b_224(cbor.serialise(seed))`, 28 bytes.
///
/// Off-chain code must hash the same bytes. Aiken serialises an
/// `OutputReference` as constructor 0 with an indefinite-length field list:
/// `d8799f 5820 <transaction_id> <output_index> ff`.
pub fn position_name(seed: OutputReference) -> AssetName {
  blake2b_224(cbor.serialise(seed))
}

/// Full validation of the minting policy `policy_id` for `tx`.
///
/// `Mint { seed }` passes only if:
/// - the transaction mints or burns exactly one asset name under `policy_id`,
///   with quantity `1`;
/// - that name is `position_name(seed)`;
/// - `seed` is one of the transaction inputs.
///
/// `Burn` passes only if the transaction touches at least one asset name
/// under `policy_id` and every quantity under it is negative.
///
/// > [!NOTE]
/// > Uniqueness rests on the ledger rule that an output can be spent once.
/// > The policy does not check where the NFT goes or what else the
/// > transaction does: other validators (vesting, holder, market) do that.
/// > Burning is open to any holder of the NFT, since only the holder can
/// > spend it.
pub fn validate_mint(
  action: PositionAction,
  policy_id: PolicyId,
  tx: Transaction,
) -> Bool {
  let minted = tx.mint |> assets.tokens(policy_id) |> dict.to_pairs()
  when action is {
    Mint { seed } -> {
      expect [Pair(name, quantity)] = minted
      and {
        quantity == 1,
        name == position_name(seed),
        list.any(tx.inputs, fn(input) { input.output_reference == seed }),
      }
    }
    Burn -> and {
        minted != [],
        list.all(minted, fn(Pair(_, quantity)) { quantity < 0 }),
      }
  }
}
