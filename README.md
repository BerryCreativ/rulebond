# Rulebond

**Lock a prediction market's rules on Solana before trading opens. Settle it with a bonded answer that anyone can challenge.**

Most prediction-market fights are about settlement, not prices: rules that were vague, rules "clarified" after money was in, one resolver nobody can check, and no cheap way to object. Rulebond is a small Solana program plus tools that close that gap for any market venue:

1. **Commit the rules.** The market's rules file is canonicalized and its SHA-256 hash is stored on-chain with the resolver, the arbiter, the close time, the resolve-by time, the challenge window and the bond size.
2. **Amend only in public, only before close.** Every change is a new, dated `Amendment` account that links the old hash to the new one. After close the rules are frozen.
3. **Settle with a bond.** After close the resolver proposes an outcome with an evidence hash and posts a SOL bond. Anyone can challenge inside the window by posting the same bond. No challenge means anyone can finalize and the bond goes back. A challenge goes to the named arbiter, and the side that was right takes both bonds.
4. **Recompute, don't trust.** Rules can name a machine-readable source, field and comparison. `rulebond recompute` fetches the source, hashes the exact response (the same hash the resolver posts) and applies the comparison with exact decimal math.
5. **Grade the rules before launch.** A linter gives an A-F settlement-risk grade and explains each gap: missing time zone, no fallback source, no tie rule, subjective words, a short challenge window, a resolver who is also the arbiter, and more. It also grades plain rule text copied from any venue.

Built for the Solana Foundation **Perps and Prediction Markets** hackathon (Dec 2026). Everything in this repo is new work written during the hackathon, starting Dec 3, 2026. Track: prediction markets, "resolution and oracles, tools for creating markets".

**Viewer (read-only, no wallet):** https://berrycreativ.github.io/rulebond/ · open the **Recorded demo** to see a full market lifecycle recorded from a local validator run.

## Why Solana

- Committing a market costs about 0.0076 SOL of account rent (964 bytes) and an amendment about 0.0033 SOL, plus a 5,000-lamport fee per transaction. That is cheap enough for every market to have one.
- The cluster clock enforces close, resolve-by and the challenge window. No server decides when "late" is.
- The `Market` account is plain, documented data. Any program or app can read `state` and `final_outcome` to pay out, with no oracle integration.

## How a market moves

```
            amend_rules (creator, before close; each one is an Amendment account)
               ┌──────┐
               ▼      │
create_market ─► Open ┴─ close_ts ─► propose_outcome (resolver; anyone after resolve_by) + bond
                                         │
                                         ▼
                                     Proposed ──── challenge window passes ───► finalize (anyone) ─► Final
                                         │                                       bond back to proposer
                                         │ challenge (anyone else, same bond, different outcome)
                                         ▼
                                     Disputed ─► arbitrate (arbiter) ─► Final
                                                 right side takes both bonds; VOID, or an outcome neither side claimed, refunds both
                                                 (silent arbiter: expire_dispute after 2 windows = VOID)
```

## Quick start

Requirements: Rust (rustup), Solana CLI 4.x (Agave), Anchor CLI 0.32.3, Node.js 22.6+.

```bash
git clone https://github.com/BerryCreativ/rulebond.git && cd rulebond
npm ci
anchor keys sync     # fresh clone: gives the program your own local program ID
mkdir -p .localnet && solana-keygen new --no-bip39-passphrase -o .localnet/test-wallet.json   # local test key only
npm run build        # anchor build --tools-version v1.57, then copies the IDL to sdk/idl
npm test             # starts a local validator, runs all 58 tests
npm run test:unit    # the 40 linter, hashing, recompute, CLI and viewer tests, no validator
```

Run the full lifecycle demo on a local validator (it reads one real Binance SOL/USDT candle):

```bash
npm run localnet &   # solana-test-validator with the program preloaded
npm run demo         # lint -> commit -> amend -> close -> recompute -> propose -> wrong challenge -> arbitrate -> verify
```

The demo takes about two minutes because it waits for the next one-minute candle to close. It writes `demo-out/` (rules, the evidence response and `snapshot.json` for the viewer).

## CLI

Read commands need no keys.

```bash
npm run cli -- lint examples/sol-above-75.rules.json      # grade A
npm run cli -- lint examples/vague.rules.json             # grade F, with each problem and its fix
npm run cli -- lint examples/vague-rules.txt              # plain text from any venue
npm run cli -- hash examples/sol-above-75.rules.json      # canonical SHA-256
npm run cli -- recompute demo-out/rules-v2.json           # fetch source, hash it, apply the condition
npm run cli -- show <market> --cluster localnet
npm run cli -- verify <market> --rules demo-out/rules-v2.json --cluster localnet
```

