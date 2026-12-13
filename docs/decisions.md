# Decision log

Short, dated records of project decisions. A later decision that replaces an
earlier one adds a new entry with a `Supersedes: Dn` line; old entries are not
edited.

## D1 — No pre-existing boilerplate (2026-12-10)

The hackathon rules do not accept projects started before the hackathon period,
including code moved into a new repository. Only existing open-source work is
allowed, and it must be declared. So this project starts from the
`cardano-init` scaffold (commit `0cc031e`) and builds only on declared
open-source packages: `cardano-init`, the ContractsLibrary
(`contracts-library-aiken`, `@contracts-library/meshjs`), MeshJS and the Aiken
stdlib. No private starter kit is used.

## D2 — Default branch is `master` (2026-12-10)

`cardano-init` creates `master`. The branch is not renamed, so the first commit
(`0cc031e`, the unmodified scaffold) stays the root of the history. History on
`master` is never rewritten.

## D3 — Name: Vestry (2026-12-10)

"Vestry" = vesting + registry. The product turns a ContractsLibrary Linear
Vesting grant into a transferable position NFT, with a fixed-price market for
unvested positions on Cardano preprod.

## D4 — Pinned toolchain (2026-12-10)

| Tool | Version |
|------|---------|
| Aiken | v1.1.24 (via `aikup`) |
| just | 1.59.0 |
| Yaci DevKit (npm) | `@bloxbean/yaci-devkit` 0.12.0 |
| cardano-init | 0.6.1 |
| Node.js | 22 |

`cardano-init doctor` reports all dependencies present.

## D5 — ContractsLibrary pinned at v0.2.0 on both sides (2026-12-10)

`@contracts-library/meshjs` is pinned at `0.2.0` (exact, `off-chain/package.json`)
and `contracts-library-aiken` is bumped from the scaffold's `v0.1.0` to `v0.2.0`
(`on-chain/aiken.toml`), so both sides name the same release. The aiken
package's changelog states v0.2.0 has no on-chain changes: compiled scripts
equal v0.1.0, only API docs changed. Bump both together.

Notes from reading the library at v0.2.0:

- Linear Vesting is used unchanged through `lockParts` / `claimParts` /
  `cancelParts`. Times are POSIX milliseconds. A claim's "now" is the
  validity range's lower bound. `recoveryTime > endTime` is enforced by the
  builder.
- `is_authorized` accepts a `Script` credential when a withdrawal for it is
  merely present. One withdraw-0 satisfies every check for that credential in
  the transaction. So the authorizing script itself must check the
  transaction (Vestry's `position_holder` checks that an input holds the
  position NFT).

## D6 — Script credential registration follows the library's withdraw-0 pattern (2026-12-10)

A withdraw-0 script runs only once its stake credential is registered. Since
Conway the deposit-carrying `reg_cert` runs the script's `publish` handler.
The library's `withdraw_zero.accept_registration` accepts
`RegisterCredential` and refuses every other certificate. Off-chain,
`registerWithdrawalScript` / `deregisterWithdrawalScript` emit `reg_cert` /
`unreg_cert` with the script as witness and a unit redeemer.

`position_holder` copies this pattern with one change: `UnregisterCredential`
is accepted only when the same transaction burns the position NFT. That lets a
closed position reclaim its deposit, and nobody else can deregister it.

Script credentials are authorized with
`ScriptAuthorizer { scriptCbor, redeemer }` (redeemer defaults to unit); the
library checks the script hash against the credential in the datum.

## D7 — Settings value: `ProtocolSettings { params: Params }` (2026-12-10)

The deployed Settings validator is the library's precompiled `settings_typed`,
which accepts only a single-field record. All settings are wrapped in one
field: `Params { pause_protocol: Bool, market_fee_bps: Int, treasury: Address }`.
`read` / `read_params` (`on-chain/lib/protocol_settings.ak`) and
`off-chain/src/settings.ts` share this shape. The CLI gained `set-fee`;
`settings-init` takes the fee and treasury (default 100 bps; treasury from
`TREASURY_ADDRESS`, else the wallet).

## D8 — Devnet ports are configurable (2026-12-10)

Yaci DevKit's default ports (node 3001, submit-api 8090, indexer 8080) can be
taken on a shared machine. The indexer and admin ports follow
`~/.yaci-cli/devkit.properties` (read by both yaci-devkit and
`devnet/scripts/ports.mjs`). Node and submit-api ports are passed as
`yaci-devkit up` flags through `YACI_DEVKIT_UP_ARGS`.

## D9 — CI on GitHub Actions runs the devnet tests (2026-12-10)

