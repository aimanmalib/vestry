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
