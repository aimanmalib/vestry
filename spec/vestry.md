# Vestry protocol

Vestry turns a Linear Vesting grant into a **position NFT**. Whoever holds the
NFT may claim what the grant has vested. The NFT can be moved like any token,
and sold on a fixed-price **market** that checks, on chain, that the NFT is
backed by a live grant.

Vestry adds three validators: `position_mint`, `position_holder` and `market`.
It reuses two contracts-library validators unchanged: **Linear Vesting** (holds
and releases the grant) and **Settings** (pause flag, market fee, treasury).
Design records: [`docs/decisions.md`](../docs/decisions.md) D10–D16.

## Actors

| Actor | Role |
|---|---|
| Grantor | Creates a grant: locks the assets, mints the NFT, sends it to the recipient. Is the grant's `locker`. |
| Position holder | Holds the NFT. Claims vested assets, lists, cancels a listing, closes a finished position. |
| Buyer | Pays a listing's price and takes the NFT. |
| Admin | Owns the Settings instance: proposes and applies the pause flag, market fee and treasury. |
| Treasury | Receives the market fee. |

## Assets

- **Position NFT**: quantity 1 under the `position_mint` policy. Asset name =
  `blake2b_224(cbor.serialise(seed))` (28 bytes), where `seed` is an
  `OutputReference` the minting transaction spends.
- **Grant**: a UTxO at the Linear Vesting script holding the vesting bundle
  (ADA and/or tokens). Address = `Script(vesting_hash)` with stake credential
  `Inline(Script(<NFT name>))`. The stake credential is only a **tag**; it is
  never registered.
- **Listing**: a UTxO at the `market` script holding one position NFT and an
  inline `Listing` datum.
- **Settings NFT**: identifies the Settings UTxO (contracts-library).
- **Demo token** `tVEST`: a test-network token under a native script
  `sig(<key hash>)`. Each key has its own policy; it has no value. Grants may
  also vest plain ADA.

## Validators

### `position_mint` (minting policy, no parameters)

Redeemer `PositionAction`:

- `Mint { seed }` — passes only if the transaction mints exactly one asset
  name under the policy, quantity `1`, named `position_name(seed)`, and spends
  `seed`.
- `Burn` — passes only if at least one name is touched under the policy and
  every quantity is negative.

The policy does not check where the NFT goes; the other validators do.

### `position_holder` (withdraw-0 + publish; parameters `position_policy`, `vesting_hash`)

The single beneficiary script of every grant (`beneficiary = Script(holder)`).
Linear Vesting asks for a withdraw-0 of this credential to authorize a claim.

`withdraw` passes only if:

1. every input at `Script(vesting_hash)` has an inline `VestingDatum`;
2. no such input has `locker == holder`;
3. at least one such input has `beneficiary == holder`;
4. each of those inputs is tagged `Inline(Script(tag))`, and the transaction
   spends a **non-vesting** input holding `(position_policy, tag)`.

`publish` = the library's `withdraw_zero.accept_registration`, unchanged:
registration only. The credential is registered once at deploy and never
unregistered (D11).

### `market` (spend; parameters `settings_policy`, `settings_token_name`, `position_policy`, `holder_hash`, `vesting_hash`, `buyer_window_ms`)

Datum `Listing`:

| Field | Meaning |
|---|---|
| `seller_payout: Address` | receives `price − fee` |
| `seller_auth: Credential` | may cancel (key signs, or script runs a withdraw-0) |
| `position: (PolicyId, AssetName)` | the listed NFT |
| `price_lovelace: Int` | asking price |
| `max_fee_bps: Int` | highest fee the seller accepts |
| `min_backing: List<Backing>` | what the grant must still hold at purchase |

Redeemer `MarketAction`:

- `Buy` passes only if: Settings is a reference input and `pause_protocol` is
  `False`; the policy of `position` is `position_policy` and the listing input holds the
  NFT; outputs to `seller_payout` whose inline datum is this listing's
  `OutputReference` carry `≥ price − fee` lovelace; outputs to the treasury
  with the same tag carry `≥ fee`; the validity range has a finite upper
  bound `latest`; and a **reference input** is the backing grant (below). `fee = price × min(settings fee, max_fee_bps, 500) / 10000`,
  rounded down. If `seller_payout` is the treasury, the tagged sum must cover
  the whole price.
- `Cancel` passes when `seller_auth` authorizes it (library
  `authorization.is_authorized`), paused or not.