`.github/workflows/ci.yml` runs `just build` and
`CARDANO_INIT_REQUIRE_DEVNET=1 just test` on every push to `master`, so a
green run means the Yaci devnet started and the integration tests ran. The
toolchain setup (JDK 21, `setup-aiken` v1.1.24, `@bloxbean/yaci-devkit`,
cache of `~/.yaci-cli/cardano-node` and `~/.yaci-cli/components`) follows
cardano-init's `devnet-smoke.yml` (Apache-2.0). The workflow has no secrets:
devnet keys are generated during the test. It also checks that every commit
date is on or after 2026-12-10T12:00Z and that `just test` leaves the working
tree clean.

## D10 — Position NFT policy: one token per spent seed (2026-12-10)

`position_mint` (`on-chain/validators/position_mint.ak`, logic in
`on-chain/lib/vestry/position.ak`) has no parameters, so every position
shares one policy id. `Mint { seed }` mints exactly one token named
`blake2b_224(cbor.serialise(seed))` and requires `seed` among the inputs.
`Burn` allows only negative quantities. Aiken serialises the seed as
`d8799f 5820 <tx id> <index> ff` (indefinite-length list); off-chain code
must hash these exact bytes. The test `position_name_cbor_vector` pins them.

## D11 — One global position holder; grants are tagged by address (2026-12-10)

Supersedes: D6

`position_holder(position_policy, vesting_hash)`
(`on-chain/validators/position_holder.ak`, logic in
`on-chain/lib/vestry/holder.ak`) is one script for the whole protocol, not one
per position. Every grant is a Linear Vesting UTxO with
`beneficiary = Script(<holder hash>)`, locked at
`Address { payment: Script(<vesting hash>), stake: Inline(Script(<NFT name>)) }`.
The stake credential is a tag: it is never registered and holds no stake.
Linear Vesting keeps it, because every continuing output must sit at the spent
input's full address.

`withdraw` reads every input at the vesting script. Each needs an inline
`VestingDatum`, and none may have the holder as `locker` (one withdraw-0
authorizes every check on the credential, so a holder-locked grant could be
cancelled). For each input whose `beneficiary` is the holder, the tag must be
`Inline(Script(name))` and the transaction must spend a non-vesting input
holding `(position_policy, name)`. At least one such input must exist. An NFT
inside a vesting UTxO does not count, so a grant cannot authorize itself.

`publish` is the library's `withdraw_zero.accept_registration`, unchanged:
register only, no deregistration, no delegation.

Why D6 is replaced:
- One 2 ADA stake deposit is paid once at deploy, instead of one per position.
- The library's withdraw-0 rule refuses deregistration; D6 needed a modified
  copy to reclaim deposits. The global holder uses the rule as shipped.
- The NFT ↔ grant binding is visible on-chain from the address alone, so the
  market can check that a listed NFT is backed by a real grant.

Consequences: a grant locked outside Vestry without the tag cannot be claimed
through the holder. Off-chain lock builders must set the stake part; the
library's `lockParts` does not take one.

## D12 — Market checks that a listed NFT is backed by a live grant (2026-12-10)

`market(settings_policy, settings_token_name, position_policy, holder_hash,
vesting_hash)` (`on-chain/validators/market.ak`, logic in
`on-chain/lib/vestry/market.ak`) is a fixed-price spend validator.

The `Listing` datum has `seller_payout`, `seller_auth`, `position`,
`price_lovelace`, `max_fee_bps` and `min_backing` (a list of
`Backing { policy, name, quantity }`; lovelace is `"" / ""`).

`Buy` passes only if:
- the Settings reference input is present and `pause_protocol` is `False`;
- `position.1st == position_policy` and the listed input holds that NFT;
- the fee is `price * min(settings, max_fee_bps, 500) / 10000`, rounded down
  and never below zero;
- outputs to `seller_payout` with inline datum = the listing's
  `OutputReference` sum to at least `price - fee`, and outputs to the
  treasury with the same datum to at least `fee` (one sum of `price` when
  both addresses are equal);
- a reference input sits at
  `Address { Script(vesting_hash), Inline(Script(<NFT name>)) }` with an
  inline `VestingDatum`: `beneficiary == Script(holder_hash)`,
  `locker != Script(holder_hash)`, `start_time < end_time < recovery_time`,
  and at least every `min_backing` quantity (invariant I9).

`Cancel` passes when `seller_auth` is satisfied through the library's
`authorization.is_authorized`, paused or not.

Additions over the original market design, with reasons:
- `position_policy` is a parameter. Without it, a token with the same name
  under another policy could be sold against a real grant.
- `min_backing` and the backing reference input. Without them, a buyer
  could pay for an NFT whose grant was already claimed, cancelled or never
  existed.
- A holder-locked grant is refused, because the holder refuses to claim it.

Not checked on-chain: time left before `recovery_time`. Off-chain code
reports it before a buy.

Property tests use `aiken-lang/fuzz` v3.0.0 (test-only dependency).

## D13 — Off-chain positions and position health (2026-12-11)

