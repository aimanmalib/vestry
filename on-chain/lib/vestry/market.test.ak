use aiken/fuzz
use aiken/interval
use cardano/address.{Address, Credential, Inline, Script, VerificationKey}
use cardano/assets.{Assets, add, from_asset, from_lovelace}
use cardano/transaction.{
  Datum, DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference,
  Transaction, placeholder,
}
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use helpers.{
  mock_settings_input, test_params, test_settings_policy,
  test_settings_token_name, test_treasury,
}
use protocol_settings.{Params}
use vestry/market.{
  Backing, Buy, Cancel, Listing, MarketAction, effective_fee_bps, fee_cap_bps,
  fee_for, validate_spend,
}
use vestry/position.{position_name}

// ----------------------------------------------------------------- fixtures

const policy = #"55555555555555555555555555555555555555555555555555555555"

const other_policy = #"66666666666666666666666666666666666666666666666666666666"

const holder_hash = #"77777777777777777777777777777777777777777777777777777777"

const vesting_hash = #"88888888888888888888888888888888888888888888888888888888"

const market_hash = #"44444444444444444444444444444444444444444444444444444444"

const locker_key = #"99999999999999999999999999999999999999999999999999999999"

const seller_key = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const buyer_key = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const seed_tx =
  #"abababababababababababababababababababababababababababababababab"

const in_tx =
  #"cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"

/// 100 ADA.
const price = 100_000_000

/// What the backing grant must still hold: 5 ADA.
const backing = 5_000_000

/// The market's buyer window: 500 ms. The fixture grant ends at 2 000 and
/// may be recovered from 3 000, so a buy is valid while it lands by 2 500.
const buyer_window = 500

/// The latest time the honest buy can land at.
const latest = 2_400

/// The NFT name of position `n`.
fn name(n: Int) -> ByteArray {
  position_name(OutputReference { transaction_id: seed_tx, output_index: n })
}

fn out_ref(index: Int) -> OutputReference {
  OutputReference { transaction_id: in_tx, output_index: index }
}

fn seller() -> Address {
  address.from_verification_key(seller_key)
}

fn buyer() -> Address {
  address.from_verification_key(buyer_key)
}

/// A listing of position `n` at `price`, accepting up to 2% fee.
fn listing(n: Int) -> Listing {
  Listing {
    seller_payout: seller(),
    seller_auth: VerificationKey(seller_key),
    position: (policy, name(n)),
    price_lovelace: price,
    max_fee_bps: 200,
    min_backing: [Backing { policy: "", name: "", quantity: backing }],
  }
}