A backing grant sits at `Address { Script(vesting_hash), Inline(Script(name)) }`,
has an inline `VestingDatum` with `beneficiary == Script(holder_hash)`,
`locker != Script(holder_hash)`, `start_time < end_time < recovery_time`,
`recovery_time ≥ max(end_time, latest) + buyer_window_ms`, and holds at least
every `min_backing` quantity.

The **buyer window** guarantees the buyer at least `buyer_window_ms` after
the purchase lands, and after `end_time`, to claim before the locker may
recover the grant. It is a script parameter (off-chain default
`DEFAULT_BUYER_WINDOW_MS`, 7 days), so it is part of the market address and
is recorded in `deployments/<network>.json` as `market.buyerWindowMs`. The
off-chain Buy builder sets the upper bound to chain time + `BUY_TTL_MS`
(10 minutes; 2 minutes on a custom network such as a local devnet, whose
300 s stability window the ledger will not translate a bound beyond).

### Reused unchanged

- **Linear Vesting** (`@contracts-library/meshjs` 0.2.0). Datum
  `VestingDatum { beneficiary, locker, vesting, start_time, end_time,
  recovery_time }`; redeemers `Claim`, `Cancel`. A claim keeps the remainder at
  the **same full address** with the same datum, so the tag stays with the
  grant. `Cancel` lets the locker take everything after `recovery_time`.
- **Settings** (`settings_typed`). Vestry's value is
  `ProtocolSettings { params: Params { pause_protocol, market_fee_bps,
  treasury } }`. Changes are proposed, then applied after the instance's apply
  delay. `settings-init` launches with a 10-minute delay unless told otherwise
  (`DEFAULT_APPLY_DELAY_MS`), so a pause or fee change sits on-chain as
  pending before it takes effect.

### Treasury (off-chain only, no new validator)

A team treasury holds positions in a contracts-library **Smart Wallet** with
members M = 2 of N = 3, read from an untyped Settings instance of its own. A
native 2-of-3 script of the same keys is the wallet's admin, the
`seller_auth` of its listings and its listings' `seller_payout`. Deposits
(receiving an NFT, claiming) need no signature and only add value; a spend
(listing) needs two member signatures. A buyer's payment cannot go to the
wallet itself: a Smart Wallet only takes value in a transaction that spends
it. See `off-chain/src/treasury.ts` and [decisions D31](../docs/decisions.md).

## State machine of a position

```
            create grant (mint NFT + lock)
   (none) ─────────────────────────────────► Held ◄──────────────┐
                                              │  │ claim (stays)  │ cancel listing
                                     list     │  └────────────────┤
                                              ▼                   │
                                           Listed ────────────────┘
                                              │ buy
                                              ▼
                                         Held (new owner)
                                              │ claim until nothing is left
                                              ▼
                                        Fully claimed ── close (burn NFT) ──► Closed
   Any state, after recovery_time: the locker may cancel the grant ──► Unbacked
```

`Held` and `Listed` are states of the NFT; the grant moves only on claim and
on the locker's cancel.

## Transactions

| Transaction | Spends | Mints | Outputs | Scripts run |
|---|---|---|---|---|
| Deploy holder | wallet | — | — | `position_holder.publish` (register) |
| Create grant | seed UTxO | NFT `+1` | grant at tagged address; NFT to recipient | `position_mint` |
| Claim | grant, NFT input | — | vested part to holder; remainder at same address | Linear Vesting, `position_holder.withdraw` |
| List | NFT input (and grant, to claim first) | — | listing at `market` | as Claim when claiming |
| Buy | listing | — | seller + treasury tagged outputs; NFT to buyer | `market` (grant + Settings as reference inputs) |
| Cancel listing | listing | — | NFT back | `market` |
| Close | NFT input | NFT `−1` | — | `position_mint` |
| Demo mint | wallet | `tVEST` | to wallet | native script `sig` |
| Treasury create | two seed UTxOs | config Settings NFT, Smart Wallet NFT | config Settings, wallet | Settings, Smart Wallet mint; 2-of-3 native script (withdraw-0) |
| Treasury deposit / claim | wallet (`Deposit`); for a claim also the grant | — | wallet with more value; grant remainder | Smart Wallet; for a claim also Linear Vesting, `position_holder.withdraw` |
| Treasury list | wallet (`Spend`) | — | listing at `market`; wallet with less value | Smart Wallet (2 member signatures, config as reference input) |
| Treasury cancel | listing, wallet (`Deposit`) | — | wallet with the NFT back | `market`, Smart Wallet; 2-of-3 native script (withdraw-0) |

