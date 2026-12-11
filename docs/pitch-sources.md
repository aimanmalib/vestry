# Pitch sources

Every number in [pitch.pdf](pitch.pdf) comes from this file or from the [README](../README.md). Outside figures are quoted as published, with the page they come from.

## Outside figures

### Discounts on locked tokens in other ecosystems

The Block, *The Funding: Are crypto tokens trading at 90% discounts in secondary markets?*, Yogita Khatri, 5 April 2026.
https://www.theblock.co/newsletters/the-funding/2026-04-05-crypto-tokens-discounts-secondary-markets-396371

- OFFX: "Short schedules (≤12 months total) are offered at a ~40% median and have been largely flat. Mid-duration positions (13–24 months) sit around 50%."
- SecondLane: "Roughly 60% of secondary demand is offered at a discount, with average discounted pricing in the -40% to -46% range."
- "~90% discounts should be viewed as isolated distressed cases rather than the clearing level across the market."

These sales go through brokers and OTC desks. Buyer and seller settle off-chain.

### The gap on Cardano

AlphaGrowth ecosystem audit of Cardano, September 2026, as linked from the Cardano Developer Portal ("What to build").
https://ipfs.io/ipfs/bafybeibw2hkvqy7bjb3j2rvirhexgf42prquwm4ci4qpcjk2zox7n3axpa
https://developers.cardano.org/docs/developers/onboarding/what-to-build/overview/

- Page 5, §1.1: "The ecosystem's overall assessment is 51.3 out of 100, tier-weighted across 25 scored categories".
- Page 12: "Category: E1, Incentive and points infrastructure; Score: 28.8".
- Page 24, §2.28, under "What is not currently possible": "A secondary market for positions originated on Cardano outside the spot DEXs: vault shares, LP positions or RWA paper."

### The hackathon brief

Cardano DevX Hackathon 2026 kick-off, https://alwaystrue.io/hackathon/kickoff

- "AlphaGrowth's DeFi audit scored Cardano 51.3 / 100".
- First dApp listed: "Incentives & points · 28.8 — Vested reward campaigns (Vesting · Event-triggered assets)".

## Vestry figures

### Fee

- Default market fee for a new Settings instance: 100 bps, which is 1% (`DEFAULT_MARKET_FEE_BPS` in `off-chain/src/settings.ts`).
- Hard cap in the `market` validator: 500 bps, which is 5% (`fee_cap_bps` in `on-chain/lib/vestry/market.ak`).
- Each listing also fixes its own `max_fee_bps`. The fee charged is the lowest of the three.

### Fee scenarios at 1%

These are arithmetic, not forecasts.

| ADA sold in a month | Fee to the treasury |
| --- | --- |
| 1,000 | 10 |
| 100,000 | 1,000 |
| 1,000,000 | 10,000 |
| 10,000,000 | 100,000 |

### Running cost and break-even

- What runs: a static web app and a chain data provider. There is no keeper, batcher or backend server.
- Today the web app is served from an existing server, and the chain data comes from Koios' public endpoint, which needs no key and charges no fee. Neither adds a monthly bill.
- Break-even volume per month = monthly running cost ÷ 1%. Every 1 USD of monthly cost needs 100 USD of sales.
- An outside audit before mainnet is a one-off cost. It is not part of the monthly figure.

### Tests

Measured on the commit that added this file: 97 Aiken tests, 72 off-chain unit tests, 16 off-chain tests on a Yaci devnet and 66 web app tests. See [README, Tests](../README.md#tests).