/// A market UTxO with `value` (plus 2 ADA) and `datum`.
fn listing_input_with(index: Int, value: Assets, datum: Listing) -> Input {
  Input {
    output_reference: out_ref(index),
    output: Output {
      address: address.from_script(market_hash),
      value: add(value, "", "", 2_000_000),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

/// The listing of position `n`, holding its NFT.
fn listing_input(index: Int, n: Int) -> Input {
  listing_input_with(index, from_asset(policy, name(n), 1), listing(n))
}

fn grant_datum(beneficiary: Credential, locker: Credential) -> VestingDatum {
  VestingDatum {
    beneficiary,
    locker,
    vesting: [VestedAsset { policy: "", name: "", total: 10_000_000 }],
    start_time: 1_000,
    end_time: 2_000,
    recovery_time: 3_000,
  }
}

/// A UTxO at `payment` + `stake` with `datum` and `lovelace`.
fn grant_with(
  payment: ByteArray,
  stake: ByteArray,
  datum: Datum,
  lovelace: Int,
) -> Input {
  Input {
    output_reference: out_ref(50),
    output: Output {
      address: Address {
        payment_credential: Script(payment),
        stake_credential: Some(Inline(Script(stake))),
      },
      value: from_lovelace(lovelace),
      datum,
      reference_script: None,
    },
  }
}

/// The live grant backing position `n`, still holding `lovelace`.
fn grant(n: Int, lovelace: Int) -> Input {
  grant_with(
    vesting_hash,
    name(n),
    InlineDatum(grant_datum(Script(holder_hash), VerificationKey(locker_key))),
    lovelace,
  )
}

/// An output paying `lovelace` to `to`, tagged with the listing `index`.
fn pay(to: Address, lovelace: Int, index: Int) -> Output {
  Output {
    address: to,
    value: from_lovelace(lovelace),
    datum: InlineDatum(out_ref(index)),
    reference_script: None,
  }
}

/// The buyer's new output holding position `n`.
fn nft_out(n: Int) -> Output {
  Output {
    address: buyer(),
    value: from_asset(policy, name(n), 1) |> add("", "", 2_000_000),
    datum: NoDatum,
    reference_script: None,
  }
}

/// A buy of listing 0 (position 0) under `params`, with `outputs` and the
/// extra reference inputs `refs`.
fn buy_tx_with(
  params: Params,
  inputs: List<Input>,
  outputs: List<Output>,
  refs: List<Input>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs,
    outputs,
    reference_inputs: [mock_settings_input(params), ..refs],
    validity_range: interval.before(latest),
  }
}

/// The honest buy of listing 0 at 1% settings fee: 99 ADA to the seller,
/// 1 ADA to the treasury, a live grant as reference.
fn honest_buy(paused: Bool) -> Transaction {
  buy_tx_with(
    test_params(paused),
    [listing_input(0, 0)],
    [
      pay(seller(), 99_000_000, 0),
      pay(test_treasury(), 1_000_000, 0),
      nft_out(0),
    ],
    [grant(0, backing)],
  )
}

fn check_with(
  datum: Listing,
  action: MarketAction,
  index: Int,
  tx: Transaction,
) -> Bool {
  validate_spend(
    test_settings_policy,
    test_settings_token_name,
    policy,
    holder_hash,
    vesting_hash,
    buyer_window,
    datum,
    action,
    out_ref(index),
    tx,
  )
}

/// Validate spending listing 0 (position 0) with `action`.
fn check(action: MarketAction, tx: Transaction) -> Bool {
  check_with(listing(0), action, 0, tx)
}

fn params_with_fee(bps: Int) -> Params {
  Params { ..test_params(False), market_fee_bps: bps }
}

// ----------------------------------------------------------------- buy: pass

test buy_pays_seller_and_treasury() {
  check(Buy, honest_buy(False))
}

test buy_with_zero_fee_needs_no_treasury_output() {
  check(
    Buy,
    buy_tx_with(
      params_with_fee(0),
      [listing_input(0, 0)],
      [pay(seller(), price, 0), nft_out(0)],
      [grant(0, backing)],
    ),
  )
}

test buy_overpaying_passes() {
  check(
    Buy,
    buy_tx_with(
      test_params(False),
      [listing_input(0, 0)],
      [pay(seller(), price, 0), pay(test_treasury(), price, 0)],
      [grant(0, backing)],
    ),
  )
}

test buy_seller_paid_in_two_tagged_outputs_passes() {
  check(
    Buy,
    buy_tx_with(
      test_params(False),
      [listing_input(0, 0)],
      [
        pay(seller(), 50_000_000, 0),
        pay(seller(), 49_000_000, 0),
        pay(test_treasury(), 1_000_000, 0),
      ],
      [grant(0, backing)],
    ),
  )
}

test buy_when_seller_is_treasury_needs_full_price() {
  let own = Listing { ..listing(0), seller_payout: test_treasury() }
  let tx = fn(lovelace) {
    buy_tx_with(
      test_params(False),
      [listing_input_with(0, from_asset(policy, name(0), 1), own)],
      [pay(test_treasury(), lovelace, 0)],
      [grant(0, backing)],
    )
  }
  and {
    check_with(own, Buy, 0, tx(price)),
    !check_with(own, Buy, 0, tx(price - 1)),
  }
}

test buy_two_listings_each_paid_passes() {
  let tx = buy_tx_with(
    test_params(False),
    [listing_input(0, 0), listing_input(1, 1)],
    [
      pay(seller(), 99_000_000, 0),
      pay(test_treasury(), 1_000_000, 0),
      pay(seller(), 99_000_000, 1),
      pay(test_treasury(), 1_000_000, 1),
    ],
    [grant(0, backing), grant(1, backing)],
  )
  and {
    check_with(listing(0), Buy, 0, tx),
    check_with(listing(1), Buy, 1, tx),
  }
}

// ------------------------------- I5: seller paid, one tagged output per listing

test i5_underpaid_seller_fails() {
  !check(
    Buy,
    buy_tx_with(
      test_params(False),
      [listing_input(0, 0)],
      [pay(seller(), 98_999_999, 0), pay(test_treasury(), 1_000_000, 0)],
      [grant(0, backing)],
    ),
  )
}

test i5_untagged_payment_fails() {
  let untagged = Output { ..pay(seller(), price, 0), datum: NoDatum }
  !check(
    Buy,
    buy_tx_with(
      test_params(False),
      [listing_input(0, 0)],
      [untagged, pay(test_treasury(), 1_000_000, 0)],
      [grant(0, backing)],
    ),
  )
}

test i5_payment_tagged_for_another_listing_fails() {
  !check(
    Buy,
    buy_tx_with(
      test_params(False),
      [listing_input(0, 0)],
      [pay(seller(), price, 7), pay(test_treasury(), 1_000_000, 0)],
      [grant(0, backing)],
    ),
  )
}

test i5_payment_to_wrong_address_fails() {
  !check(
    Buy,
    buy_tx_with(
      test_params(False),
      [listing_input(0, 0)],
      [pay(buyer(), price, 0), pay(test_treasury(), 1_000_000, 0)],
      [grant(0, backing)],
    ),
  )
}

test i5_two_listings_one_payment_fails() {
  let tx = buy_tx_with(
    test_params(False),
    [listing_input(0, 0), listing_input(1, 1)],
    [
      pay(seller(), 99_000_000, 0),
      pay(test_treasury(), 1_000_000, 0),
      nft_out(0),
      nft_out(1),
    ],
    [grant(0, backing), grant(1, backing)],
  )
  !check_with(listing(1), Buy, 1, tx)
}

test i5_treasury_underpaid_fails() {
  !check(
    Buy,
    buy_tx_with(
      test_params(False),
      [listing_input(0, 0)],
      [pay(seller(), 99_000_000, 0), pay(test_treasury(), 999_999, 0)],
      [grant(0, backing)],
    ),
  )
}

/// Random price and fee rates: paying exactly the seller's share and the fee
/// passes; one lovelace less to the seller fails.
test prop_i5_exact_payment_passes_one_less_fails(
  x via fuzz.tuple3(
    fuzz.int_between(2, 1_000_000_000_000),
    fuzz.int_between(-100, 20_000),
    fuzz.int_between(0, 20_000),
  ),
) {
  let (p, settings_bps, listing_bps) = x
  let own = Listing {
    ..listing(0),
    price_lovelace: p,
    max_fee_bps: listing_bps,
  }
  let fee = fee_for(p, effective_fee_bps(settings_bps, listing_bps))
  let tx = fn(seller_paid) {
    buy_tx_with(
      params_with_fee(settings_bps),
      [listing_input_with(0, from_asset(policy, name(0), 1), own)],
      [pay(seller(), seller_paid, 0), pay(test_treasury(), fee, 0)],
      [grant(0, backing)],
    )
  }
  and {
    check_with(own, Buy, 0, tx(p - fee)),
    !check_with(own, Buy, 0, tx(p - fee - 1)),
  }
}

// ------------------------------------- I6: fee <= min(settings, datum, 500 bps)

/// The fee never exceeds any of the three caps, and is never negative.
test prop_i6_fee_never_exceeds_caps(
  x via fuzz.tuple3(
    fuzz.int_between(0, 1_000_000_000_000),
    fuzz.int_between(-20_000, 20_000),
    fuzz.int_between(-20_000, 20_000),
  ),
) {
  let (p, settings_bps, listing_bps) = x
  let rate = effective_fee_bps(settings_bps, listing_bps)
  let fee = fee_for(p, rate)
  and {
    rate >= 0,
    rate <= fee_cap_bps,
    rate <= settings_bps || settings_bps < 0,
    rate <= listing_bps || listing_bps < 0,
    fee >= 0,
    fee * 10_000 <= p * fee_cap_bps,
  }
}

test i6_raised_settings_fee_keeps_listing_cap() {
  // Settings now ask 4%; the listing accepted 2%, so 2% is charged.
  check(
    Buy,
    buy_tx_with(
      params_with_fee(400),
      [listing_input(0, 0)],
      [pay(seller(), 98_000_000, 0), pay(test_treasury(), 2_000_000, 0)],
      [grant(0, backing)],
    ),
  )
}

test i6_fee_above_hard_cap_is_never_charged() {
  // Settings and listing both allow 90%; the hard cap keeps it at 5%.
  let own = Listing { ..listing(0), max_fee_bps: 9_000 }
  check_with(
    own,
    Buy,
    0,
    buy_tx_with(
      params_with_fee(9_000),
      [listing_input_with(0, from_asset(policy, name(0), 1), own)],
      [pay(seller(), 95_000_000, 0), pay(test_treasury(), 5_000_000, 0)],
      [grant(0, backing)],
    ),
  )
}

test i6_fee_rounds_down() {
  // 1% of 199 lovelace is 1.99, charged as 1.
  fee_for(199, effective_fee_bps(100, 200)) == 1
}

// ------------------------------------------------ I7: pause blocks Buy only

test i7_buy_while_paused_fails() {
  !check(Buy, honest_buy(True))
}

test i7_cancel_while_paused_passes() {
  check(
    Cancel,
    Transaction {
      ..honest_buy(True),
      outputs: [nft_out(0)],
      extra_signatories: [seller_key],
    },
  )
}

test i7_buy_without_settings_fails() fail {
  check(
    Buy,
    Transaction { ..honest_buy(False), reference_inputs: [grant(0, backing)] },
  )
}

// ---------------------------------------- I8: no NFT in the listing, no Buy

test i8_listing_without_nft_fails() {
  !check(
    Buy,
    Transaction {
      ..honest_buy(False),
      inputs: [listing_input_with(0, assets.zero, listing(0))],
    },
  )
}

test i8_same_name_other_policy_fails() {
  let fake = Listing { ..listing(0), position: (other_policy, name(0)) }
  !check_with(
    fake,
    Buy,
    0,
    Transaction {
      ..honest_buy(False),
      inputs: [
        listing_input_with(0, from_asset(other_policy, name(0), 1), fake),
      ],
    },
  )
}

test i8_nft_of_another_position_fails() {
  !check(
    Buy,
    Transaction {
      ..honest_buy(False),
      inputs: [
        listing_input_with(0, from_asset(policy, name(1), 1), listing(0)),
      ],
    },
  )
}

// ------------------- I9: a successful Buy means the NFT controls a live grant

fn buy_with_backing(refs: List<Input>) -> Transaction {
  Transaction {
    ..honest_buy(False),
    reference_inputs: [mock_settings_input(test_params(False)), ..refs],
  }
}

test i9_no_backing_grant_fails() {
  !check(Buy, buy_with_backing([]))
}

test i9_grant_of_another_position_fails() {
  !check(Buy, buy_with_backing([grant(1, backing)]))
}

test i9_underfunded_grant_fails() {
  !check(Buy, buy_with_backing([grant(0, backing - 1)]))
}

test i9_grant_spent_not_referenced_fails() {
  !check(
    Buy,
    Transaction {
      ..buy_with_backing([]),
      inputs: [listing_input(0, 0), grant(0, backing)],
    },
  )
}

test i9_grant_at_other_script_fails() {
  let fake = grant_with(
    other_policy,
    name(0),
    InlineDatum(grant_datum(Script(holder_hash), VerificationKey(locker_key))),
    backing,
  )
  !check(Buy, buy_with_backing([fake]))
}

test i9_grant_without_tag_fails() {
  let Input { output_reference, output } = grant(0, backing)
  let untagged = Input {
    output_reference,
    output: Output { ..output, address: address.from_script(vesting_hash) },
  }
  !check(Buy, buy_with_backing([untagged]))
}

test i9_grant_for_other_beneficiary_fails() {
  let fake = grant_with(
    vesting_hash,
    name(0),
    InlineDatum(
      grant_datum(VerificationKey(seller_key), VerificationKey(locker_key)),
    ),
    backing,
  )
  !check(Buy, buy_with_backing([fake]))
}

test i9_holder_locked_grant_fails() {
  let fake = grant_with(
    vesting_hash,
    name(0),
    InlineDatum(grant_datum(Script(holder_hash), Script(holder_hash))),
    backing,
  )
  !check(Buy, buy_with_backing([fake]))
}

test i9_grant_with_bad_times_fails() {
  let base = grant_datum(Script(holder_hash), VerificationKey(locker_key))
  let at = fn(datum: VestingDatum) {
    grant_with(vesting_hash, name(0), InlineDatum(datum), backing)
  }
  and {
    !check(
      Buy,
      buy_with_backing([at(VestingDatum { ..base, end_time: 1_000 })]),
    ),
    !check(
      Buy,
      buy_with_backing([at(VestingDatum { ..base, recovery_time: 2_000 })]),
    ),
  }
}

test i9_grant_with_datum_hash_fails() {
  let fake = grant_with(
    vesting_hash,
    name(0),
    DatumHash(#"00000000000000000000000000000000000000000000000000000000"),
    backing,
  )
  !check(Buy, buy_with_backing([fake]))
}

test i9_grant_with_foreign_datum_fails() {
  let fake = grant_with(vesting_hash, name(0), InlineDatum(out_ref(0)), backing)
  !check(Buy, buy_with_backing([fake]))
}

test i9_backing_checks_each_listed_asset() {
  let own = Listing {
    ..listing(0),
    min_backing: [
      Backing { policy: "", name: "", quantity: backing },
      Backing { policy: other_policy, name: "tVEST", quantity: 10 },
    ],
  }
  let tx = fn(tokens) {
    let Input { output_reference, output } = grant(0, backing)
    let ref = Input {
      output_reference,
      output: Output {
        ..output,
        value: add(output.value, other_policy, "tVEST", tokens),
      },
    }
    Transaction {
      ..honest_buy(False),
      inputs: [listing_input_with(0, from_asset(policy, name(0), 1), own)],
      reference_inputs: [mock_settings_input(test_params(False)), ref],
    }
  }
  and {
    check_with(own, Buy, 0, tx(10)),
    !check_with(own, Buy, 0, tx(9)),
  }
}

/// The honest buy of listing 0 backed by a grant recoverable from `recovery`,
/// landing by `upper`.
fn buy_with_recovery_until(recovery: Int, upper: Int) -> Transaction {
  let datum = VestingDatum {
    ..grant_datum(Script(holder_hash), VerificationKey(locker_key)),
    recovery_time: recovery,
  }
  Transaction {
    ..buy_with_backing(
      [grant_with(vesting_hash, name(0), InlineDatum(datum), backing)],
    ),
    validity_range: interval.before(upper),
  }
}

test i9_rejects_recovery_inside_buyer_window() {
  and {
    // Lands by 2 400: the window runs to 2 900, past recovery at 2 800.
    !check(Buy, buy_with_recovery_until(2_800, latest)),
    // Lands before end_time: the window runs from end_time (2 000) to 2 500.
    !check(Buy, buy_with_recovery_until(2_499, 1_500)),
    check(Buy, buy_with_recovery_until(2_500, 1_500)),
  }
}

test i9_rejects_unbounded_validity() {
  and {
    !check(
      Buy,
      Transaction { ..honest_buy(False), validity_range: interval.everything },
    ),
    !check(
      Buy,
      Transaction { ..honest_buy(False), validity_range: interval.after(0) },
    ),
  }
}

test i9_accepts_at_buyer_window_boundary() {
  and {
    // recovery (3 000) = latest (2 500) + window (500): passes.
    check(Buy, buy_with_recovery_until(3_000, 2_500)),
    // One millisecond later fails.
    !check(Buy, buy_with_recovery_until(3_000, 2_501)),
  }
}

test prop_i9_buyer_window_holds(upper via fuzz.int_between(0, 5_000)) {
  let ok = check(Buy, buy_with_recovery_until(3_000, upper))
  let last = if upper > 2_000 {
    upper
  } else {
    2_000
  }
  ok == ( 3_000 >= last + buyer_window )
}

// ------------------------------------------------------------------ cancel

test cancel_by_seller_signature_passes() {
  check(Cancel, Transaction { ..placeholder, extra_signatories: [seller_key] })
}

test cancel_without_seller_fails() {
  !check(Cancel, Transaction { ..placeholder, extra_signatories: [buyer_key] })
}

test cancel_by_script_seller_needs_its_withdrawal() {
  let own = Listing { ..listing(0), seller_auth: Script(market_hash) }
  and {
    check_with(
      own,
      Cancel,
      0,
      Transaction { ..placeholder, withdrawals: [Pair(Script(market_hash), 0)] },
    ),
    !check_with(own, Cancel, 0, placeholder),
  }
}