`off-chain/src/position.ts` builds the position transactions with the
library's MeshJS parts:
- `registerHolder`: one `registerWithdrawalScript(holder)` per deployment.
- `createGrant`: one transaction mints the NFT (seed = a wallet UTxO it
  spends), locks the grant at `Address { Script(vesting_hash),
  Inline(Script(<NFT name>)) }` with `beneficiary = Script(holder_hash)`, and
  sends the NFT to the recipient. `lockParts` takes no stake part, so the
  output is built directly; `assertLockValue` still checks its value.
- `claim`: `claimParts` with a `ScriptAuthorizer` for the holder, plus the
  wallet input that holds the NFT (it returns as change).
- `close`: burns the NFT. It is refused off-chain while a grant at the tag
  address is not `Unbacked`; nothing on-chain stops an early burn.

`off-chain/src/position-health.ts` is pure and shared with the frontend. It
grades each UTxO offered as backing: `Unbacked` (wrong script, wrong tag,
no or bad datum, beneficiary not the holder, locker is the holder, bad
schedule), `Underfunded` (less than the schedule still requires),
`RecoverySoon` (inside a warning window before `recovery_time`, default
7 days, a parameter), else `Healthy`. Reasons are codes, not text.
A position takes the status of its best grant: anyone can send a UTxO to a
tag address, so one fake must not hide a real grant.

The NFT name is computed with `blakejs` (pure JS, works in a browser);
`position.test.ts` pins it to the on-chain vector in `position.test.ak`.

Reference scripts are not used yet; scripts are inlined. Preprod deployment
(reference scripts included) is separate work.

Devnet tests (`position.integration.test.ts`) build each attack against the
real scripts; Mesh evaluates every script before signing, so a rejected
attack fails the build, as the ledger would.

## D14 — Off-chain market: list claims first, buy refuses unhealthy positions (2026-12-11)

`off-chain/src/market.ts` builds the three market transactions.

- **List** spends the NFT and, if anything has vested, claims it in the same
  transaction (`claimParts` plus the holder's withdraw-0). `min_backing` is
  what the schedule still requires at the transaction's lower bound
  (`requiredRemainder`). The buyer gets the grant as it stands; the seller
  keeps what had already vested. A position with nothing left to vest is not
  listed.
- **Buy** always references the Settings UTxO and the backing grant. Off-chain
  it refuses unless the position is `Healthy` and the referenced grant covers
  `min_backing`; `force` exists for the attack tests only. Payouts that fall
  below the ledger's minimum UTxO are raised to that minimum (the buyer pays
  the difference); the validator accepts overpayment.
- **Cancel** is a key-signed spend (`authorizationParts`), allowed while paused.
- The fee shown and paid is `min(settings, listing max, 500 bps)`, rounded
  down, the same formula as `vestry/market.effective_fee_bps`.
- `MarketContract` takes `recoveryWarningMs`, so a frontend can choose how close
  to `recovery_time` a position stops counting as `Healthy` (default 7 days).

Devnet tests (`market.integration.test.ts`) cover I5, I6, I7 and I9. The two
devnet test files run in parallel against one chain, so holder registration
in tests tolerates the other file having registered first.

## D15 — Vesting campaigns: one transaction per grant, resumable manifest (2026-12-11)

`off-chain/src/campaign.ts` creates a reward campaign: one position per row of
an `address,amount` CSV, all on one schedule, in one asset, locked by the
sender's wallet (the sender may recover unclaimed value after `recoveryTime`).

- **One transaction per grant, chained.** `position_mint` accepts exactly one
  NFT per transaction (I3), so a campaign of N recipients is N transactions.
  Allowing several mints per transaction would change the policy and I3 for a
  saving in fees only; not done. Each grant transaction is measured (signed
  size, fee) and recorded; the devnet test checks it stays far below the
  16 384-byte limit.
- **Resumable.** Progress is saved to `<name>.campaign.json` after each
  confirmed grant (git-ignored: it lists recipients). A rerun skips grants
  that already have a transaction hash.
- **Report from chain data only.** Per grant: allocated, vested (the library's
  `vestedQuantity`), claimed (what has left the grant UTxO, capped at the
  allocation), still locked, health status, and whether the NFT is listed on
  the market. A grant with no backed UTxO left is `closed`.
- Before submitting, the CLI checks the wallet covers the pending grants plus
  the NFT outputs and a fee allowance (`campaignNeeds`).

CLI: `just campaign-create <csv> <durationMs>`, `just campaign-report <file>`.
Example input: `off-chain/examples/campaign.example.csv`. Devnet test:
`campaign.integration.test.ts` (three recipients; one claims, one lists; the
report matches the chain).

## D16 — Remove the gift-card example (2026-12-11)

The `cardano-init` worked example (`giftcard.ak`: the `gift_card` policy and
the `redeem` validator, its spec, its off-chain contract and devnet test) is
removed. Vestry's own validators replace it, as the template intends.