## Must accept

1. A mint of one NFT named after a seed the transaction spends.
2. A burn of one or more position NFTs by whoever holds them.
3. A claim that spends the grant and an input holding the tag's NFT.
4. One withdraw-0 claiming two grants when both NFTs are spent.
5. A buy paying seller and treasury in tagged outputs, overpayment included,
   payment split over several tagged outputs included.
6. Two listings bought in one transaction, each paid with its own tag.
7. A buy with zero fee and no treasury output.
8. A cancel by the seller's key, or by the seller's script withdrawal, while
   paused.

## Must reject

1. Minting two NFTs, two names, a wrong name, or without spending the seed.
2. Minting under the `Burn` redeemer; burning with a positive quantity.
3. A claim without the NFT; with an NFT of another position or another
   policy; with the NFT only as a reference input; with the NFT inside a
   vesting UTxO.
4. A holder withdrawal with no vesting input, or none whose beneficiary is the
   holder.
5. A holder withdrawal where any vesting input has the holder as locker.
6. A claim on an untagged grant, or one tagged with a key or pointer
   credential; a vesting input with a datum hash or a foreign datum.
7. Unregistering or delegating the holder credential; any certificate other
   than registration.
8. A buy that underpays the seller or the treasury, pays untagged, pays with
   another listing's tag, or pays the wrong address.
9. One payment for two listings.
10. A buy while paused, or without the Settings reference input.
11. A buy of a listing that does not hold the NFT, or holds a same-named token
    of another policy.
12. A buy with no backing grant; a grant of another position; a grant that
    holds less than `min_backing`; a grant spent instead of referenced; a grant
    at another script, untagged, for another beneficiary, holder-locked, with
    bad times, a datum hash or a foreign datum.
13. A cancel without the seller's authorization.
14. A demo mint not signed by the policy's key.

## Invariants and tests

Aiken tests are in `on-chain/lib/vestry/*.test.ak` and `on-chain/validators/`.
Devnet tests are in `off-chain/src/*.integration.test.ts`; they run against
the real scripts on a Yaci devnet in CI.

| ID | Invariant | Aiken tests | Devnet tests |
|---|---|---|---|
| I1 | Only the NFT holder can claim | `i1_withdraw_without_nft_fails`, `i1_nft_of_another_position_fails`, `i1_same_name_other_policy_fails`, `i1_nft_as_reference_input_fails`, `i1_nft_inside_vesting_utxo_fails`, `i1_nft_inside_other_grant_fails`, `holder_claims_with_nft` | `position.integration.test.ts` "i1: claiming without the NFT fails" |
| I2 | After the NFT moves, the old holder cannot claim | (follows from I1) | `position.integration.test.ts` "i2: after the NFT moves" |
| I3 | One NFT per seed; no duplicates | `i3_mint_two_fails`, `i3_mint_two_names_fails`, `i3_mint_wrong_name_fails`, `i3_mint_other_seed_name_fails`, `i3_mint_without_seed_fails`, `i3_mint_with_burn_quantity_fails`, `i3_mint_nothing_fails`, `i3_name_bound_to_seed` | — |
| I4 | The holder credential is never unregistered or delegated | `i4_unregister_fails`, `i4_delegate_stake_fails`, `i4_delegate_vote_fails`, `i4_register_and_delegate_fails`, `i4_register_drep_fails`, `holder_publish_register_passes` | `position.integration.test.ts` "i4: unregistering the global holder fails" |
| I5 | Each listing's seller gets `≥ price − fee` in outputs tagged for that listing | `i5_underpaid_seller_fails`, `i5_untagged_payment_fails`, `i5_payment_tagged_for_another_listing_fails`, `i5_payment_to_wrong_address_fails`, `i5_two_listings_one_payment_fails`, `i5_treasury_underpaid_fails`, `prop_i5_exact_payment_passes_one_less_fails` | `market.integration.test.ts` "i5: one payment cannot settle two listings" |
| I6 | Fee `≤ min(settings, max_fee_bps, 500 bps)`, rounded down | `prop_i6_fee_never_exceeds_caps`, `i6_raised_settings_fee_keeps_listing_cap`, `i6_fee_above_hard_cap_is_never_charged`, `i6_fee_rounds_down` | `market.integration.test.ts` "i6: after the admin raises the fee" |
| I7 | The pause flag blocks Buy only | `i7_buy_while_paused_fails`, `i7_cancel_while_paused_passes`, `i7_buy_without_settings_fails` | `market.integration.test.ts` "i7: while paused, buy fails but cancel and claim work" |
| I8 | A listing without the NFT cannot be bought | `i8_listing_without_nft_fails`, `i8_same_name_other_policy_fails`, `i8_nft_of_another_position_fails` | — |
| I9 | A successful Buy gives the buyer an NFT backed by a live grant holding `≥ min_backing`, with at least the buyer window left before `recovery_time` | `i9_no_backing_grant_fails`, `i9_grant_of_another_position_fails`, `i9_underfunded_grant_fails`, `i9_grant_spent_not_referenced_fails`, `i9_grant_at_other_script_fails`, `i9_grant_without_tag_fails`, `i9_grant_for_other_beneficiary_fails`, `i9_holder_locked_grant_fails`, `i9_grant_with_bad_times_fails`, `i9_grant_with_datum_hash_fails`, `i9_grant_with_foreign_datum_fails`, `i9_backing_checks_each_listed_asset`, `i9_rejects_recovery_inside_buyer_window`, `i9_rejects_unbounded_validity`, `i9_accepts_at_buyer_window_boundary`, `prop_i9_buyer_window_holds` | `market.integration.test.ts` "i9: buying against no backing, short backing or a cancelled grant fails" (includes a grant whose recovery is inside the buyer window) |
| J3 | A holder withdrawal checks every vesting input it could authorize | `j3_no_vesting_input_fails`, `j3_no_dependent_vesting_input_fails`, `j3_one_nft_two_positions_fails`, `j3_holder_as_locker_fails`, `j3_holder_as_beneficiary_and_locker_fails`, `j3_untagged_grant_fails`, `j3_key_tag_fails`, `j3_pointer_tag_fails`, `j3_datum_hash_vesting_input_fails`, `j3_foreign_datum_vesting_input_fails` | `position.integration.test.ts` "j3: fake and short grants are flagged" |
| DT1 | Only the key of a demo policy can mint under it | — | `demo-token.integration.test.ts` "another wallet cannot mint under that policy" |

