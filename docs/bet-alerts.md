# Phone alerts for value bets

An hourly GitHub Actions job (`.github/workflows/bet-alerts.yml`) prices upcoming
LoL matches with OddsPapi, runs the Bets tab's own alert rule
(`src/model/betBoard.ts`: 5% edge, dogs capped at 20%, Bo1 skipped, adaptive
Kelly on the bankroll) and pushes every new BET to your phone with
[ntfy](https://ntfy.sh). Nothing logs in to a book or places a bet.

## What the push looks like

- Title: `Bet Gen.G -154 at Pinnacle`
- Body: stake in $ and Kelly label, model %, edge, match time (Toronto), Pinnacle agree/disagree note.
- Tap, or **Approve in app**: opens the app's bet sheet for that pick (the priced
  match rides in the link, so it costs no odds request). Approve there logs CLV
  and opens the book, as usual.
- **Open <book>**: straight to the book. Skips the app, so that bet is NOT in the CLV ledger.

## Setup (once)

1. Install **ntfy** (App Store or Play Store). Subscribe to a long random topic name (it acts as the password).
2. Repo Settings > Secrets and variables > Actions > New repository secret:
   - `NTFY_TOPIC` = that topic name
   - `ODDSPAPI_KEY` = your OddsPapi key (the one in the app's More screen)
3. Actions > Bet alerts (phone push) > Run workflow (test ticked): a sample push arrives. Tap it, check the sheet opens, tap Skip (test alerts are never logged).

Optional repository variables: `ALERT_BUDGET` (default 150 requests/month),
`BANKROLL` (100), `BEST_OF` (3, used only when the LoL Esports schedule has no
format for the match), `ALERT_BOOKS` (`bet365,betway,betrivers`, used only when
`BALANCES` is not set).

Optional repository **secret** `BALANCES`, JSON like `{"bet365":100,"betway":100}`.
It must be a secret, not a variable: this repo is public, and Actions run logs
print variables in plain text but mask secrets.

## Books and stakes

Odds are pulled for every book. Bets are only recommended at books with money
(best price among them), sized as Kelly x that book's balance, rounded to
whole dollars and never above the balance. Pinnacle is never bet while it has
$0, but its price still drives the agree/disagree check and CLV.

The app tracks the balances (More > Money at each book): approved bets come
off, bets marked Won on the CLV screen add back stake x price, "Not placed"
refunds. Re-enter a number after a deposit or withdrawal.

The hourly job can't see the phone, so it sizes from the `BALANCES` repo
secret. With no secret it sizes on the flat `BANKROLL` at `ALERT_BOOKS`. Either
way, tapping the alert opens the app, which re-sizes on the tracked balance.

The app's built-in defaults are $0 at every book, so a new device shows no
funded books until you enter your balances (More > Money at each book).

## Best of 1, 3 or 5

Each run that has matches to price reads the free LoL Esports schedule and takes
each match's format from there (match by both teams within 12 hours of the
start). Bo1 is always skipped by the rule. When the schedule has no match for
the fixture, the job falls back to `BEST_OF` and the push says "assumed".

## OddsPapi quota

Free tier is ~250 requests/month, shared with the app's Refresh button. The job
keeps 150 for itself by default and spreads them evenly over the days left in the month:

- Fixture list: 1 request a day.
- Odds: 1 request per match, once when it is 1 to 6 hours from start (up to two retries, 2 h apart, if Pinnacle or your books had no price yet). Since 2026-12-10 an alert means one of your books pays 5%+ more than Pinnacle's no-vig price on a quote that changed in the last 6 h (edges over 20% are skipped as likely stale lines); the model only adds a warning when it disagrees with Pinnacle by 10+ points. Pinnacle usually opens under a day before start, so earlier checks mostly found no Pinnacle price. Repo variables `PRICE_LEAD_MIN_HOURS` / `PRICE_LEAD_MAX_HOURS` change the window.
- Skipped tournaments (2026-12-12): leagues where under 40% of 2026 fixtures had both a Pinnacle and a funded-book price (NLC, Arabian League, LJL, HLL, LRN, LRS, Balkan, Finnish, Streamers Clash, VCS, PCS, LPLOL, Hitpoint Masters, LIT) are never priced, since no Pinnacle or no funded book means no bet. About a third of 2026 fixtures were in that group. Repo variable `SKIP_TOURNAMENTS` (JSON list, `[]` for none) overrides it.
- Hourly runs with nothing due cost nothing.

When a day's share is gone, later matches that day are not priced. If the month's
budget runs out you get one "alerts paused" push. Each match is priced once, so a
line that moves into value after that check will not alert; Refresh in the app
still catches it.

## Local runs

```
node scripts/bet_alerts.mjs --test --dry-run         # print the sample push
node scripts/bet_alerts.mjs --mock fx.json odds.json --dry-run
```
