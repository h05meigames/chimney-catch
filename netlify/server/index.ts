// Chimney Catch - 45 second gift catching game with a global leaderboard.
// Netlify Server entry point. Score rules are enforced here, not in the UI:
// scores must be possible in a 45 second game (hard cap plus a
// points-per-second cap), scores must be multiples of 5 (every award in the
// game is +10 or +25), names are sanitized and length limited, and one
// client cannot submit twice within 10 seconds.
import { getStore } from "@netlify/blobs";
import type { Context, Config } from "@netlify/server";

export const config: Config = { path: "/api/*" };

// Game design: 45 seconds, a gift spawns about every 350 to 900 ms, so at
// most about 128 gifts can appear. Good gifts are worth 10, golden gifts 25.
// 2000 points is far above any honest run; anything above it is impossible.
const MAX_SCORE = 2000;
const MAX_POINTS_PER_SECOND = 60;
const MIN_DURATION_MS = 3000;
const MAX_DURATION_MS = 46000;
const MAX_NAME = 20;
const MAX_CLIENT_ID = 64;
const SUBMIT_COOLDOWN_MS = 10000;
const LEADERBOARD_SIZE = 20;

interface Entry {
  name: string;
  score: number;
  date: string;
}

// ---------------------------------------------------------------------------
// Storage. Production uses Netlify Blobs. When CHIMNEY_STORE=memory (local
// tests only) an in-memory store with the same interface is used instead.
// ---------------------------------------------------------------------------
interface KVStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

const memoryStores = new Map<string, Map<string, string>>();

function memoryStore(name: string): KVStore {
  let bucket = memoryStores.get(name);
  if (!bucket) {
    bucket = new Map<string, string>();
    memoryStores.set(name, bucket);
  }
  return {
    get: async (key: string) => bucket.get(key) ?? null,
    set: async (key: string, value: string) => {
      bucket.set(key, value);
    },
  };
}

function blobsStore(): KVStore {
  const store = getStore("chimney-catch");
  return {
    get: (key: string) => store.get(key, { type: "text" }),
    set: async (key: string, value: string) => {
      await store.set(key, value);
    },
  };
}

function dataStore(): KVStore {
  if (process.env.CHIMNEY_STORE === "memory") return memoryStore("chimney-catch");
  return blobsStore();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

function error(message: string, status: number): Response {
  return json({ error: message }, status);
}

// Strip control characters and angle brackets, collapse whitespace, trim,
// and enforce a max length. Returns null when the result is empty or invalid.
function clean(input: unknown, max: number): string | null {
  if (typeof input !== "string") return null;
  const s = input
    .replace(/[<>]/g, "")
    .replace(/[\x00-\x1F\x7F]/g, "")
    .trim()
    .replace(/\s+/g, " ");
  if (s.length === 0 || s.length > max) return null;
  return s;
}

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

async function loadBoard(store: KVStore): Promise<Entry[]> {
  const raw = await store.get("leaderboard");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as Entry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------
export default async (req: Request, _context: Context): Promise<Response> => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = dataStore();

  if (path === "/api/health" && req.method === "GET") {
    return json({ ok: true, app: "chimney-catch" });
  }

  // GET /api/leaderboard - top 20 scores, newest first on ties.
  if (path === "/api/leaderboard" && req.method === "GET") {
    const board = await loadBoard(store);
    return json({ entries: board });
  }

  // POST /api/scores - submit a finished game score.
  if (path === "/api/scores" && req.method === "POST") {
    const body = await readBody(req);
    if (!body) return error("Invalid JSON body", 400);

    const name = clean(body.name, MAX_NAME);
    if (name === null) {
      return error("Display name is required (1 to 20 characters)", 400);
    }

    const score = body.score;
    if (typeof score !== "number" || !Number.isInteger(score)) {
      return error("Score must be a whole number", 400);
    }
    if (score < 0 || score > MAX_SCORE) {
      return error(`Score must be between 0 and ${MAX_SCORE}`, 400);
    }
    if (score % 5 !== 0) {
      return error("Score is not possible in this game", 400);
    }

    const durationMs = body.durationMs;
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs)) {
      return error("Game duration is required", 400);
    }
    if (durationMs < MIN_DURATION_MS || durationMs > MAX_DURATION_MS) {
      return error("Game duration is not possible for a 45 second game", 400);
    }
    const pointsPerSecond = score / (durationMs / 1000);
    if (pointsPerSecond > MAX_POINTS_PER_SECOND) {
      return error("Score is too high for the time played", 400);
    }

    const clientId = clean(body.clientId, MAX_CLIENT_ID);
    if (clientId === null || !/^[A-Za-z0-9_-]+$/.test(clientId)) {
      return error("Client id is required", 400);
    }

    const lastKey = `submit:${clientId}`;
    const lastRaw = await store.get(lastKey);
    const now = Date.now();
    if (lastRaw) {
      const lastAt = Number(lastRaw);
      if (Number.isFinite(lastAt) && now - lastAt < SUBMIT_COOLDOWN_MS) {
        return error("Please wait a few seconds before submitting again", 429);
      }
    }
    await store.set(lastKey, String(now));

    const board = await loadBoard(store);
    const entry: Entry = { name, score, date: new Date().toISOString() };
    board.push(entry);
    board.sort((a, b) => b.score - a.score || a.date.localeCompare(b.date));
    const trimmed = board.slice(0, LEADERBOARD_SIZE);
    await store.set("leaderboard", JSON.stringify(trimmed));
    const rank = trimmed.indexOf(entry) + 1;
    return json({ rank: rank === 0 ? null : rank, entries: trimmed }, 201);
  }

  return error("Not found", 404);
};