`verify` re-hashes your rules file, compares it with the on-chain hash, rebuilds the amendment chain (v1 -> v2 -> ...), checks that it is unbroken and that every amendment is dated before close, checks that the file's close time, resolve-by time, resolver, arbiter and outcome count match the market account (FAIL) and that its challenge window and bond match too (WARN), and prints the grade. `create` refuses a rules file that disagrees with its own flags unless you pass `--allow-mismatch`. If your file is an older version it tells you which one.

Write commands take `--keypair <file>` and must name their endpoint with `--cluster localnet|devnet`, `--rpc <url>` or `RULEBOND_RPC` (reads default to devnet; an unknown `--cluster` is an error): `create`, `amend`, `propose`, `challenge`, `finalize`, `arbitrate`, `expire`. Run `npm run cli` for the full list. `create` refuses rules with lint errors unless you pass `--force`.

## Viewer

`docs/` is a static page (no framework, no wallet) that reads any market over JSON-RPC, decodes the account bytes itself, shows the timeline, re-hashes a rules file, checks the amendment chain, grades the rules and recomputes the answer from the live source in the browser. Serve it locally with `python3 -m http.server -d docs 8000`, or use the GitHub Pages link above. `npm run web` rebuilds `docs/app.js` from `docs/app.ts`.

## Rules file

```json
{
  "schema": "rulebond/rules@1",
  "question": "Will the Binance SOL/USDT 1-minute candle that closes at 2026-12-31T17:00:00Z have a close price above 75.00 USDT?",
  "outcomes": ["YES", "NO"],
  "close_time": "2026-12-31T16:55:00Z",
  "resolve_by": "2027-01-01T17:00:00Z",
  "primary_source": { "name": "Binance spot klines API", "url": "https://data-api.binance.vision/api/v3/klines?symbol=SOLUSDT&interval=1m&endTime=1798736399999&limit=1", "path": "0.4", "expect": { "path": "0.6", "equals": "1798736399999" }, "not_before": "2026-12-31T17:00:05Z" },
  "fallback_source": { "name": "Coinbase Exchange SOL-USD 1m candles", "url": "https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=60" },
  "condition": { "operator": ">", "threshold": "75.00", "precision": "source precision, no rounding", "observation": "the 1m candle closing at 2026-12-31T17:00:00Z" },
  "edge_cases": { "tie": "A close of exactly 75.00 resolves NO.", "source_unavailable": "...", "event_cancelled": "..." },
  "resolver": "...", "arbiter": "...", "challenge_window_hours": 24, "bond_sol": 0.5
}
```

