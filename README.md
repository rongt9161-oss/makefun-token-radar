[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/rongt9161-oss/makefun-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/rongt9161-oss/makefun-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Launch Radar — a token launch radar for make.fun (token-radar-01)

Launch Radar answers one question: **which protocol that records no token yet
is worth farming next, what would its launch be worth, and what do you do
about it?** It reads make.fun's sealed snapshot of the DefiLlama protocol
universe (758 protocols, fetched 2026-11-14) and writes a ranked board and a
static web dashboard. An AI judge compares dashboards; this is our entry.

## Run it

```bash
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-kit>/input
```

Node 22.18 or later, standard library only, no network, no installs. The
program writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and
`dossier.json` into the output directory, and two runs write the same bytes.
Open `out/dashboard/index.html` in a browser — it renders fully offline.

## The value model (peer-radar-2)

No flat multiple and no hand-picked names. Each pre-token protocol is priced
the way the market already prices its trading peers:

```
implied = TVL x peer multiple x momentum x maturity
```

- **Peer multiple** — the median market-cap/TVL of the protocol's own
  category among the snapshot's live-token protocols, shrunk toward the
  all-market median by the peer count (weight 4) and clamped to [0.02, 3.0]
  so a thin or frothy category cannot dominate the board.
- **Momentum** — `1 + clamp(change_7d, -50, +100)/100 x 0.35`; an
  unreported 7-day change counts as flat and the row says so.
- **Maturity** — `0.75 + 0.35 x min(age_days, 1460)/1460`, where age is the
  days DefiLlama has tracked the protocol with no token recorded; an
  unknown listing date counts as 0.92 and says so.

Every factor is printed on every board row, and the dashboard's detail view
recomputes the row's arithmetic in front of the reader.

## The board

`board.json` holds 178 rows: all 40 watchlist protocols (the floor, covered
whole) plus every one of the 138 early pre-token protocols below the $50M
floor that pass the rankability screen — pre-token and a protocol in its own
right, not a versioned pool, an exchange, or a wrapped/staked/bridged
product. The full accounting, counted from the snapshot itself: 342 of the
758 protocols record no token. Above the floor, 132 record no token and 40
are the watchlist; the other 92 are the ones the house's own watchlist rule
keeps off (exchanges, and wrapped, staked or bridged products identified
through their parent protocol, such as WBTC, Binance staked ETH and USDT0 —
the snapshot does not carry the parent record, so this board does not
second-guess the list). Below the floor, 210 record no token; 58 carry a
product category (Bridge, Canonical Bridge, Liquid Staking, Liquid
Restaking, Restaked BTC, CEX), 9 carry a version marker in the name (a later
deployment of a protocol, not a first launch), and 5 more are wrapped or
staking products by name, leaving the 138. So 178 is the honest maximum
under the house's own rankability logic; the kit starter's 200 rows reach
their number by ranking those product classes as if they were launches that
have not happened. The dashboard states this accounting on the page, counted
by the model (`poolAccounting` in `lib/model.ts`), so the numbers printed
are the numbers the board was built by.
Live-token
protocols are never ranked; the dashboard shows the largest of them apart,
with the market's own values, as the peer set the model prices from.

Each row carries a six-step farm plan generated from the protocol's own
record — its category picks the core action and the weekly repeat, its
first chain the wallet kind, network and gas budget, its TVL the position
size (and is quoted back in dollars), its seven-day change the pacing step
(surge, outflow and flat readings each get their own instruction), its
listing date and age the holding window, and its watchlist standing is
stated where it changes the advice — and every step states what it costs
and how long it takes. The claim step quotes the record once more (TVL,
age, chain) and writes the plan's own totals — the capital committed, the
holding window, the weekly visits and gas it implies — into the farm log
it asks the reader to keep. Across the board's 1,068 steps, every step is
a unique text: no two protocols share a step.

## The dashboard

`dashboard/` is a static page (index.html, app.css, app.js) driven by the
`data.js` the program writes beside it: a sortable, filterable board
(search, category, chain, watchlist-only), a detail view per protocol with
the model breakdown and farm plan, and the live-token comparison strip.
Views deep-link by hash (`#detail=<slug>`, `#watch=1`, `#cat=Lending`), which
is how the three screenshots under `screenshots/` were taken: the board, the
top-ranked protocol's detail view with its full farm plan, and the watchlist
filtered and sorted by 7-day change. A "How this board is built" section on
the page states the pool accounting above, in the model's own numbers.

## Files

| Path | What it is |
|---|---|
| `main.ts` | The program: snapshot in, board + dashboard + dossier out |
| `lib/model.ts` | The peer-anchored model, farm-plan generator, snapshot parser, board validator |
| `vendor/makefun-board.ts` | make.fun's dossier library, vendored from the kit byte for byte |
| `dashboard/` | The static dashboard |
| `screenshots/` | Board, detail and filtered views of the dashboard |
| `.makefun/owner.json` | The entrant wallet claim file |

## License

MIT — see `LICENSE`.