- The Settings wiring stays: `market` reads the same Settings instance
  (pause flag, market fee, treasury); `settings-init`, `pause`, `unpause` and
  `set-fee` are unchanged.
- The devnet check that a paused protocol blocks a value-moving action now
  lives in the market test I7 (buy fails while paused; cancel and claim work).
- `off-chain/src/contract.ts` keeps only the shared core: blueprint lookup,
  `ContractProvider` (was `GiftCardProvider`), `SettingsRef`,
  `findSettingsUtxo`. `node.ts` exposes `createSettingsFromEnv` and
  `VestryEnv` (was `GiftCardEnv`).
- The CLI `create` and `redeem` commands are gone.

## D17 — Demo token: one policy per signing key; ADA may vest too (2026-12-11)

The demo token `tVEST` is minted under a native script `sig(<payment key
hash>)` of the wallet that signs (`off-chain/src/demo-token.ts`), not under
one deployer-owned policy.

- **Why:** anyone trying Vestry on a test network can mint demo tokens for
  themselves (CLI `demo-mint`, later a frontend button) without asking the
  deployer. Nobody can mint under another key's policy: the ledger requires
  that key's signature (devnet test "another wallet cannot mint under that
  policy").
- The token has no value and lives on test networks only. Its policy id
  differs per wallet; `demoTokenUnit(keyHash)` derives it.
- Grants may vest ADA as well: a vesting bundle entry with policy id `""` is
  lovelace (library convention). `grant-create` takes `<lovelace>`,
  `<n>:tvest` or `<n>:<unit>`.
- `spec/vestry.md` is the protocol specification. `spec.test.ts` checks that
  every test its invariant table names exists.

## D18 — Frontend reads through the off-chain library; deployments/<network>.json (2026-12-11)

`frontend/` is a static Vite + React + TypeScript app. It depends on the
off-chain package (`"vestry-off-chain": "file:../off-chain"`) and calls its
browser-safe exports for every protocol detail: script hashes
(`positionScripts`, `marketScripts`, `settingsRefFor`), datum decoding
(`decodeListing`, `decodeSettings`) and `positionHealth`. No transaction or
validation logic is duplicated in the frontend.

- **Why:** one implementation of the rules the CLI, the tests and the app all
  use. Its `prebuild`/`pretest` scripts build the off-chain library first.
- The app learns which Settings instance (and so which market address) to
  read from `deployments/<network>.json`, bundled at build time. Shape:
  `{ "network": "...", "settings": { "seedUtxo": { "txHash", "outputIndex" },
  "authKeyHash", "applyDelay" } }`; other fields are ignored. A missing or
  malformed file shows "not deployed on <network> yet" instead of failing.
  The preprod deployment writes this file.
- Provider order (`frontend/src/config.ts`): `VITE_DEMETER_API_KEY`, then
  `VITE_BLOCKFROST_PROJECT_ID`, then `VITE_YACI_URL`, then Koios (the public
  endpoint by default). Keys go in `frontend/.env.local`, which git ignores; a
  build without keys reads public Koios. Mainnet is not selectable.
- `VITE_CARDANO_NETWORK=devnet` reads a local Yaci DevKit store.
  `just -f off-chain/Justfile devnet-demo` seeds a running devnet (Settings,
  four grants, three listings, throwaway wallets) and writes
  `deployments/devnet.json`, which git ignores.
- Hash routes (`#/`, `#/positions`) and relative asset paths, so the build
  runs from any static host path without rewrites.
- This version reads only: Market (listings with position health) and My
  positions (NFTs the connected CIP-30 wallet holds or has listed). Writing
  transactions from the app comes next.
- UI text is in `frontend/src/i18n/en.json`; a test fails when the code looks
  up a key that is not there.

## D19 — Frontend writes: one review dialog, the wallet signs and submits (2026-12-11)

- Every write in the app (mint demo token, create grant, claim, list, buy,
  cancel listing, close) is built by the off-chain library with the connected
  CIP-30 api as payer. The app adds no transaction logic of its own.
- One dialog for all of them: build, then a preview read from the built
  transaction (what the wallet gains and loses per asset, the fee, who else is
  paid, how many scripts run, how many inputs are only read), then sign, then
  wait for a block. Nothing is signed before the preview is shown.
- Mesh signs through CIP-30 `signTx(tx, true)` (partial: script transactions
  carry other witnesses). The signed transaction is submitted through the
  wallet's `submitTx`, so the wallet marks the spent inputs as pending and the
  next build does not select them again.
- "In a block" is Mesh's `awaitInclusion`. For a script transaction it also
  needs the provider to report that the scripts passed; Yaci Store does not,
  and Mesh answers `CANNOT_OBSERVE`. The dialog then asks the app's provider
  for the transaction (`fetchTxInfo`) until the same timeout. The scripts were
  evaluated before signing, so a transaction found in a block is shown as
  done.
