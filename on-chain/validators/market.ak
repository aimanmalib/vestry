use aiken/crypto.{ScriptHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use vestry/market.{Listing, MarketAction} as vestry_market

/// Fixed-price market for position NFTs. `settings_policy` and
/// `settings_token_name` locate the Settings UTxO; `position_policy` is the
/// `position_mint` policy id; `holder_hash` the `position_holder` script hash;
/// `vesting_hash` the Linear Vesting script hash; `buyer_window_ms` the time a
/// buyer is guaranteed before the grant's `recovery_time`. See `vestry/market`.
validator market(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  position_policy: PolicyId,
  holder_hash: ScriptHash,
  vesting_hash: ScriptHash,
  buyer_window_ms: Int,
) {
  spend(
    datum: Option<Listing>,
    action: MarketAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(listing) = datum
    vestry_market.validate_spend(
      settings_policy,
      settings_token_name,
      position_policy,
      holder_hash,
      vesting_hash,
      buyer_window_ms,
      listing,
      action,
      own_ref,
      tx,
    )
  }

  else(_) {
    fail
  }
}

// --------------------------------------------------------------------- tests

test market_wrapper_rejects_missing_datum() fail {
  market.spend(
    #"11111111111111111111111111111111111111111111111111111111",
    "settings",
    #"55555555555555555555555555555555555555555555555555555555",
    #"77777777777777777777777777777777777777777777777777777777",
    #"88888888888888888888888888888888888888888888888888888888",
    604_800_000,
    None,
    vestry_market.Cancel,
    OutputReference { transaction_id: #"00", output_index: 0 },
    transaction.placeholder,
  )
}
