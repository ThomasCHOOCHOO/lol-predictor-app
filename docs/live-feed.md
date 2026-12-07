# Live feed (livestats) notes

- Endpoints (free, no signup, same JSON the official site uses; no HTML scraping):
  - `feed.lolesports.com/livestats/v1/window/<gameId>?startingTime=<RFC3339>`: team gold, kills, towers, inhibs, barons, dragon types, per-player gold/KDA/CS/level/HP; `gameMetadata` has picks (championId), roles, player names, patch.
  - `.../details/<gameId>?startingTime=...&participantIds=1_2_3`: per-player items, wards, KP, damage share, runes, stats.
- `startingTime` must be a whole 10 s, no millis (`2026-01-15T10:00:30Z`). The window returns ~10 frames FROM that time.
- Without `startingTime` the window returns the FIRST frames of the game (all zero). That was the cause of the "stubbed" Worlds 2026 windows and the live "15 min, all 0" bug, and it pinned the game clock at ~1.5 min.
- App now: game start cached from the no-param call; live window at `now - 60 s` (backoff `now - 120 s`); minutes = latest frame minus game start (pauses included).
- Not in the feed: bans, live draft (picks show only once the game loads), winner (use getEventDetails gameWins).
- Validate: `node scripts/feed_probe.mjs` (last Worlds match), `--match <id>`, `--game <id>`, `--live` (lag check on a live game).
- GUESSES to confirm on the first live game (Jan 2027): 60 s lag value; pause handling in the clock.
