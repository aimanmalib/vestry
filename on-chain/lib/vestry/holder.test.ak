use cardano/address.{
  Address, Credential, Inline, Pointer, Script, StakeCredential, VerificationKey,
}
use cardano/assets.{Assets, add, from_asset, from_lovelace}
use cardano/certificate.{
  AlwaysAbstain, DelegateBlockProduction, DelegateCredential, DelegateVote,
  RegisterAndDelegateCredential, RegisterCredential,
  RegisterDelegateRepresentative, UnregisterCredential,
}
use cardano/transaction.{
  Datum, DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference,
  Transaction, placeholder,
}
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use vestry/holder.{validate_publish, validate_withdraw}
use vestry/position.{position_name}

// ----------------------------------------------------------------- fixtures

const policy = #"55555555555555555555555555555555555555555555555555555555"

const other_policy = #"66666666666666666666666666666666666666666666666666666666"

const holder_hash = #"77777777777777777777777777777777777777777777777777777777"

const vesting_hash = #"88888888888888888888888888888888888888888888888888888888"

const locker_key = #"99999999999999999999999999999999999999999999999999999999"

const owner_key = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const seed_tx =
  #"abababababababababababababababababababababababababababababababab"

const in_tx =
  #"cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"

fn own() -> Credential {
  Script(holder_hash)
}

fn locker() -> Credential {
  VerificationKey(locker_key)
}

/// The NFT name of position `n`.
fn name(n: Int) -> ByteArray {
  position_name(OutputReference { transaction_id: seed_tx, output_index: n })
}

/// The address tag of position `n`.
fn tag(n: Int) -> Option<StakeCredential> {
  Some(Inline(Script(name(n))))
}

fn out_ref(index: Int) -> OutputReference {
  OutputReference { transaction_id: in_tx, output_index: index }
}

fn grant(beneficiary: Credential, locker: Credential) -> VestingDatum {
  VestingDatum {
    beneficiary,
    locker,
    vesting: [VestedAsset { policy: "", name: "", total: 10_000_000 }],
    start_time: 1_000,
    end_time: 2_000,
    recovery_time: 3_000,
  }
}

/// A vesting UTxO with the given stake credential, datum and extra value.
fn vesting_input_with(
  index: Int,
  stake: Option<StakeCredential>,
  datum: Datum,
  value: Assets,
) -> Input {
  Input {
    output_reference: out_ref(index),
    output: Output {
      address: Address {
        payment_credential: Script(vesting_hash),
        stake_credential: stake,
      },
      value: add(value, "", "", 10_000_000),
      datum,
      reference_script: None,
    },
  }
}

/// A holder grant for position `n`, locked by `locker()`.
fn position_input(index: Int, n: Int) -> Input {
  vesting_input_with(
    index,
    tag(n),
    InlineDatum(grant(own(), locker())),
    assets.zero,
  )
}

