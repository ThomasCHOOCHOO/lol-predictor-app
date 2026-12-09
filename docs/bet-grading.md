# Bet grading and review

Every approved pre-game bet and every logged live bet is graded on two things,
automatically, when you open More > CLV and bet review.

## Result (free, every visit)
- Source: LoL Esports `getSchedule` (same API as the Live tab), major leagues by id, paging back to the oldest ungraded bet.
- Series bets: the match outcome. Map bets: the Live tab's saved series record if it watched that map, else the final score when it decides the map (sweep, or the last map played). Otherwise the bet shows a note and you tap Won / Lost.
- Manual taps always win; auto results are marked "result auto".
- Checked against the real Worlds 2026 schedule: all 5 seeded bets grade to the logged results.

## Closing line value (OddsPapi quota, at most every 6 h)
- Pre-game: Pinnacle's last pre-start two-way price, de-vigged (unchanged).
- Live: Pinnacle's no-vig price on the same market 5 min after the bet. Series = market 181; map N = market 1845 + 2N (1847..1855). Map outcome ids assumed id / id+1 like 181/182 (unverified until the first live bet).
- Bets on the same match share one history call.

## Review (due at 100 graded bets)
Splits graded bets by pre-game vs live, book, timing (hours before start, or game minute), model edge at bet, and price range. Per group: mean CLV with 95% CI, beat-close count, W-L, P/L, ROI, verdict:
- Keep: CI above 0. Cut: CI below 0 with 15+ closes. Weak: mean below 0, not proven. Too early: otherwise.
"Copy review as text" gives a paste-able summary.

## Logging a live bet
Live tab > "+ Log a live bet": team, map or series, book, price, stake. Saves the model probability and game minute with it.

Test: `npm run grading-check` (no network).
