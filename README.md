# Soroscan

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

A Stellar block explorer for Mainnet, Testnet, and Futurenet, live at [soroscan.io](https://soroscan.io).

> **Status: early and moving fast.** The explorer is live across Mainnet, Testnet, and Futurenet, with its indexer running on mainnet; features land incrementally. Star or watch the repo to follow along.

## Features

- **Human-readable transactions** - decoded contract invocations, typed arguments, and events instead of raw XDR
- **First-class contract pages** - who made it and when, whether its code can change and who changed it so far, who is behind it, whether its source code is proven, what it holds, its interface and storage, and every direct invocation across its entire history, filterable by function and date
- **Most used contracts** - which contracts are called the most, which are rising, and which are new, over a day, a week, a month, or a year
- **Projects** - who builds on Stellar, what they offer, and which contracts, tokens, and accounts are theirs, with how much each of them is used
- **Money flow** - follow where an account's money came from and where it went, hop by hop, with every trail shareable as a link
- **Names and warnings** - who is behind an address or a token, and which ones were reported, from a [public list](https://github.com/soroscan-io/directory) that everybody can add to
- **Token pages** - price and trades on Stellar's own exchange, where the supply is, and a check for danger signs, such as a token that nobody buys back
- **Every ledger since 2015** - ledgers and transactions that the public servers have dropped are read from the public Stellar ledger archive, right in the browser
- **The whole history of an account** - from its first transaction on, as far back as 2015 and also for accounts that were closed years ago, with a calendar that leads straight to any day
- **Live network view** - prices, new ledgers, and what happens in them as they close, with the most used contracts of the day
- **Built-in AI assistant** - answers questions about on-chain data, grounded in the same live Horizon, RPC, and index data the explorer shows
- **Links that tell what they lead to** - a page that is shared in a chat or on social media shows its title, its main facts, and a picture, and projects, contracts, and names can be read without JavaScript
- **Free API** - most used contracts, their calls, names, and reports as JSON for programs and AI agents, without signing up: [api.soroscan.io](https://api.soroscan.io)
- **Honest data boundaries** - the UI always tells you how far history goes and where the data comes from

## Roadmap

| Phase | Scope                                                                      | Status  |
| ----- | -------------------------------------------------------------------------- | ------- |
| 1     | Stateless SPA querying Horizon and Stellar RPC directly, mainnet, testnet, and futurenet | Live    |
| 2     | Indexer serving full contract invocation history with filters              | Live    |
| 3     | Token holders, richer search, invocation outcomes, and a realtime API      | Planned |

## Tech stack

- Frontend: React, TypeScript, Vite
- Data: Stellar RPC and Horizon with provider failover, plus Soroscan's own indexer, and GitHub's records of which source code a contract was built from
- Indexer: Rust and TimescaleDB, reading ledgers from the public Stellar ledger archive, with two RPC servers as a backup

## Repository layout

- `frontend/` - the React SPA
- `indexer/` - the Rust services that index contract invocations and serve the read API

## Development

Frontend:

```bash
cd frontend
npm install
npm run dev
```

Other scripts: `build`, `preview`, `lint`, `typecheck`, `format`, `test`.

Indexer:

```bash
cd indexer
cargo build --release
cargo test
```

One program, `target/release/indexer`, holds every service:

| Command                          | Does                                                                                               |
| -------------------------------- | -------------------------------------------------------------------------------------------------- |
| `follow [--start N]`             | indexes each new ledger; the first run needs `--start`                                             |
| `backfill --start N --end N`     | indexes a closed range, and can be stopped and run again                                           |
| `check [--start N] [--sample N]` | compares stored calls with the public archive, column by column, and the counts per hour with them |
| `forget [--delete]`              | names the weeks of calls that the index of every transaction lists too; `--delete` deletes them    |
| `api`                            | serves the read API on `LISTEN_ADDR`                                                               |
| `pages`                          | serves the pages of the site with their own title, facts, and preview picture, on `LISTEN_ADDR`     |
| `watch`                          | raises an alarm when the index falls behind                                                        |
| `history follow --dir DIR`       | builds an index of every transaction since 2015 from the public archive, and keeps it up to date   |

All of them read `DATABASE_URL` for a PostgreSQL database with the TimescaleDB extension, reached without TLS. `watch` also needs `ALERT_URL`, an address that accepts a plain text POST, and `pages` needs `WEB_DIR`, the folder of the built frontend. `history` needs no database. With `HISTORY_DIR`, the folder of its index, `api` also answers where a transaction is, what an account did, and what happened to a contract. `forget` needs `HISTORY_DIR` too. `api` explains any transaction by its hash as well: it takes the ledger from the public archive, and finds the ones older than a week in that index or, without it, by asking `HORIZON_URL`. Below `/testnet` it does the same for testnet, from public servers only. Storage tests need `TEST_DATABASE_URL`, a server where they may create databases, and skip without it.

After an outage, `backfill` the missing range from the last indexed ledger + 1. `follow` continues from the end of it, but only when no ledger is missing in between.

`forget --delete` makes room: it deletes the calls of whole weeks from the database, the oldest first, and leaves the newest 14 days. The index of every transaction lists each of these calls with its contract, function, place, and time, but it keeps hash, fee, and arguments only of the newest calls of a contract. `api` reads those of the others from the public archive when somebody asks, so after a deletion that archive is the only place that has them. A week goes only when its calls add up to the counts per hour, when each of them is in the index with the same ledger, contract, function, and hash, and when none that succeeded there is missing. A failed call that is missing passes, and the index is not asked about fees and arguments. The first difference stops the deletion, and so does a week that was never stored, until `backfill` has filled it in. The counts per hour stay. From then on `api` cannot do without `HISTORY_DIR`: a question about older calls gets 503 when that index is not open. Ledgers whose calls were deleted cannot be stored again, and `check` leaves them out.

CI runs the frontend format check, lint, typecheck, tests, and build, plus the indexer format check, lint, and tests against TimescaleDB, on every pull request.

## Contributing

Contributions are welcome:

- **Bug reports and feature requests** - open an issue using the forms; anyone can report
- **Code** - read [CONTRIBUTING.md](CONTRIBUTING.md) first, then open an issue before starting non-trivial work
- **Security issues** - use [private vulnerability reporting](https://github.com/soroscan-io/soroscan/security/advisories/new), never a public issue

## License

Released under the [MIT License](LICENSE).