- CIP-30 wallets answer `getChangeAddress` in hex; Mesh wallets in bech32.
  The off-chain library now converts with `walletChangeAddress`
  (`off-chain/src/address.ts`) wherever it reads a key hash or pays the
  wallet. Before this, the demo-token mint and grant creation failed with any
  browser wallet.
- Buy is disabled, with the reason shown, when no wallet is connected, the
  listing is the wallet's own, trading is paused, or the position is not
  Healthy; the library also refuses to build it.
- Grant presets (start offsets, lengths down to 10 minutes, recovery delay),
  the demo mint amount and the wait for inclusion are in `frontend/src/config.ts`.
- "Check collateral" asks the wallet (`getCollateral`, or the older
  `experimental.getCollateral`) and explains how to set it when none is set.
- Security page: I1–I9 in plain words, the assumptions from `spec/vestry.md`,
  and the live Settings (fee, pause flag, change delay, pending change).
- Campaign report page: open the `<name>.campaign.json` file that
  `campaign-create` saved (it stays in the browser's local storage; nothing is
  uploaded) and the page reads every grant from the chain with the same
  `campaignReport` the CLI uses (D15): allocated, vested, claimed, still
  locked and listed, per grant and in total.
- Browser tests (`just -f frontend/Justfile e2e`, Playwright: Chromium
  desktop, WebKit iPhone 13, Chromium at 320 px) run against a running devnet.
  The test wallet is a throwaway MeshWallet in the test process, exposed to
  the page as a CIP-30 wallet at test time only; `e2e/run.sh` fails if it
  appears in the build. They are not part of `just test`, which stays
  hermetic.

## D20 — Hosted static build behind the host's proxy (2026-12-11)

- The web app is served as static files by one nginx container
  (`deploy/`): read-only root, 0.25 CPU, 128 MB, restart unless stopped,
  no published port. A reverse proxy in front terminates TLS; the route is
  one host name (`deploy/traefik.yaml.tmpl`).
- `deploy/deploy.sh` builds from a clean `git archive` of HEAD on the host
  (aiken blueprint → off-chain library → `vite build`) and copies only
  `frontend/dist` and the nginx config into an image based on
  `nginx:alpine-slim`. Building the site on the host avoids an image with
  Node and aiken; the image holds no build tools.
- The hosted build embeds no provider key: it reads preprod through public
  Koios. The footer shows the commit it was built from.
- Host values (network, domain, proxy container, certificate resolver) live
  in `deploy/hos.env`, which git ignores; `deploy/hos.env.example` lists them.
  `--rollback` runs the previous image, kept by a stopped holder container.
- Link previews: `VITE_SITE_URL` makes the build add a canonical link and an
  absolute `og:image` (`frontend/public/og.jpg`, a capture of the app,
  linked with `?v=<content hash>`). Without it the tags are left out.
  `robots.txt` allows all crawlers.

## D21 — Buyer window enforced on-chain (2026-12-11)

- Before: a grant's locker could recover it after `recovery_time`, and only
  the off-chain health check stopped a buyer from paying for a position about
  to be recovered.
- Now `market` takes a sixth parameter, `buyer_window_ms`. A Buy must have a
  finite validity upper bound `latest`, and the backing grant must satisfy
  `recovery_time ≥ max(end_time, latest) + buyer_window_ms` (I9). A Buy with
  no upper bound fails.
- The value lives in one place off-chain: `DEFAULT_BUYER_WINDOW_MS` (7 days)
  in `off-chain/src/position-health.ts`. The health warning default equals
  it, and `RecoverySoon` now uses `recovery_time − max(end_time, now)`, the
  same rule as the script. `MarketContract` and `marketScripts` accept an
  override; a deployment record may carry `market.buyerWindowMs`, which the
  web app passes to the script.
- The Buy builder sets the upper bound to chain time + `BUY_TTL_MS`
  (10 minutes; 2 minutes on a custom network such as the Yaci devnet, where
  k = 100 and f = 1 put the ledger's time horizon 300 s ahead and a later
  bound is refused) and refuses, unless forced, a grant that would fail the rule.
- The parameter changes the market script hash and address. Listings made at
  the old address are not seen by this build. Nothing was deployed on preprod
  before this change.
- Tests: `i9_rejects_recovery_inside_buyer_window`,
  `i9_rejects_unbounded_validity`, `i9_accepts_at_buyer_window_boundary`,
  `prop_i9_buyer_window_holds`; a devnet case buys, forced, against a grant
  whose recovery is 30 s after its end and is rejected.

## D22 — Settings launch with a non-zero apply delay; SECURITY.md (2026-12-11)

- Before: `settings-init` launched Settings with `applyDelay = 0`, so the
  admin could pause Buy or change the fee and treasury in the same minute.
