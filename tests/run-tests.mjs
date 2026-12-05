// Chimney Catch local end-to-end tests.
// Runs the real Netlify Server handler over real HTTP (localhost) with an
// in-memory Blobs stand-in (CHIMNEY_STORE=memory), then serves the static
// folder and checks the main page answers HTTP 200.
// Usage: npm test
import http from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";

process.env.CHIMNEY_STORE = "memory";

const handler = (await import("../netlify/server/index.ts")).default;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0;
let failed = 0;

function check(name, cond) {
  if (cond) {
    passed++;
    console.log("PASS " + name);
  } else {
    failed++;
    console.log("FAIL " + name);
  }
}

function apiServer() {
  return http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = `http://localhost${req.url}`;
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v !== undefined) headers[k] = v;
    }
    const request = new Request(url, {
      method: req.method,
      headers,
      body: body.length > 0 ? body : undefined,
    });
    const response = await handler(request, {});
    const buf = Buffer.from(await response.arrayBuffer());
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    res.end(buf);
  });
}

function staticServer() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  return http.createServer(async (req, res) => {
    const path = req.url === "/" ? "/index.html" : req.url.split("?")[0];
    const file = join(root, "public", path);
    if (!existsSync(file)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream" });
    res.end(await readFile(file));
  });
}

async function call(base, path, options = {}) {
  const res = await fetch(base + path, options);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function submit(base, body) {
  return call(base, "/api/scores", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const api = apiServer();
await new Promise((r) => api.listen(0, r));
const apiBase = `http://localhost:${api.address().port}`;

// 1. Health + empty leaderboard
{
  const h = await call(apiBase, "/api/health");
  check("health 200", h.status === 200 && h.data.ok === true);
  const b = await call(apiBase, "/api/leaderboard");
  check("leaderboard starts empty", b.status === 200 && Array.isArray(b.data.entries) && b.data.entries.length === 0);
}

// 2. Invalid submits are rejected
{
  const cases = [
    ["missing name", { score: 100, clientId: "c1", durationMs: 45000 }],
    ["blank name", { name: "  ", score: 100, clientId: "c1", durationMs: 45000 }],
    ["name too long", { name: "x".repeat(21), score: 100, clientId: "c1", durationMs: 45000 }],
    ["score above cap", { name: "Amy", score: 2005, clientId: "c1", durationMs: 45000 }],
    ["score not multiple of 5", { name: "Amy", score: 107, clientId: "c1", durationMs: 45000 }],
    ["negative score", { name: "Amy", score: -5, clientId: "c1", durationMs: 45000 }],
    ["duration too short", { name: "Amy", score: 100, clientId: "c1", durationMs: 1000 }],
    ["duration too long", { name: "Amy", score: 100, clientId: "c1", durationMs: 50000 }],
    ["missing duration", { name: "Amy", score: 100, clientId: "c1" }],
    ["missing client id", { name: "Amy", score: 100, durationMs: 45000 }],
    ["points per second too high", { name: "Amy", score: 500, clientId: "c1", durationMs: 5000 }],
  ];
  for (const [label, body] of cases) {
    const r = await submit(apiBase, body);
    check("reject: " + label, r.status === 400);
  }
}

// 3. Valid submit lands on the leaderboard, name sanitized
{
  const r = await submit(apiBase, { name: "Amy <b>", score: 120, clientId: "player-amy", durationMs: 45000 });
  check("valid submit 201, rank 1", r.status === 201 && r.data.rank === 1);
  check("name sanitized in leaderboard", r.data.entries[0].name === "Amy b");
  const again = await submit(apiBase, { name: "Amy", score: 100, clientId: "player-amy", durationMs: 45000 });
  check("duplicate rapid submit 429", again.status === 429);
}

// 4. Higher score from another client takes rank 1
{
  const r = await submit(apiBase, { name: "Ben", score: 250, clientId: "player-ben", durationMs: 44000 });
  check("higher score rank 1", r.status === 201 && r.data.rank === 1);
  check("board sorted desc", r.data.entries[0].score === 250 && r.data.entries[1].score === 120);
}

// 5. Leaderboard caps at 20, sorted desc
{
  for (let i = 0; i < 25; i++) {
    await submit(apiBase, {
      name: "P" + i,
      score: 5 * (i + 1),
      clientId: "bulk-" + i,
      durationMs: 45000,
    });
  }
  const b = await call(apiBase, "/api/leaderboard");
  check("leaderboard capped at 20", b.data.entries.length === 20);
  let sorted = true;
  for (let i = 1; i < b.data.entries.length; i++) {
    if (b.data.entries[i].score > b.data.entries[i - 1].score) sorted = false;
  }
  check("leaderboard stays sorted desc", sorted);
  check("lowest kept score is 40", b.data.entries[19].score === 40);
}

// 6. Stale-reading store: the live bug. Replay the production scenario.
process.env.CHIMNEY_STORE = "stale";
{
  const first = await submit(apiBase, { name: "Test", score: 50, clientId: "stale-1", durationMs: 45000 });
  check("stale: first submit 201", first.status === 201);
  const b1 = await call(apiBase, "/api/leaderboard");
  check("stale: leaderboard shows the 50 point score", b1.status === 200 && b1.data.entries.some((e) => e.name === "Test" && e.score === 50));
  const again = await submit(apiBase, { name: "Test", score: 50, clientId: "stale-1", durationMs: 45000 });
  check("stale: rapid resubmit 429", again.status === 429);
  const second = await submit(apiBase, { name: "Second", score: 55, clientId: "stale-2", durationMs: 45000 });
  check("stale: second submit 201", second.status === 201);
  const b2 = await call(apiBase, "/api/leaderboard");
  check("stale: leaderboard holds both scores", b2.status === 200 && b2.data.entries.some((e) => e.score === 50) && b2.data.entries.some((e) => e.score === 55));
  const more = [];
  for (let i = 0; i < 6; i++) {
    more.push(await submit(apiBase, { name: "S" + i, score: 5 * (i + 1), clientId: "stale-bulk-" + i, durationMs: 45000 }));
  }
  check("stale: 6 rapid submits all 201", more.every((r) => r.status === 201));
  const b3 = await call(apiBase, "/api/leaderboard");
  check("stale: all 8 scores present", b3.status === 200 && b3.data.entries.length === 8);
}
process.env.CHIMNEY_STORE = "memory";

api.close();

// 7. Static folder serves the main page
const web = staticServer();
await new Promise((r) => web.listen(0, r));
const webBase = `http://localhost:${web.address().port}`;
{
  const res = await fetch(webBase + "/");
  const text = await res.text();
  check("static / returns 200", res.status === 200);
  check("static / contains Chimney Catch title", text.includes("Chimney Catch"));
  check("static / contains canvas", text.includes('<canvas id="game"'));
  const js = await fetch(webBase + "/app.js");
  check("static /app.js returns 200", js.status === 200);
  const css = await fetch(webBase + "/styles.css");
  check("static /styles.css returns 200", css.status === 200);
}
web.close();

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
