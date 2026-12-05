// Chimney Catch - 45 second gift catching game with a global leaderboard.
// Netlify Server entry point. Score rules are enforced here, not in the UI:
// scores must be possible in a 45 second game (hard cap plus a
// points-per-second cap), scores must be multiples of 5 (every award in the
// game is +10 or +25), names are sanitized and length limited, and one
// client cannot submit twice within 10 seconds.
import { randomBytes } from "node:crypto";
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
  if (process.env.CHIMNEY_STORE === "stale") return staleStore("chimney-catch");
  return blobsStore();
}

const STALE_READS = 3;
const staleStores = new Map<string, { visible: Map<string, string | null>; pending: Map<string, { value: string; readsLeft: number }> }>();

function staleStore(name: string): KVStore {
  let state = staleStores.get(name);
  if (!state) {
    state = { visible: new Map<string, string | null>(), pending: new Map<string, { value: string; readsLeft: number }>() };
    staleStores.set(name, state);
  }
  const { visible, pending } = state;
  return {
    get: async (key: string) => {
      const p = pending.get(key);
      if (p) {
        if (p.readsLeft > 0) {
          p.readsLeft--;
          return visible.get(key) ?? null;
        }
        visible.set(key, p.value);
        pending.delete(key);
        return p.value;
      }
      return visible.get(key) ?? null;
    },
    set: async (key: string, value: string) => {
      const p = pending.get(key);
      const effective = p ? p.value : (visible.get(key) ?? null);
      if (effective === value) return;
      pending.set(key, { value, readsLeft: STALE_READS });
    },
  };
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
  return parseBoard(await store.get("leaderboard"));
}

const VERIFY_ATTEMPTS = 8;
const VERIFY_BACKOFF_MS = [250, 250, 500, 500, 1000, 1000, 2000, 2000];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseBoard(raw: string | null): Entry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as Entry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Save one key and confirm the write is visible through a fresh read,
// retrying with an idempotent re-apply on stale reads. Before the first
// save, apply the write to the freshest state read, so a stale initial
// load cannot silently drop an update. Returns the confirmed stored value,
// "conflict" when the fresh state no longer allows the write, or null when
// the write cannot be confirmed (caller answers 503).
async function saveKeyVerified(
  store: KVStore,
  key: string,
  value: string,
  reapply: (freshRaw: string) => string | "already" | "conflict",
): Promise<string | "conflict" | null> {
  const fresh0 = await store.get(key);
  let current = value;
  if (fresh0 !== null) {
    const next = reapply(fresh0);
    if (next === "conflict") return "conflict";
    current = next === "already" ? fresh0 : next;
  }
  for (let attempt = 0; attempt < VERIFY_ATTEMPTS; attempt++) {
    await store.set(key, current);
    const seen = await store.get(key);
    if (seen === current) return seen;
    if (attempt === VERIFY_ATTEMPTS - 1) break;
    await sleep(VERIFY_BACKOFF_MS[Math.min(attempt, VERIFY_BACKOFF_MS.length - 1)]);
    const freshRaw = await store.get(key);
    if (freshRaw === null) continue;
    const next = reapply(freshRaw);
    if (next === "conflict") return "conflict";
    current = next === "already" ? freshRaw : next;
  }
  return null;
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
    const now = Date.now();
    const stamp = `${now}:${randomBytes(6).toString("base64url")}`;
    const lastRaw = await store.get(lastKey);
    if (lastRaw) {
      const lastAt = Number(lastRaw.split(":")[0]);
      if (Number.isFinite(lastAt) && now - lastAt < SUBMIT_COOLDOWN_MS) {
        return error("Please wait a few seconds before submitting again", 429);
      }
    }
    const cooldown = await saveKeyVerified(store, lastKey, stamp, (freshRaw) => {
      if (freshRaw === stamp) return "already";
      const lastAt = Number(freshRaw.split(":")[0]);
      if (Number.isFinite(lastAt) && now - lastAt < SUBMIT_COOLDOWN_MS) return "conflict";
      return stamp;
    });
    if (cooldown === "conflict") {
      return error("Please wait a few seconds before submitting again", 429);
    }
    if (cooldown === null) {
      return error("Storage is temporarily unavailable, please try again", 503);
    }

    const entry: Entry = { name, score, date: new Date().toISOString() };
    const board = await loadBoard(store);
    board.push(entry);
    board.sort((a, b) => b.score - a.score || a.date.localeCompare(b.date));
    const trimmed = board.slice(0, LEADERBOARD_SIZE);
    const boardRaw = await saveKeyVerified(store, "leaderboard", JSON.stringify(trimmed), (freshRaw) => {
      const freshBoard = parseBoard(freshRaw);
      if (freshBoard.some((e) => e.name === entry.name && e.score === entry.score && e.date === entry.date)) return "already";
      freshBoard.push(entry);
      freshBoard.sort((a, b) => b.score - a.score || a.date.localeCompare(b.date));
      return JSON.stringify(freshBoard.slice(0, LEADERBOARD_SIZE));
    });
    if (boardRaw === null || boardRaw === "conflict") {
      return error("Storage is temporarily unavailable, please try again", 503);
    }
    const confirmed = parseBoard(boardRaw);
    const rank = confirmed.findIndex((e) => e.name === entry.name && e.score === entry.score && e.date === entry.date) + 1;
    return json({ rank: rank === 0 ? null : rank, entries: confirmed }, 201);
  }

  return error("Not found", 404);
};
