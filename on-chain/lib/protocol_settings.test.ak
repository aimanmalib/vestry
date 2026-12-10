use cardano/transaction.{Transaction, placeholder}
use helpers.{
  mock_settings_input, mock_settings_input_with, test_params,
  test_settings_policy, test_settings_token_name, test_treasury,
}
use protocol_settings.{Params, read, read_params}

/// The scaffold's original settings shape, `{ pause_protocol: Bool }`.
type LegacySettings {
  pause_protocol: Bool,
}

fn tx_with(current: Data) -> Transaction {
  Transaction {
    ..placeholder,
    reference_inputs: [mock_settings_input_with(current)],
  }
}

fn read_from(tx: Transaction) -> Params {
  read_params(tx, test_settings_policy, test_settings_token_name)
}

test settings_reads_all_params() {
  let tx = Transaction {
    ..placeholder,
    reference_inputs: [mock_settings_input(test_params(False))],
  }
  let params = read_from(tx)
  and {
    !params.pause_protocol,
    params.market_fee_bps == 100,
    params.treasury == test_treasury(),
  }
}

test settings_reads_pause_flag() {
  let tx = Transaction {
    ..placeholder,
    reference_inputs: [mock_settings_input(test_params(True))],
  }
  read_from(tx).pause_protocol
}

test settings_read_wraps_params() {
  let tx = Transaction {
    ..placeholder,
    reference_inputs: [mock_settings_input(test_params(False))],
  }
  read(tx, test_settings_policy, test_settings_token_name).params == test_params(
    False,
  )
}

test settings_fail_without_reference_input() fail {
  read_from(placeholder).pause_protocol
}

test settings_fail_on_unwrapped_params() fail {
  // `Params` stored directly in `current`, without the `params` wrapper.
  let raw: Data = test_params(False)
  read_from(tx_with(raw)).pause_protocol
}

test settings_fail_on_bare_pause_flag() fail {
  let raw: Data = LegacySettings { pause_protocol: False }
  read_from(tx_with(raw)).pause_protocol
}

test settings_fail_on_wrong_settings_token() fail {
  let tx = Transaction {
    ..placeholder,
    reference_inputs: [mock_settings_input(test_params(False))],
  }
  read_params(tx, test_settings_policy, "other").pause_protocol
}