## Threat model

### Defended

| Attack | Defence | Invariant |
|---|---|---|
| Claim someone else's grant | holder requires spending the tagged NFT | I1, I2 |
| Mint a second NFT for a grant | name bound to a spent seed | I3 |
| Unregister the holder to block all claims | `publish` accepts registration only | I4 |
| Pay once for two listings | payments tagged with each listing's `OutputReference` | I5 |
| Admin raises the fee on existing listings | per-listing `max_fee_bps`, hard cap 500 bps | I6 |
| Admin traps sellers with the pause flag | pause blocks Buy only; Cancel and Claim stay open | I7 |
| Sell an empty listing | Buy needs the NFT in the listing input | I8 |
| Sell an NFT with no, a fake or an emptied grant | Buy needs the tagged grant as reference input, `≥ min_backing` | I9 |
| Authorize a holder-locked grant's cancel through a claim | holder fails if any vesting input has it as locker | J3 |
| One NFT spent to claim two grants of other positions | each dependent input checked against its own tag | J3 |

### Assumptions

- **Linear Vesting and Settings are trusted** as published in
  `@contracts-library/meshjs` 0.2.0 (pre-release, not audited).
- **ADA in a grant cannot be delegated**: the stake credential is a tag.
- **The tag must be set by Vestry's create transaction.** A grant locked
  elsewhere with a wrong tag, a datum hash or the holder as locker can never
  be claimed through a position. Off-chain `position-health` flags such grants
  (`Unbacked`, `Underfunded`) and the CLI and frontend refuse to buy them.
- **Buyers must claim before `recovery_time`.** After it the locker may cancel
  and take everything left, vested or not. The market enforces the buyer
  window (I9): a Buy lands only when `recovery_time` is at least
  `buyer_window_ms` after both `end_time` and the Buy's latest valid time.
  Claiming within that window is the buyer's job. `position-health` reports
  `RecoverySoon` when `recovery_time − max(end_time, now)` is below the same
  window, and the CLI and frontend do not offer Buy then.
- **Unlisted value is claimable at once.** Linear Vesting protects only the
  assets listed in `vesting`. The ADA floor of a token grant (2 ADA) is
  claimable immediately.
- **The holder accepts only Linear Vesting grants** (`vesting_hash` is a
  parameter).
- **Where the NFT goes on Buy is the buyer's choice**; the market checks
  payment, not the NFT's destination.
- **The demo token has no value.** It exists so the flow can be tried without
  a faucet for tokens.
