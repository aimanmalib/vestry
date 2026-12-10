//// Position holder — validation logic.
//// See `spec/` for the protocol. `validators/position_holder.ak` is a thin
//// wrapper over `validate_withdraw` and `validate_publish`.
////
//// One holder script serves every position. A grant is a Linear Vesting UTxO
//// (contracts-library) whose `beneficiary` is this script's credential. The
//// grant is tied to its position NFT through the UTxO address: the stake
//// credential is `Inline(Script(<position NFT name>))`. The stake credential
//// is only a tag. It is never registered and holds no stake.
////
//// The Linear Vesting validator keeps that tag: every continuing output must
//// sit at the spent input's full address (payment and stake credential) with
//// the same datum. So the tag set at lock time stays with the grant until it
//// is fully claimed or cancelled.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use cardano/address.{Credential, Inline, Script}
use cardano/assets.{PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{InlineDatum, Input, Transaction}
use contracts_library/vesting/types.{VestingDatum}
use contracts_library/withdraw_zero

/// Is `input` at the Linear Vesting script (payment credential only; any
/// stake credential)?
pub fn is_vesting_input(input: Input, vesting_hash: ScriptHash) -> Bool {
  input.output.address.payment_credential == Script(vesting_hash)
}

/// Full validation of a withdraw-0 of the holder credential `own` in `tx`.
///
/// `vesting_hash` is the Linear Vesting script hash and `position_policy` the
/// position NFT policy. The withdrawal passes only if:
/// - every input at the vesting script has an inline `VestingDatum`;
/// - no vesting input has `locker == own`;
/// - at least one vesting input has `beneficiary == own`;
/// - each such input has a stake credential `Inline(Script(tag))`, and the
///   transaction spends a non-vesting input holding the position NFT
///   `(position_policy, tag)`.
///
/// > [!NOTE]
/// > The library's `is_authorized` treats one withdraw-0 as approval for every
/// > check on this credential in the transaction. That is why every dependent
/// > vesting input is checked, not just one.
///
/// > [!NOTE]
/// > Assumptions. Spending an input that holds the NFT is the holder's
/// > consent: with a key address the owner signs, with a script address that
/// > script decides. The NFT must sit outside the vesting script, or a grant
/// > could hold its own NFT and authorize itself. A tag the NFT policy never
/// > minted has no holder, so such a grant cannot be claimed. Inputs with a
/// > datum hash or no datum at the vesting script make the transaction fail;
/// > Linear Vesting cannot claim them anyway.
pub fn validate_withdraw(
  position_policy: PolicyId,
  vesting_hash: ScriptHash,
  own: Credential,
  tx: Transaction,
) -> Bool {
  let (vesting_inputs, other_inputs) = list.partition(
    tx.inputs,
    is_vesting_input(_, vesting_hash),
  )

  let tags = list.foldr(
    vesting_inputs,
    [],
    fn(input, tags) {
      expect InlineDatum(raw) = input.output.datum
      expect datum: VestingDatum = raw
      // A holder-locked grant could be cancelled with this withdrawal.
      expect datum.locker != own
      if datum.beneficiary == own {
        expect Some(Inline(Script(tag))) = input.output.address.stake_credential
        [tag, ..tags]
      } else {
        tags
      }
    },
  )

  and {
    tags != [],
    list.all(tags, holds_position(other_inputs, position_policy, _)),
  }
}

/// Does one of `inputs` hold at least one `(position_policy, name)`?
fn holds_position(
  inputs: List<Input>,
  position_policy: PolicyId,
  name: ByteArray,
) -> Bool {
  list.any(
    inputs,
    fn(input) {
      assets.quantity_of(input.output.value, position_policy, name) >= 1
    },
  )
}

/// Full validation of a certificate for the holder credential: the library's
/// withdraw-0 rule, unchanged. Registration passes; deregistration, delegation
/// and every other certificate fail. The deposit is paid once, at deploy.
pub fn validate_publish(certificate: Certificate) -> Bool {
  withdraw_zero.accept_registration(certificate)
}
