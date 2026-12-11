//// Fixed-price market for position NFTs — validation logic.
//// See `spec/` for the protocol. `validators/market.ak` is a thin wrapper
//// over `validate_spend`.
////
//// A listing is a UTxO at the market script holding one position NFT, with an
//// inline `Listing` datum. `Buy` pays the seller and the treasury, each output
//// tagged with the listing's own `OutputReference`. `Cancel` returns control to
//// the seller's credential.
////
//// `Buy` also proves the NFT is backed: a reference input must be the Linear
//// Vesting grant tagged with the NFT's name, owned by the position holder, and
//// still hold at least `min_backing`. Its `recovery_time` must leave the
//// buyer `buyer_window_ms` after the later of `end_time` and the latest time
//// the purchase can land (the finite upper bound of its validity range).

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{Address, Credential, Inline, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use contracts_library/authorization
use contracts_library/vesting/types.{VestingDatum}
use protocol_settings

/// Hard cap on the market fee, in basis points (5%). It holds whatever the
/// settings or a listing say.
pub const fee_cap_bps = 500

/// One basis point is 1/10000.
pub const bps_denominator = 10_000

/// A minimum quantity of one asset. Lovelace is `policy: ""`, `name: ""`.
pub type Backing {
  policy: PolicyId,
  name: AssetName,
  quantity: Int,
}

/// The datum of a listing UTxO.
///
/// - `seller_payout`: where the price (minus the fee) is paid.
/// - `seller_auth`: who may cancel. A key signs; a script runs a withdraw-0.
/// - `position`: the listed NFT. Its policy must be the position policy.
/// - `price_lovelace`: the asking price.
/// - `max_fee_bps`: the highest fee the seller accepts. A later settings change
///   cannot raise the fee on this listing above it.
/// - `min_backing`: what the backing grant must still hold at purchase time.
pub type Listing {
  seller_payout: Address,
  seller_auth: Credential,
  position: (PolicyId, AssetName),
  price_lovelace: Int,
  max_fee_bps: Int,
  min_backing: List<Backing>,
}

/// Actions on a listing.
pub type MarketAction {
  /// Anyone pays the price and takes the NFT.
  Buy
  /// The seller takes the listing back. Allowed while paused.
  Cancel
}

/// The fee rate actually charged: the smallest of the settings rate, the
/// listing's `max_fee_bps` and `fee_cap_bps`, never below zero.
pub fn effective_fee_bps(settings_bps: Int, listing_bps: Int) -> Int {
  let rate = settings_bps |> min(listing_bps) |> min(fee_cap_bps)
  if rate < 0 {
    0
  } else {
    rate
  }
}

/// The fee on `price` at `rate_bps`, rounded down.
pub fn fee_for(price: Int, rate_bps: Int) -> Int {
  price * rate_bps / bps_denominator
}

fn min(a: Int, b: Int) -> Int {
  if a < b {
    a
  } else {
    b
  }
}

/// The latest time a transaction can be valid at: the finite upper bound of
/// its validity range. `None` when the range has no upper bound.
pub fn latest_time(range: Interval) -> Option<Int> {
  let IntervalBound { bound_type, .. } = range.upper_bound
  when bound_type is {
    Finite(t) -> Some(t)
    _ -> None
  }
}

/// Does a grant with `end_time` and `recovery_time` leave the buyer
/// `buyer_window_ms` to claim before the locker may cancel, for a purchase
/// that lands no later than `latest`?
pub fn leaves_buyer_window(
  end_time: Int,
  recovery_time: Int,
  latest: Int,
  buyer_window_ms: Int,
) -> Bool {
  let last = if latest > end_time {
    latest
  } else {
    end_time
  }
  recovery_time >= last + buyer_window_ms
}

/// Lovelace paid to `address` by outputs whose inline datum is `tag`.
pub fn paid_to(
  outputs: List<Output>,
  address: Address,
  tag: OutputReference,
) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, total) {
      if output.address == address && output.datum == InlineDatum(tag) {
        total + assets.lovelace_of(output.value)
      } else {
        total
      }
    },
  )
}

