# Chimney Catch

A 45 second browser canvas game: gifts fall from the top, catch the good ones for points, avoid the coal. Built for Netlify Unwrapped, Track 1, theme Games.

## How it works

1. Press Start. You have 45 seconds and 3 lives.
2. Move the chimney basket with your mouse, touch, or arrow keys.
3. Good gift: +10 points. Golden gift: +25 points. Coal: lose a life.
4. When the game ends, enter a display name and submit your score to the global leaderboard (top 20).

## Tech

- **Netlify Server** (`netlify/server/index.ts`) is the backend. It exports a handler with the `(req, context) => Response` signature and handles every API route under `/api/*`: leaderboard reads and score submits.
- **Netlify Blobs** (`getStore("chimney-catch")`) persists the leaderboard and per-client submit timestamps. No setup needed.
- The frontend is static HTML, CSS, and JS in `public/`, published as-is. `netlify.toml` sets the publish folder and `NODE_VERSION = "24"`.

## Rules enforced server side

- Scores must be possible in a 45 second game: hard cap of 2000 points, plus a cap of 60 points per second for the reported game duration.
- Scores must be multiples of 5 (every award in the game is +10 or +25).
- Game duration must be between 3 and 46 seconds.
- One client cannot submit twice within 10 seconds.
- Display names are sanitized and limited to 20 characters. The leaderboard keeps the top 20 scores.

## Local development

```sh
npm install
npm run typecheck   # tsc --noEmit
npm test            # end-to-end tests over real HTTP, in-memory Blobs stand-in
```

See `TESTS.md` for the test evidence.
