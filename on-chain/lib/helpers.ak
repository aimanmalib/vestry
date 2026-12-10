use cardano/address
use cardano/assets.{add, from_lovelace, zero}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use contracts_library/settings/types.{SettingsDatum}
use protocol_settings.{Params, ProtocolSettings}

pub const test_token_name = "hello world"

pub const test_policy_id =
  #"00000000000000000000000000000000000000000000000000000000"

pub const test_settings_policy =
  #"11111111111111111111111111111111111111111111111111111111"

pub const test_settings_token_name = "settings"

pub fn mock_output_reference(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: index,
  }
}

pub fn mock_input(output_reference: OutputReference) -> Input {
  Input {
    output_reference,
    output: Output {
      // A minimal payment address backed by a dummy verification-key hash.
      address: address.from_verification_key(
        #"00000000000000000000000000000000000000000000000000000000",
      ),
      value: zero,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// The treasury address used by test settings.
pub fn test_treasury() -> address.Address {
  address.from_verification_key(
    #"22222222222222222222222222222222222222222222222222222222",
  )
}

/// Test settings: the given kill switch, a 1% market fee, `test_treasury`.
pub fn test_params(pause_protocol: Bool) -> Params {
  Params { pause_protocol, market_fee_bps: 100, treasury: test_treasury() }
}

/// The Settings UTxO as a reference input: the settings NFT plus ADA, with
/// `current` set to the given raw value.
pub fn mock_settings_input_with(current: Data) -> Input {
  Input {
    output_reference: mock_output_reference(9),
    output: Output {
      address: address.from_script(test_settings_policy),
      value: from_lovelace(2_000_000)
        |> add(test_settings_policy, test_settings_token_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

/// The Settings UTxO as a reference input, holding `params`.
pub fn mock_settings_input(params: Params) -> Input {
  mock_settings_input_with(ProtocolSettings { params })
}

/// A transaction carrying the Settings UTxO as a reference input, with
/// `test_params(pause_protocol)` as the current value.
pub fn with_settings(tx: Transaction, pause_protocol: Bool) -> Transaction {
  Transaction {
    ..tx,
    reference_inputs: [mock_settings_input(test_params(pause_protocol))],
  }
}
