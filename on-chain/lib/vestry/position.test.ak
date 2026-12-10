use aiken/cbor
use aiken/collection/list
use aiken/primitive/bytearray
use cardano/assets.{add, from_asset, zero}
use cardano/transaction.{OutputReference, Transaction, placeholder}
use helpers.{mock_input}
use vestry/position.{Burn, Mint, position_name, validate_mint}

// ----------------------------------------------------------------- fixtures

const policy = #"55555555555555555555555555555555555555555555555555555555"

const other_policy = #"66666666666666666666666666666666666666666666666666666666"

const tx_id =
  #"abababababababababababababababababababababababababababababababab"

fn seed(index: Int) -> OutputReference {
  OutputReference { transaction_id: tx_id, output_index: index }
}

/// A transaction spending `spent` and minting `quantity` of `name`.
fn mint_tx(spent: List<OutputReference>, name: ByteArray, quantity: Int) {
  Transaction {
    ..placeholder,
    inputs: list_inputs(spent),
    mint: from_asset(policy, name, quantity),
  }
}

fn list_inputs(refs: List<OutputReference>) {
  list.map(refs, mock_input)
}

// ------------------------------------------------------------ position_name

test position_name_is_28_bytes() {
  bytearray.length(position_name(seed(0))) == 28
}

/// Pins the bytes off-chain code must hash.
test position_name_cbor_vector() {
  and {
    cbor.serialise(seed(1)) == #"d8799f5820abababababababababababababababababababababababababababababababab01ff",
    position_name(seed(1)) == #"542ec953b22cd4ab07bfb19876f5ad756ef5c8ab9ea00a8a7e4d9d6b",
  }
}

test position_name_differs_per_seed() {
  position_name(seed(0)) != position_name(seed(1))
}

// --------------------------------------------------------------------- mint

test mint_one_with_seed_spent() {
  validate_mint(
    Mint { seed: seed(0) },
    policy,
    mint_tx([seed(3), seed(0)], position_name(seed(0)), 1),
  )
}

test mint_ignores_other_policies() {
  let tx = mint_tx([seed(0)], position_name(seed(0)), 1)
  validate_mint(
    Mint { seed: seed(0) },
    policy,
    Transaction { ..tx, mint: tx.mint |> add(other_policy, "x", 5) },
  )
}

test i3_mint_two_fails() fail {
  validate_mint(
    Mint { seed: seed(0) },
    policy,
    mint_tx([seed(0)], position_name(seed(0)), 2),
  )
}

test i3_mint_two_names_fails() fail {
  let tx = mint_tx([seed(0), seed(1)], position_name(seed(0)), 1)
  validate_mint(
    Mint { seed: seed(0) },
    policy,
    Transaction {
      ..tx,
      mint: tx.mint |> add(policy, position_name(seed(1)), 1),
    },
  )
}

test i3_mint_wrong_name_fails() {
  !validate_mint(
    Mint { seed: seed(0) },
    policy,
    mint_tx([seed(0)], "position", 1),
  )
}

test i3_mint_other_seed_name_fails() {
  !validate_mint(
    Mint { seed: seed(0) },
    policy,
    mint_tx([seed(0), seed(1)], position_name(seed(1)), 1),
  )
}

test i3_mint_without_seed_fails() {
  !validate_mint(
    Mint { seed: seed(0) },
    policy,
    mint_tx([seed(1)], position_name(seed(0)), 1),
  )
}

test i3_mint_with_burn_quantity_fails() {
  !validate_mint(
    Mint { seed: seed(0) },
    policy,
    mint_tx([seed(0)], position_name(seed(0)), -1),
  )
}

test i3_mint_nothing_fails() fail {
  validate_mint(
    Mint { seed: seed(0) },
    policy,
    Transaction { ..placeholder, inputs: list_inputs([seed(0)]), mint: zero },
  )
}

/// Over many seeds: only the name derived from the spent seed can be minted.
test i3_name_bound_to_seed() {
  list.all(
    list.range(0, 63),
    fn(index) {
      let ok = validate_mint(
        Mint { seed: seed(index) },
        policy,
        mint_tx([seed(index)], position_name(seed(index)), 1),
      )
      let wrong = validate_mint(
        Mint { seed: seed(index) },
        policy,
        mint_tx([seed(index)], position_name(seed(index + 1)), 1),
      )
      ok && !wrong
    },
  )
}

// --------------------------------------------------------------------- burn

test burn_one() {
  validate_mint(Burn, policy, mint_tx([], position_name(seed(0)), -1))
}

test burn_many() {
  let tx = mint_tx([], position_name(seed(0)), -1)
  validate_mint(
    Burn,
    policy,
    Transaction {
      ..tx,
      mint: tx.mint |> add(policy, position_name(seed(1)), -1),
    },
  )
}

test burn_positive_fails() {
  !validate_mint(Burn, policy, mint_tx([seed(0)], position_name(seed(0)), 1))
}

test burn_mixed_fails() {
  let tx = mint_tx([], position_name(seed(0)), -1)
  !validate_mint(
    Burn,
    policy,
    Transaction { ..tx, mint: tx.mint |> add(policy, "extra", 1) },
  )
}

test burn_nothing_fails() {
  !validate_mint(Burn, policy, Transaction { ..placeholder, mint: zero })
}