- Now the default is `DEFAULT_APPLY_DELAY_MS` (10 minutes) in
  `off-chain/src/settings.ts`, the one place the value lives. `launchSettings`
  and `settings-init` use it when no delay is given; an explicit `0` is still
  accepted (the devnet integration tests use it). Every change is visible
  on-chain as pending for at least that long.
- `parseSettingsInitArgs` reads the command's arguments; an empty argument,
  as the `just` recipe passes by default, means "use the default".
- `SECURITY.md` states the threat model, the known limits, what the Settings
  admin can and cannot do, and how to report a problem.
- Tests: `settings-init arguments` in `off-chain/src/settings.test.ts`.

## D23 — Pitch PDF generated from sourced slide text (2026-12-11)

- The pitch is `docs/pitch.pdf`: 8 slides at 16:9, built from
  `deck/kandungan.json` with the web app's colour and type tokens
  (`frontend/src/styles.css`, Figtree and Geist Mono from the installed
  font packages, `deck/tema.css` for the heading face).
- `deck/index.html` is the same deck as one self-contained HTML page;
  `deck/JANA.json` records the PDF's SHA-256 and the inputs it came from.
- Every number on a slide must appear in `README.md` or
  `docs/pitch-sources.md`, or the build refuses. Outside figures in
  `docs/pitch-sources.md` are quoted with their URL and page.
- The draft's "90% discount" line was replaced by what the source supports:
  a median of about 40% for schedules of 12 months or less, with 90% described
  in the same article as isolated cases.
- Break-even is given as a formula (monthly cost ÷ 1%), not as a figure: today
  neither the static host nor the Koios public endpoint adds a monthly bill,
  and no cost has been invented for the slide.
- Slide 7 says "Deploying to preprod" until the preprod deployment exists;
  the deck is regenerated then with addresses.

## D24 — Listing value: discount against the grant, per-unit price for tokens (2026-12-11)

- Buying a position moves the whole grant UTxO to the buyer. A listing's
  value is therefore everything the grant holds of its vested assets, claimable
  now or later, not only the part still locked.
- `listingValue` (`off-chain/src/listing-value.ts`) is pure. An ada grant gets
  `discountBps = (value - price) / value`, truncated toward zero so a discount
  is never overstated; a negative number is a premium. A grant that vests a
  token gets a price per token unit instead, since a token has no ada price
  on chain.
- Time left = `endTime - now` (chain time), shown in whole days rounded up,
  "Fully unlocked" at 0.
- The market row and the Buy review show it. Text is in
  `frontend/src/i18n/en.json` (`value.*`).

## D25 — Preprod deployment through keyless Koios; same-origin Koios path (2026-12-12)

- `just -f off-chain/Justfile deploy` deploys to `CARDANO_NETWORK` with the
  wallet in `off-chain/.env` and writes `deployments/preprod.json` after every
  submitted transaction, so a rerun resumes and never launches a second
  Settings instance. The record carries the script hashes and addresses; they
  are recomputed from the blueprint by `just -f off-chain/Justfile
  verify-deployment`, which also checks the README table and the chain.
- With no `DEMETER_API_KEY`, the off-chain tools use public Koios on preview
  and preprod (`KOIOS_URL` overrides it). Mainnet has no keyless fallback.
- Mesh's `KoiosProvider(url)` sends `Authorization: Bearer undefined` when no
  token is given, and public Koios answers 403. `koiosProvider()` in
  `off-chain/src/koios.ts` drops the header; the frontend and the CLI use it.
- `chainTime` reads Blockfrost-style `blocks/latest` and falls back to the
  Koios `tip`; before, every time-bounded transaction failed on Koios.
- Public Koios answers the CORS preflight but sends no
  `Access-Control-Allow-Origin` on the response, so a browser cannot read it.
  The web app reads `/koios/<network>` on its own origin. The Vite dev and
  preview servers and `deploy/nginx/default.conf` forward it to Koios (GET and
  POST only, no cookies or auth headers, one shared rate limit, resolved per
  request). A build with `VITE_KOIOS_URL` or a provider key skips the path.
- Reference scripts are still not used: every preprod deployment transaction
  fit with inline scripts. Validators are frozen from this deployment on; a
  new validator is added alongside, never by changing these hashes.

## D26 — License: Apache-2.0 (2026-12-13)

The repository is licensed under the Apache License 2.0. `LICENSE` is the unmodified text from apache.org.

- `cardano-init`, the ContractsLibrary and `contracts-library-aiken` are all Apache-2.0. Vestry builds on them.
- `on-chain/aiken.toml` already declared `license = "Apache-2.0"` from the project template. The README said no license file existed, which contradicted it.
- `off-chain/package.json` and `frontend/package.json` declare the same license.

## D27 — Preprod proof run: real flow, refused attacks, measured costs (2026-12-13)