The full example is `examples/sol-above-75.rules.json`. The hash is SHA-256 over canonical JSON (keys sorted, no whitespace, UTF-8), so key order and formatting never change it. `primary_source.path` names the field to read, and `primary_source.expect` names a field that must match exactly (here the candle's close time), so `recompute` refuses to answer from a different record. `primary_source.not_before` stops it from reading the source before the value is final. For `recompute`, a binary market resolves to `outcomes[0]` when the condition holds and `outcomes[1]` when it does not.

### Lint checks

| Code | Severity | Check |
|---|---|---|
| R001-R003 | error | clear question; at least two outcomes; no duplicates |
| R010-R012 | error | close and resolve-by present, ISO-8601 with a zone, resolve-by after close |
| R020-R027 | error/warn/info | primary source URL (https), which field is read, fallback source, rule if the source is down, record check and not-before time for machine-readable sources |
| R030-R036 | error/warn/info | operator, threshold, precision, observation time, tie rule for strict comparisons, cancellation rule |
| R040 | warn | subjective words ("major", "significant", "credible", "at the discretion", ...) |
| R050-R057 | error/warn/info | resolver and arbiter named and different, challenge window of 24h or more, bond stated |
| T001-T008 | error/warn | the same ideas for plain rule text, plus "rules may be clarified later" |

Score starts at 100: error -25, warning -8, info -2. A >= 90, B >= 80, C >= 65, D >= 50, otherwise F. Any error caps the grade at C.

## Program reference

Program ID (localnet and devnet config): `DG4jho3Ts5tCumahADQrYuj4NDqNHqACx5Yu2b8ZTBFq`. Source: `programs/rulebond/src/lib.rs`.

| Instruction | Who | Checks |
|---|---|---|
| `create_market(market_id, args)` | creator | 2-16 outcomes, close in the future, resolve-by after close, window 1s-30d, bond > 0, arbiter != resolver, neither is the zero address, URI <= 200 bytes |
| `amend_rules(new_hash, new_uri, reason_hash)` | creator | state Open, before close, hash differs; creates `Amendment` v+1 |
| `propose_outcome(outcome, evidence_hash, evidence_uri)` | resolver, or anyone after resolve-by | after close, valid outcome, proposer is not the arbiter; moves the bond into the market account |
| `challenge(claimed_outcome, evidence_hash, evidence_uri)` | anyone but the proposer | inside the window, different outcome (or VOID), challenger is not the arbiter; same bond |
| `finalize()` | anyone | window passed, no challenge; bond back to the proposer |
| `expire_dispute()` | anyone | state Disputed and two challenge windows have passed since the challenge; ends VOID, both bonds refunded |
| `arbitrate(outcome)` | arbiter | state Disputed; right side gets both bonds; VOID (255), or an outcome neither side claimed, refunds both |

PDAs: `Market = ["market", creator, market_id u64 LE]`, `Amendment = ["amend", market, version u16 LE]`. Field layout is in `sdk/decode.ts` (a dependency-free decoder, tested against the Anchor client). To use a result, read the `Market` account and check `state == Final` and `final_outcome` (255 means VOID). Anyone can create a market with any resolver, arbiter, window and bond, so a program that pays out on a result must also pin the market address it trusts and check `rules_hash`, `resolver`, `arbiter`, `challenge_window` and `bond_lamports`; a market with a 1-second window and a 1-lamport bond is final almost immediately.

## Tests

`npm test` runs 58 tests. 18 run against a local validator and cover input validation, the on-chain hash matching the canonical hash, the browser decoder matching the Anchor client, the amendment chain and its tamper checks, rules freezing at close, resolver-only proposals and the liveness fallback after resolve-by, exact bond movements for finalize, both arbitration outcomes and VOID, the challenge window in both directions, rent exemption after payouts, the arbiter never being a party to its own dispute, a ruling for an outcome neither side claimed, the silent-arbiter expiry, and the CLI refusing a rules file that disagrees with the chain. The other 40 cover canonical hashing (including a known SHA-256 vector), base58, the linter (including malformed input), the amendment-chain checker, the rules-versus-chain terms check, exact decimal comparison (including numbers with more digits than a double), recompute from a recorded response (including refusing the wrong candle or a read before the value is final), the CLI's cluster and argument handling, and the viewer bundle against a fake DOM (including escaping of hostile rules text).

## Known limits

Rulebond is a hackathon build. It was reviewed once (findings RB-1 to RB-15, the High and Medium bugs are fixed and tested), but it is **not audited**. Use small bonds.

- **The arbiter is trusted.** A market is only as good as the arbiter it names. The arbiter's key is public, and it cannot be the resolver, the proposer or the challenger. If the arbiter stays silent for two challenge windows after a challenge, anyone can call `expire_dispute`: the market ends VOID and each side gets its own bond back.
- **No on-chain minimums.** The program does not set a minimum challenge window or bond, and `resolve_by` is not capped. A market with a 1-second window and a 1-lamport bond is valid, and is effectively unchallengeable. Venues should set sane values; the linter flags windows under 24 hours, and `verify` shows the real on-chain window and bond next to what the rules file says.
- **Amendments are allowed until close.** Every change is public and dated, but there is no notice period, so a change can land seconds before close. Check the amendment history before you trade.
- **No VOID proposal.** The resolver can only propose a listed outcome. VOID can come only from the arbiter, either by ruling it or by `expire_dispute`.
- **The viewer and `recompute` fetch URLs the rules name.** The viewer loads the market's `rules_uri` when it opens a market, and `recompute` (CLI and browser) fetches the rules' primary source URL. The host sees the request. Do not run the CLI against rules you do not trust from a machine with private network access.
- **Rent is not reclaimed.** Market (about 0.0076 SOL) and Amendment (about 0.0033 SOL) accounts are never closed, so that rent stays locked.
- Rules and evidence files live off-chain at their URI. Only their hashes are on-chain, so anyone holding the file can prove it is the one that was committed.
- `recompute` handles binary markets with one numeric field from a JSON source. Other market types still get the commitment, amendments, bonds and linting.
- Tested on a local validator only. It has not been deployed to devnet or mainnet.

Next: minimum windows and bonds, SPL-token bonds, closing accounts to reclaim rent, and a CPI helper so a market program can require a Final Rulebond record before payout.

## License

MIT. Built by Berry Creative LLC.
