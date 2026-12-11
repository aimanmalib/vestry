# Security

Vestry runs on the Cardano preprod testnet only. Do not use it with real funds.
The contracts are not audited. ContractsLibrary v0.2.0, which Vestry builds on,
is a beta and is not audited either.

## Threat model

The full model is in [`spec/vestry.md`](spec/vestry.md#threat-model). Each
invariant (I1–I9) maps to named tests listed in the same file.

| Attack | Defence | Invariant |
| --- | --- | --- |
| Claim someone else's grant | Claiming requires spending the matching position NFT | I1, I2 |
| Mint a second NFT for one grant | The NFT name is bound to a spent seed UTxO | I3 |
| Unregister the holder to block all claims | The holder accepts registration only | I4 |
| Pay once for two listings | Payments are tagged with each listing's output reference | I5 |
| Raise the fee on existing listings | Each listing's `max_fee_bps`, and a hard cap of 500 bps | I6 |
| Trap sellers with the pause flag | Pause blocks Buy only | I7 |
| Sell an empty listing | Buy needs the NFT in the listing input | I8 |
| Sell an NFT with no grant, a fake grant or an emptied grant | Buy reads the grant as a reference input and checks `min_backing` | I9 |
| Sell a position just before the locker can recover it | Buy needs `recovery_time` at least 7 days after the grant's end and after the Buy's latest valid time | I9 |

## Assumptions

- Linear Vesting and Settings behave as published in
  `@contracts-library/meshjs` 0.2.0.
- A grant is a position only if Vestry's create transaction set its stake
  tag. A grant locked elsewhere with a wrong tag cannot be claimed through a
  position. The CLI and web app flag such grants and refuse to buy them.
- The buyer must claim before `recovery_time`. After it, the locker can take
  back everything left in the grant.
- Where the NFT goes on Buy is the buyer's choice. The market checks payment,
  not the NFT's destination.

## Known limits

- Not audited.
- A grant's locker can take back unclaimed value after `recovery_time`. The
  market enforces the 7-day buyer window, but claiming within it is up to the
  buyer.
- Listings are priced in ADA only.
- A campaign of N recipients is N transactions.
- Only grants created with `position_holder` as beneficiary are positions. A
  grant already locked to a wallet cannot be converted.

## Settings admin

One key controls the Settings instance. Every change is proposed on-chain
first and applies only after the instance's apply delay. `settings-init`
launches with a 10-minute delay unless told otherwise, so anyone can see a
pending change before it takes effect. The delay is fixed when the instance
is launched.

The admin can:

- Pause and unpause Buy.
- Change the market fee. The fee a buyer pays is at most the lowest of the
  Settings fee, the listing's own `max_fee_bps` and 500 bps.
- Change the treasury address that receives fees.

The admin cannot:

- Move, cancel or change any grant.
- Claim from a grant or block a claim.
- Block Cancel of a listing, or take a listed NFT.
- Charge more than the seller accepted in `max_fee_bps`.

## Reporting a problem

Open a GitHub issue titled "Security contact" with no details of the problem.
A maintainer will reply with a private channel for the report.