- `just -f off-chain/Justfile preprod-proof` drives the whole flow on the
  deployed preprod scripts with two wallets: the deployer (seller, Settings
  admin, campaign sender) and a buyer it funds. Both keys stay in
  `off-chain/.env` (`MNEMONIC`, `BUYER_MNEMONIC`), which git ignores.
- Every step is saved to `deployments/preprod-proof.json` once it is on
  chain, so a rerun resumes. `docs/preprod-proof.md` and the README table are
  generated from that file (`--report` regenerates them without the chain).
- Attacks are built against the live UTxOs. Most are refused when the builder
  runs the real validators on them, so they never reach the chain. Two that
  only lack a signature (a Settings change by a non-admin, a forged tVEST
  mint) are submitted and rejected by the node. An attack that is not refused
  stops the run with an error.
- The buyer's relisted position is cancelled during the pause step, so the
  market keeps the three listings `just deploy` created.
- Mesh's Koios provider hides the node's reason when a submit fails. The
  script resends the same bytes to Koios `/submittx` to read it; a resend of
  an accepted transaction changes nothing.

## D28 — A run with a real wallet: Lace on preprod (2026-12-13)

- `just -f frontend/Justfile lace-preprod` loads Lace (unpacked from the
  Chrome Web Store package) into Playwright's Chromium under Xvfb, restores a
  test wallet from `LACE_MNEMONIC`, switches it to Preprod and drives the
  live site. Every signature is approved in Lace's own popup. It is not part
  of `just test`: it spends tADA and needs a display.
- The recovery phrase is passed in the environment only. The Lace password is
  random per profile and kept in that profile folder.
- Chromium disables an unpacked extension about a minute after start unless
  the profile has extension developer mode on, so the script sets it.
- Lace answers `enable()` with CIP-30 code -2 until its feature flags have
  loaded (about a minute after start). The script waits; the app now explains
  codes -2, -3 and -4 in a sentence (`connectFailure` in `wallet.ts`).
- Bug found: right after a transaction lands, the page already lists the new
  position, but Lace's own UTxO list trails the chain by a block or two. A
  Claim built then had no NFT input and `position_holder` refused it. Claim,
  List and Close now wait up to `walletSyncWaitMs` (90 s, `config.ts`) for the
  wallet to show the NFT, and otherwise say why nothing was built.
- Lace returns `null` from `getCollateral` when no collateral is set. Mesh then
  picks collateral from the wallet's UTxOs, and every script transaction in
  the run built and landed that way.
- Second bug found: a Buy built a few seconds after Cancel used a UTxO that
  the earlier List had spent, because Lace still listed it. The node refused
  the transaction with `BadInputsUTxO`. Its reply also names collateral
  failures, so the dialog told the buyer to set collateral, which would not
  help. `failKind` now sorts `BadInputsUTxO` as "behind": the wallet trails
  the chain, nothing was sent, wait a minute and try again. The Lace script
  does exactly that once.

## D29 — Provider keys follow the scaffold's convention (2026-12-13)

- The cardano-init scaffold passes a Demeter key in
  `VITE_BLOCKFROST_PROJECT_ID`. Before this change the app sent any key there
  to blockfrost.io, which refuses a Demeter key.
- Now a key starting `dmtr_` or `blockfrost1` goes to Demeter
  (`https://<key>.cardano-<network>.blockfrost-m1.demeter.run/api/v0`, no
  header). Any other key is a Blockfrost project id, sent as the `project_id`
  header to the host for the app's network (not the host Mesh would derive
  from the id's prefix). `VITE_BLOCKFROST_URL` replaces either derived URL.
  `VITE_DEMETER_API_KEY` still works.
- Before the first render the app makes one read from a keyed provider
  (`probeProvider` in `reader.ts`, `providerProbeMs` in `config.ts`). On 401,
  403, a network failure or no answer, it reads public Koios instead and the
  footer says which provider refused. Keyless builds skip the read.
- Checked with `VITE_BLOCKFROST_PROJECT_ID=dmtr_palsu`: Demeter answered 401
  in about half a second, the footer showed the notice, and the Market listed
  the preprod listings through Koios.

## D30 — The CLI reads the deployed Settings from the record; one listing below value (2026-12-13)

- The off-chain CLI binds to `off-chain/settings.json` (written by
  `settings-init`). When that file is missing and the provider is not a
  local devnet, it now uses the Settings in `deployments/<network>.json`. A
  fresh checkout with a funded `off-chain/.env` can run `listings`,
  `market-list`, `market-cancel` and `market-buy` against the preprod
  deployment without launching a new Settings instance. A devnet never reads
  the record: it is reset often, and `CARDANO_NETWORK` may still name preprod.
- The `quarter` listing was priced above the grant it holds (950 tADA for
  about 900 tADA). It was cancelled (`cancel-quarter`) and listed again at
  760 tADA (`relist-quarter`). The relist claimed what had vested in the same
  transaction, so the grant now holds about 884.76 tADA and the listing is
  priced below it. Both hashes are in `deployments/preprod.json`.
