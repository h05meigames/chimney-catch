// Chimney Catch game. Gifts fall, the player catches them with the chimney
// basket at the bottom. Good gift +10, golden gift +25, coal costs a life.
// 45 seconds, 3 lives. Scores are submitted to the server, which validates
// them; this page never trusts its own score display for the leaderboard.
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const scoreEl = document.getElementById("score");
const timerEl = document.getElementById("timer");
const livesEl = document.getElementById("lives");
const btnStart = document.getElementById("btn-start");
const gameOverBox = document.getElementById("game-over");
const finalScoreEl = document.getElementById("final-score");
const messageEl = document.getElementById("message");
const submitMessageEl = document.getElementById("submit-message");
const boardEl = document.getElementById("leaderboard");
const boardMessageEl = document.getElementById("board-message");

const GAME_SECONDS = 45;
const CATCHER_W = 84;
const CATCHER_H = 26;
const GIFT_SIZE = 34;

let running = false;
let score = 0;
let lives = 3;
let timeLeft = GAME_SECONDS;
let items = [];
let catcherX = (canvas.width - CATCHER_W) / 2;
let lastTick = 0;
let elapsedMs = 0;
let spawnIn = 0;
let startedAt = 0;
let rafId = 0;

function clientId() {
  let id = localStorage.getItem("chimney-client-id");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("chimney-client-id", id);
  }
  return id;
}

function showMessage(text, isError) {
  messageEl.textContent = text;
  messageEl.style.color = isError ? "#b91c1c" : "#166534";
}

function drawBackground() {
  ctx.fillStyle = "#1e293b";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#f8fafc";
  for (let i = 0; i < 40; i++) {
    const x = (i * 97) % canvas.width;
    const y = (i * 53) % canvas.height;
    ctx.fillRect(x, y, 2, 2);
  }
}

function drawCatcher() {
  const y = canvas.height - CATCHER_H - 8;
  ctx.fillStyle = "#7c2d12";
  ctx.fillRect(catcherX, y, CATCHER_W, CATCHER_H);
  ctx.fillStyle = "#451a03";
  ctx.fillRect(catcherX + 6, y - 12, CATCHER_W - 12, 12);
  ctx.fillStyle = "#fbbf24";
  ctx.fillRect(catcherX + 10, y + 8, CATCHER_W - 20, 4);
}

