use cardano/assets.{PolicyId}
use cardano/transaction.{Transaction}
use helpers
use vestry/position.{PositionAction}

/// Position NFT minting policy (no parameters). One NFT per seed UTxO; see
/// `vestry/position.validate_mint`.
validator position_mint {
  mint(action: PositionAction, policy_id: PolicyId, tx: Transaction) {
    position.validate_mint(action, policy_id, tx)
  }

  else(_) {
    fail
  }
}

// --------------------------------------------------------------------- tests

test position_mint_wrapper_accepts_seeded_mint() {
  let seed = transaction.OutputReference {
    transaction_id: #"abababababababababababababababababababababababababababababababab",
    output_index: 0,
  }
  let policy_id = #"55555555555555555555555555555555555555555555555555555555"
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [helpers.mock_input(seed)],
    mint: assets.from_asset(policy_id, position.position_name(seed), 1),
  }
  position_mint.mint(position.Mint { seed }, policy_id, tx)
}