- Koios sometimes answered with empty or failed reads during these runs (one
  "not listed", one "Unbacked", one failed protocol-parameter fetch). Each
  command succeeded when run again unchanged.

## D31 — A 2-of-3 Smart Wallet treasury holds positions (2026-12-13)

- `off-chain/src/treasury.ts` keeps positions in a ContractsLibrary Smart
  Wallet (`@contracts-library/meshjs` 0.2.0, unchanged) with members M = 2 of
  N = 3. No Vestry validator changed; `verify-deployment` passed before and
  after the preprod run.
- The wallet reads its members from a Settings UTxO. The typed Settings
  validator only accepts values shaped `Constr(0, [_])` and `WalletConfig`
  has two fields, so the treasury launches its own untyped Settings instance.
  It is separate from the market's Settings.
- The same three keys form a native 2-of-3 script, registered as a stake
  credential (2 ADA deposit). It is the wallet's admin, the config Settings'
  propose and apply credential, and the `seller_auth` of the treasury's
  listings (the library's `is_authorized` accepts a script credential when its
  withdrawal is in the transaction). An admin key would let one member close
  the wallet and take everything, so the admin is the script.
- A claim spends the wallet with `Deposit`. The library's deposit check needs
  no signature when the wallet has no depositor scripts, and it only lets the
  wallet's value grow. `position_holder` accepts the claim because the wallet
  input holds the NFT. Claiming for the treasury is therefore open to anyone,
  and the claimed value can only go into the wallet.
- A Smart Wallet rejects any output at its payment credential without its NFT
  in a spend, and an output sent there by another transaction could never be
  spent. A buyer's payment therefore cannot go to the wallet. The treasury's
  listings pay the 2-of-3 script's address (`seller_payout`). This is in the
  README "Known limits".
- Members on preprod are accounts 1, 2 and 3 of the deployer's mnemonic, so
  the run needed no new secret. The record (seeds, members, addresses,
  hashes) is `deployments/preprod-treasury.json`; a devnet run writes
  `deployments/devnet-treasury.json`, which git ignores.
- Koios again answered some reads empty or failed (the wallet UTxO, one cost
  model fetch, one address index wait). The treasury asks an empty answer
  again up to four times, and the CLI saves each hash right after submit.


## D32 — The first screen shows a real listing and labels the chart (2026-12-13)

- The Market hero now carries a second action, "See the proof run", next to
  "Connect wallet". It opens `docs/preprod-proof.md`. With a wallet connected,
  the first action becomes "My positions".
- One real listing sits in the first screen: the backed, Healthy listing with
  the largest discount below its grant (`frontend/src/featured.ts`, pure and
  tested). Token grants and unread values only win when nothing else
  qualifies. With nothing listed, no card is shown. The empty market keeps the
  "Example" row.
- The schedule chart has a time axis. "Today" sits under the now line, and
  the window's start and end dates show when they do not collide with it. A
  legend names the line, the unlocked area and today. The example lanes have
  no dates.
- Below 960 px the hero is one column in this order: title, who it is for,
  actions, the listing, the chart, then the longer copy and the strip. On an
  iPhone 13 the listing card fits in the first screen.

## D33 — A date slider on the featured listing; Limits and Who built this (2026-12-13)

- The featured card has a date slider. It runs from today to the grant's
  end. For the picked day it shows the ADA the buyer could claim, the share
  of the schedule unlocked, and the price against that claim. It starts on
  the day the claim first covers the price.
- The claim follows Linear Vesting: `total × (1 − vested(t))` stays locked,
  so the claimable amount is what the grant holds minus that, floored at
  zero. Locked value rounds up, so a claim is never overstated. The maths is
  pure and tested (`frontend/src/scrub.ts`). Token grants get no slider.
- The picked day is a solid line on the hero chart, next to the dashed
  "Today" line. It moves without replaying the chart's intro.
- The Market page ends with "Limits" (the main items from the README's
  Known limits) and "Who built this". Copy is in `en.json`; links come from
  `config.ts`.
- No embedded video: none was ready before the code freeze.

## D34 — No wallet-free preview before the code freeze; README walk-through (2026-12-13)

- A "Preview" button that builds a real Buy against a live listing without a
  wallet, and "Try it" buttons that build the refused attacks in the browser,
  were planned. They need about three hours. Less than half an hour was left
  before the code freeze at 12:00 UTC, so neither was built.
- The README gets a five-step walk-through that uses what the app does
  today: read the market without a wallet, buy and claim with a CIP-30
  wallet, and the proof run for every transaction and refused attack.
- The README also gets a criteria-to-evidence table and a list of what is
  new and what is reused, with licenses.
- Frontend tests run with a 30 s timeout. Deriving script addresses applies
  script parameters, which is CPU-bound; on a busy machine one test passed
  the 5 s default and failed.