/// A wallet UTxO holding `value`.
fn wallet_input(index: Int, value: Assets) -> Input {
  Input {
    output_reference: out_ref(index),
    output: Output {
      address: address.from_verification_key(owner_key),
      value: add(value, "", "", 2_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// A wallet UTxO holding the NFT of position `n`.
fn nft_input(index: Int, n: Int) -> Input {
  wallet_input(index, from_asset(policy, name(n), 1))
}

/// A transaction spending `inputs`, with the holder's withdraw-0.
fn claim_tx(inputs: List<Input>) -> Transaction {
  Transaction { ..placeholder, inputs, withdrawals: [Pair(own(), 0)] }
}

fn check(tx: Transaction) -> Bool {
  validate_withdraw(policy, vesting_hash, own(), tx)
}

// ------------------------------------------------------------ withdraw: pass

test holder_claims_with_nft() {
  check(claim_tx([position_input(0, 0), nft_input(1, 0)]))
}

test holder_claims_two_positions_with_both_nfts() {
  check(
    claim_tx(
      [
        position_input(0, 0),
        position_input(1, 1),
        wallet_input(
          2,
          from_asset(policy, name(0), 1) |> add(policy, name(1), 1),
        ),
      ],
    ),
  )
}

test holder_ignores_grants_of_other_beneficiaries() {
  let other = vesting_input_with(
    2,
    None,
    InlineDatum(grant(VerificationKey(owner_key), locker())),
    assets.zero,
  )
  check(claim_tx([other, position_input(0, 0), nft_input(1, 0)]))
}

test holder_ignores_unrelated_script_inputs() {
  let elsewhere = Input {
    output_reference: out_ref(5),
    output: Output {
      address: address.from_script(other_policy),
      value: from_lovelace(2_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
  check(claim_tx([elsewhere, position_input(0, 0), nft_input(1, 0)]))
}

// ---------------------------------------------- I1: only the NFT holder claims

test i1_withdraw_without_nft_fails() {
  !check(claim_tx([position_input(0, 0), wallet_input(1, assets.zero)]))
}

test i1_nft_of_another_position_fails() {
  !check(claim_tx([position_input(0, 0), nft_input(1, 1)]))
}

test i1_same_name_other_policy_fails() {
  !check(
    claim_tx(
      [
        position_input(0, 0),
        wallet_input(1, from_asset(other_policy, name(0), 1)),
      ],
    ),
  )
}

test i1_nft_as_reference_input_fails() {
  !check(
    Transaction {
      ..claim_tx([position_input(0, 0)]),
      reference_inputs: [nft_input(1, 0)],
    },
  )
}

/// A grant holding its own NFT would authorize itself.
test i1_nft_inside_vesting_utxo_fails() {
  !check(
    claim_tx(
      [
        vesting_input_with(
          0,
          tag(0),
          InlineDatum(grant(own(), locker())),
          from_asset(policy, name(0), 1),
        ),
      ],
    ),
  )
}

/// The NFT held in another holder grant does not count either.
test i1_nft_inside_other_grant_fails() {
  !check(
    claim_tx(
      [
        position_input(0, 0),
        vesting_input_with(
          1,
          tag(1),
          InlineDatum(grant(own(), locker())),
          from_asset(policy, name(0), 1),
        ),
        nft_input(2, 1),
      ],
    ),
  )
}

// ------------------------------------- J3: binding between grant and NFT

test j3_no_vesting_input_fails() {
  !check(claim_tx([nft_input(1, 0)]))
}

test j3_no_dependent_vesting_input_fails() {
  let other = vesting_input_with(
    0,
    tag(0),
    InlineDatum(grant(VerificationKey(owner_key), locker())),
    assets.zero,
  )
  !check(claim_tx([other, nft_input(1, 0)]))
}

/// One NFT cannot authorize two positions.
test j3_one_nft_two_positions_fails() {
  !check(
    claim_tx([position_input(0, 0), position_input(1, 1), nft_input(2, 0)]),
  )
}

/// A holder-locked grant could be cancelled by any withdraw-0.
test j3_holder_as_locker_fails() fail {
  let cancelable = vesting_input_with(
    2,
    tag(1),
    InlineDatum(grant(VerificationKey(owner_key), own())),
    assets.zero,
  )
  check(claim_tx([position_input(0, 0), nft_input(1, 0), cancelable]))
}

test j3_holder_as_beneficiary_and_locker_fails() fail {
  let input = vesting_input_with(
    0,
    tag(0),
    InlineDatum(grant(own(), own())),
    assets.zero,
  )
  check(claim_tx([input, nft_input(1, 0)]))
}

test j3_untagged_grant_fails() fail {
  let input = vesting_input_with(
    0,
    None,
    InlineDatum(grant(own(), locker())),
    assets.zero,
  )
  check(claim_tx([input, nft_input(1, 0)]))
}

test j3_key_tag_fails() fail {
  let input = vesting_input_with(
    0,
    Some(Inline(VerificationKey(name(0)))),
    InlineDatum(grant(own(), locker())),
    assets.zero,
  )
  check(claim_tx([input, nft_input(1, 0)]))
}

test j3_pointer_tag_fails() fail {
  let input = vesting_input_with(
    0,
    Some(Pointer { slot_number: 1, transaction_index: 0, certificate_index: 0 }),
    InlineDatum(grant(own(), locker())),
    assets.zero,
  )
  check(claim_tx([input, nft_input(1, 0)]))
}

test j3_datum_hash_vesting_input_fails() fail {
  let hashed = vesting_input_with(2, tag(1), DatumHash(name(1)), assets.zero)
  check(claim_tx([position_input(0, 0), nft_input(1, 0), hashed]))
}

test j3_foreign_datum_vesting_input_fails() fail {
  let junk = vesting_input_with(2, tag(1), InlineDatum(42), assets.zero)
  check(claim_tx([position_input(0, 0), nft_input(1, 0), junk]))
}

// ------------------------------------------- I4: no deregistration or delegation

test holder_publish_register_passes() {
  validate_publish(RegisterCredential { credential: own(), deposit: Never })
}

test i4_unregister_fails() {
  !validate_publish(UnregisterCredential { credential: own(), refund: Never })
}

test i4_delegate_stake_fails() {
  !validate_publish(
    DelegateCredential {
      credential: own(),
      delegate: DelegateBlockProduction { stake_pool: locker_key },
    },
  )
}

test i4_delegate_vote_fails() {
  !validate_publish(
    DelegateCredential {
      credential: own(),
      delegate: DelegateVote { delegate_representative: AlwaysAbstain },
    },
  )
}

test i4_register_and_delegate_fails() {
  !validate_publish(
    RegisterAndDelegateCredential {
      credential: own(),
      delegate: DelegateBlockProduction { stake_pool: locker_key },
      deposit: 2_000_000,
    },
  )
}

test i4_register_drep_fails() {
  !validate_publish(
    RegisterDelegateRepresentative {
      delegate_representative: own(),
      deposit: 500_000_000,
    },
  )
}
