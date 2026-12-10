use aiken/crypto.{ScriptHash}
use cardano/address.{Credential}
use cardano/assets.{PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use vestry/holder

/// The single beneficiary script of every position grant, run as a withdraw-0.
/// `position_policy` is the `position_mint` policy id; `vesting_hash` the
/// Linear Vesting script hash. See `vestry/holder`.
validator position_holder(position_policy: PolicyId, vesting_hash: ScriptHash) {
  withdraw(_redeemer: Data, account: Credential, tx: Transaction) {
    holder.validate_withdraw(position_policy, vesting_hash, account, tx)
  }

  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    holder.validate_publish(certificate)
  }

  else(_) {
    fail
  }
}

// --------------------------------------------------------------------- tests

test position_holder_wrapper_registers_only() {
  let own = address.Script(
    #"77777777777777777777777777777777777777777777777777777777",
  )
  and {
    position_holder.publish(
      #"55555555555555555555555555555555555555555555555555555555",
      #"88888888888888888888888888888888888888888888888888888888",
      Void,
      certificate.RegisterCredential { credential: own, deposit: Never },
      transaction.placeholder,
    ),
    !position_holder.publish(
      #"55555555555555555555555555555555555555555555555555555555",
      #"88888888888888888888888888888888888888888888888888888888",
      Void,
      certificate.UnregisterCredential { credential: own, refund: Never },
      transaction.placeholder,
    ),
  }
}

test position_holder_wrapper_rejects_empty_withdraw() {
  !position_holder.withdraw(
    #"55555555555555555555555555555555555555555555555555555555",
    #"88888888888888888888888888888888888888888888888888888888",
    Void,
    address.Script(#"77777777777777777777777777777777777777777777777777777777"),
    transaction.placeholder,
  )
}