/// Is `input` the live grant that backs position NFT `name`?
///
/// It must sit at `Address { Script(vesting_hash), Inline(Script(name)) }`,
/// carry an inline `VestingDatum` with the holder as `beneficiary`, a locker
/// other than the holder, `start_time < end_time < recovery_time`, and hold at
/// least every `min_backing` quantity. Its `recovery_time` must be at least
/// `max(end_time, latest) + buyer_window_ms` (`leaves_buyer_window`).
pub fn is_backing(
  input: Input,
  name: AssetName,
  holder_hash: ScriptHash,
  vesting_hash: ScriptHash,
  min_backing: List<Backing>,
  latest: Int,
  buyer_window_ms: Int,
) -> Bool {
  let Output { address, value, datum, .. } = input.output
  let at_grant_address = address == Address {
    payment_credential: Script(vesting_hash),
    stake_credential: Some(Inline(Script(name))),
  }
  if at_grant_address {
    when datum is {
      InlineDatum(raw) ->
        if raw is grant: VestingDatum {
          and {
            grant.beneficiary == Script(holder_hash),
            // The holder refuses claims on holder-locked grants.
            grant.locker != Script(holder_hash),
            grant.start_time < grant.end_time,
            grant.end_time < grant.recovery_time,
            leaves_buyer_window(
              grant.end_time,
              grant.recovery_time,
              latest,
              buyer_window_ms,
            ),
            list.all(
              min_backing,
              fn(b) {
                assets.quantity_of(value, b.policy, b.name) >= b.quantity
              },
            ),
          }
        } else {
          False
        }
      _ -> False
    }
  } else {
    False
  }
}

/// Full validation of spending listing `own_ref` with `action`.
///
/// `Buy` passes only if:
/// - the settings reference input is present and not paused;
/// - the listed input holds the NFT `listing.position`, under `position_policy`;
/// - outputs to `seller_payout` tagged with `own_ref` carry at least
///   `price - fee` lovelace, and outputs to the treasury with the same tag at
///   least `fee`, where `fee = price * effective_fee_bps / 10000`;
/// - the validity range has a finite upper bound `latest`;
/// - a reference input is the grant backing the NFT (`is_backing`), whose
///   `recovery_time` is at least `max(end_time, latest) + buyer_window_ms`.
///
/// `Cancel` passes when `seller_auth` is satisfied, paused or not.
///
/// > [!NOTE]
/// > Assumptions. Where the NFT goes on `Buy` is the buyer's choice. If
/// > `seller_payout` equals the treasury, one tagged sum must cover the whole
/// > price. A grant can still be cancelled by its locker after
/// > `recovery_time`; the buyer window guarantees the buyer at least
/// > `buyer_window_ms` after the purchase and after `end_time` to claim first.
pub fn validate_spend(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  position_policy: PolicyId,
  holder_hash: ScriptHash,
  vesting_hash: ScriptHash,
  buyer_window_ms: Int,
  listing: Listing,
  action: MarketAction,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  when action is {
    Cancel ->
      authorization.is_authorized(
        listing.seller_auth,
        tx.extra_signatories,
        tx.withdrawals,
      )
    Buy -> {
      let params = protocol_settings.read_params(
        tx,
        settings_policy,
        settings_token_name,
      )
      expect Some(own_input) = transaction.find_input(tx.inputs, own_ref)
      let (policy, name) = listing.position
      let price = listing.price_lovelace
      let fee = fee_for(
        price,
        effective_fee_bps(params.market_fee_bps, listing.max_fee_bps),
      )
      let seller_due = if listing.seller_payout == params.treasury {
        price
      } else {
        price - fee
      }
      when latest_time(tx.validity_range) is {
        // No finite upper bound: the buyer window cannot be checked.
        None -> False
        Some(latest) -> and {
            !params.pause_protocol,
            policy == position_policy,
            assets.quantity_of(own_input.output.value, policy, name) >= 1,
            paid_to(tx.outputs, listing.seller_payout, own_ref) >= seller_due,
            fee <= 0 || paid_to(tx.outputs, params.treasury, own_ref) >= fee,
            list.any(
              tx.reference_inputs,
              is_backing(
                _,
                name,
                holder_hash,
                vesting_hash,
                listing.min_backing,
                latest,
                buyer_window_ms,
              ),
            ),
          }
      }
    }
  }
}
