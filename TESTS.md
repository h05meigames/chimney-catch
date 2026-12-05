# Chimney Catch test evidence

Test command: `npm test` (runs `tests/run-tests.mjs`).

The suite starts the real Netlify Server handler over real HTTP on localhost, using an in-memory store with the same interface as Netlify Blobs (`CHIMNEY_STORE=memory`), then serves `public/` over HTTP and checks the pages.

Result on 5 Dec 2026: **26 passed, 0 failed**.

What was tested:

- Health endpoint answers 200; leaderboard starts empty.
- Invalid submits rejected (400): missing or blank name, name over 20 characters, score above the 2000 cap, score not a multiple of 5, negative score, duration under 3 seconds, duration over 46 seconds, missing duration, missing client id, and a score too high for the time played (500 points in 5 seconds).
- A valid submit returns 201 with rank 1, and the name is sanitized in the leaderboard.
- A duplicate rapid submit from the same client is rejected (429).
- A higher score from another client takes rank 1 and the board stays sorted descending.
- After 25 more submits, the leaderboard is capped at 20 entries, stays sorted descending, and the lowest kept score is 40.
- Static folder: `/`, `/app.js`, `/styles.css` all return HTTP 200, and the main page contains the Chimney Catch title and the game canvas.

Type check: `npx tsc --noEmit` passes with no errors.