function drawItem(it) {
  if (it.kind === "coal") {
    ctx.fillStyle = "#111827";
    ctx.beginPath();
    ctx.arc(it.x + GIFT_SIZE / 2, it.y + GIFT_SIZE / 2, GIFT_SIZE / 2 - 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#374151";
    ctx.beginPath();
    ctx.arc(it.x + 12, it.y + 12, 5, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const colors = ["#dc2626", "#16a34a", "#2563eb", "#9333ea"];
  ctx.fillStyle = it.kind === "golden" ? "#f59e0b" : colors[it.color];
  ctx.fillRect(it.x, it.y, GIFT_SIZE, GIFT_SIZE);
  ctx.fillStyle = "#fde68a";
  ctx.fillRect(it.x + GIFT_SIZE / 2 - 3, it.y, 6, GIFT_SIZE);
  ctx.fillRect(it.x, it.y + GIFT_SIZE / 2 - 3, GIFT_SIZE, 6);
  if (it.kind === "golden") {
    ctx.fillStyle = "#fff7cc";
    ctx.font = "bold 16px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("+25", it.x + GIFT_SIZE / 2, it.y - 6);
  }
}

function draw() {
  drawBackground();
  for (const it of items) drawItem(it);
  drawCatcher();
}

function spawnItem() {
  const roll = Math.random();
  const kind = roll < 0.12 ? "golden" : roll < 0.30 ? "coal" : "good";
  items.push({
    kind,
    color: Math.floor(Math.random() * 4),
    x: 8 + Math.random() * (canvas.width - GIFT_SIZE - 16),
    y: -GIFT_SIZE,
    speed: 2.2 + Math.random() * 1.2 + (1 - timeLeft / GAME_SECONDS) * 2.4,
  });
}

function tick(now) {
  if (!running) return;
  const dt = Math.min(50, now - lastTick);
  lastTick = now;
  elapsedMs = now - startedAt;
  timeLeft = Math.max(0, GAME_SECONDS - Math.floor(elapsedMs / 1000));
  timerEl.textContent = String(timeLeft);

  spawnIn -= dt;
  const interval = 900 - (1 - timeLeft / GAME_SECONDS) * 550;
  if (spawnIn <= 0) {
    spawnItem();
    spawnIn = interval;
  }

  const catcherY = canvas.height - CATCHER_H - 8;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    it.y += it.speed * (dt / 16.7);
    const caught =
      it.y + GIFT_SIZE >= catcherY - 12 &&
      it.y <= catcherY + CATCHER_H &&
      it.x + GIFT_SIZE >= catcherX &&
      it.x <= catcherX + CATCHER_W;
    if (caught) {
      if (it.kind === "coal") {
        lives -= 1;
        livesEl.textContent = String(lives);
      } else if (it.kind === "golden") {
        score += 25;
      } else {
        score += 10;
      }
      scoreEl.textContent = String(score);
      items.splice(i, 1);
      continue;
    }
    if (it.y > canvas.height) items.splice(i, 1);
  }

  draw();
  if (lives <= 0 || timeLeft <= 0) {
    endGame();
    return;
  }
  rafId = requestAnimationFrame(tick);
}

function startGame() {
  score = 0;
  lives = 3;
  timeLeft = GAME_SECONDS;
  items = [];
  elapsedMs = 0;
  spawnIn = 400;
  scoreEl.textContent = "0";
  livesEl.textContent = "3";
  timerEl.textContent = String(GAME_SECONDS);
  gameOverBox.hidden = true;
  submitMessageEl.textContent = "";
  btnStart.disabled = true;
  running = true;
  startedAt = performance.now();
  lastTick = startedAt;
  drawBackground();
  drawCatcher();
  rafId = requestAnimationFrame(tick);
}

function endGame() {
  running = false;
  cancelAnimationFrame(rafId);
  btnStart.disabled = false;
  finalScoreEl.textContent = String(score);
  gameOverBox.hidden = false;
}

btnStart.addEventListener("click", startGame);
document.getElementById("btn-again").addEventListener("click", startGame);

function moveCatcher(clientX) {
  const rect = canvas.getBoundingClientRect();
  const scale = canvas.width / rect.width;
  const x = (clientX - rect.left) * scale;
  catcherX = Math.max(0, Math.min(canvas.width - CATCHER_W, x - CATCHER_W / 2));
}

canvas.addEventListener("mousemove", (e) => moveCatcher(e.clientX));
canvas.addEventListener("touchmove", (e) => {
  e.preventDefault();
  moveCatcher(e.touches[0].clientX);
}, { passive: false });
window.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") catcherX = Math.max(0, catcherX - 24);
  if (e.key === "ArrowRight") catcherX = Math.min(canvas.width - CATCHER_W, catcherX + 24);
});

document.getElementById("form-score").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("player-name").value;
  const durationMs = Math.round(elapsedMs);
  try {
    const res = await fetch("/api/scores", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, score, clientId: clientId(), durationMs }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ("Submit failed: " + res.status));
    submitMessageEl.textContent =
      data.rank ? "Score saved! You are rank #" + data.rank + " on the leaderboard." : "Score saved!";
    loadBoard();
  } catch (err) {
    submitMessageEl.textContent = err.message;
  }
});

async function loadBoard() {
  try {
    const res = await fetch("/api/leaderboard");
    const data = await res.json();
    boardEl.textContent = "";
    if (!data.entries || data.entries.length === 0) {
      const li = document.createElement("li");
      li.textContent = "No scores yet. Be the first to play!";
      boardEl.appendChild(li);
      return;
    }
    for (const entry of data.entries) {
      const li = document.createElement("li");
      li.textContent = entry.name + " ";
      const strong = document.createElement("strong");
      strong.textContent = String(entry.score);
      li.appendChild(strong);
      boardEl.appendChild(li);
    }
  } catch (err) {
    boardMessageEl.textContent = "Could not load the leaderboard.";
  }
}

drawBackground();
drawCatcher();
loadBoard();
