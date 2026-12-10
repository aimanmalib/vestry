use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}

// This module only *reads* the Settings UTxO. The Settings validator itself is
// not compiled here and is not in blueprint/plutus.json: it ships precompiled in
// the `@contracts-library/meshjs` npm package, which the off-chain component
// uses to deploy and update it (from the project root):
//
//   just -f off-chain/Justfile settings-init   # launch it (pause_protocol = false)
//   just -f off-chain/Justfile pause           # set pause_protocol = true
//   just -f off-chain/Justfile unpause         # set pause_protocol = false
//
// Validators that read it are bound to that deployment's settings NFT through
// their `settings_policy` / `settings_token_name` parameters.

/// The protocol-wide settings stored in the contracts-library Settings UTxO
/// (its datum's `current` field). The library's `settings_typed` validator
/// (the variant this project deploys) only accepts a single-field record,
/// `Constr(0, [_])`, so every setting lives in `Params`, wrapped in the one
/// `params` field.
pub type ProtocolSettings {
  params: Params,
}

/// The protocol's settings.
///
/// - `pause_protocol`: kill switch. While `True`, actions that move value into
///   new hands (redeeming a gift card, buying a position) are refused.
///   Actions that only return value to its owner stay open.
/// - `market_fee_bps`: market fee in basis points (1/100 of a percent). The
///   market caps it per listing, so raising it never affects older listings.
/// - `treasury`: where market fees are paid.
pub type Params {
  pause_protocol: Bool,
  market_fee_bps: Int,
  treasury: Address,
}

/// Read the settings from the transaction's reference input that holds the
/// settings NFT. Fails if that reference input is missing or malformed.
/// `settings_policy` and `settings_token_name` must come from validator
/// parameters, never from a datum or redeemer.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> ProtocolSettings {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect settings: ProtocolSettings = datum.current
  settings
}

/// The settings' `Params`: shorthand for `read(..).params`.
pub fn read_params(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> Params {
  read(tx, settings_policy, settings_token_name).params
}
