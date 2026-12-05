# Chimney Catch test evidence

Test command: `npm test` (runs `tests/run-tests.mjs`).

The suite starts the real Netlify Server handler over real HTTP on localhost, using an in-memory store with the same interface as Netlify Blobs (`CHIMNEY_STORE=memory`), then serves `public/` over HTTP and checks the pages.

Result on 5 Dec 2026: **33 passed, 0 failed** (26 original checks plus 7 new stale-store checks).

## Stale-reading store simulation

Production Netlify Blobs reads can return stale values for seconds after a write. The old read-modify-write submit lost scores permanently when rapid requests overlapped: a valid 50 point submit returned 201, the next leaderboard GET returned an empty board, a rapid resubmit from the same client returned 201 instead of 429, and only the second score (55) survived.

The fix is verify-after-write with idempotent retry in the score submit (cooldown key and leaderboard key): each write is confirmed through a fresh read, retried up to 8 times with backoff, and re-applied onto the freshest state read so a stale initial load cannot drop an update. A write that cannot be confirmed answers 503 instead of silently losing the score.

`CHIMNEY_STORE=stale` selects a test store that keeps each changed write invisible for 3 reads before it converges (re-writing identical content does not re-arm the lag). Section 6 of the test suite replays the production scenario against it: first submit 201, leaderboard shows the 50 point score, rapid resubmit 429, second submit 201, both scores present, then 6 more rapid submits all 201 and all 8 scores present.

What was tested:

- Health endpoint answers 200; leaderboard starts empty.
- Invalid submits rejected (400): missing or blank name, name over 20 characters, score above the 2000 cap, score not a multiple of 5, negative score, duration under 3 seconds, duration over 46 seconds, missing duration, missing client id, and a score too high for the time played (500 points in 5 seconds).
- A valid submit returns 201 with rank 1, and the name is sanitized in the leaderboard.
- A duplicate rapid submit from the same client is rejected (429).
- A higher score from another client takes rank 1 and the board stays sorted descending.
- After 25 more submits, the leaderboard is capped at 20 entries, stays sorted descending, and the lowest kept score is 40.
- Static folder: `/`, `/app.js`, `/styles.css` all return HTTP 200, and the main page contains the Chimney Catch title and the game canvas.

Type check: `npx tsc --noEmit` passes with no errors.
