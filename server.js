const express = require("express"), http = require("http"), path = require("path"), crypto = require("crypto");
const { WebSocketServer } = require("ws");
const CARDS = require("./cards");
const app = express();
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (q, r) => r.send("ok"));
const server = http.createServer(app);
const wss = new WebSocketServer({ server });
const rooms = new Map();
const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const MAX_IDLE = 6 * 3600 * 1000, PASSES = 2;

const newCode = () => { let c; do { c = Array.from({ length: 5 }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join(""); } while (rooms.has(c)); return c; };
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const clean = (n, d) => String(n || "").replace(/[<>]/g, "").trim().slice(0, 20) || d;
const view = (r, i) => ({ type: "state", code: r.code, you: i, turn: r.turn, card: r.card, ended: r.ended,
  players: r.players.map((p, j) => ({ name: p.name, passes: p.passes, online: !!p.ws, host: j === 0 })) });
const push = r => { r.t = Date.now(); r.players.forEach((p, i) => send(p.ws, view(r, i))); };

function draw(r, type) {
  const pool = [];
  r.cats.forEach(k => CARDS[k][type].forEach(x => pool.push({ k, x })));
  let fresh = pool.filter(p => !r.used[type].has(p.x));
  if (!fresh.length) { r.used[type].clear(); fresh = pool; }
  const p = fresh[crypto.randomInt(fresh.length)];
  r.used[type].add(p.x);
  return { type, label: CARDS[p.k].label, text: p.x };
}

wss.on("connection", ws => {
  ws.alive = true;
  ws.on("pong", () => (ws.alive = true));
  ws.on("message", raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const err = message => send(ws, { type: "error", message });

    if (m.type === "create") {
      let cats = (Array.isArray(m.cats) ? m.cats : []).filter(k => CARDS[k]);
      if (!cats.length) cats = Object.keys(CARDS);
      const r = { code: newCode(), players: [], turn: 0, card: null, ended: false, cats, used: { t: new Set(), d: new Set() }, t: Date.now() };
      const p = { pid: crypto.randomUUID(), name: clean(m.name, "Player 1"), passes: PASSES, ws };
      r.players.push(p); rooms.set(r.code, r);
      ws.code = r.code; ws.idx = 0;
      send(ws, { type: "joined", code: r.code, pid: p.pid });
      return push(r);
    }
    if (m.type === "join") {
      const r = rooms.get(String(m.code || "").toUpperCase().trim());
      if (!r) return err("Game not found. Check the code.");
      if (r.players.length >= 2) return err("This game is already full.");
      const p = { pid: crypto.randomUUID(), name: clean(m.name, "Player 2"), passes: PASSES, ws };
      r.players.push(p); ws.code = r.code; ws.idx = 1;
      send(ws, { type: "joined", code: r.code, pid: p.pid });
      return push(r);
    }
    if (m.type === "rejoin") {
      const r = rooms.get(String(m.code || ""));
      const i = r ? r.players.findIndex(p => p.pid === m.pid) : -1;
      if (i < 0) return send(ws, { type: "gone" });
      r.players[i].ws = ws; ws.code = r.code; ws.idx = i;
      return push(r);
    }

    const r = rooms.get(ws.code), i = ws.idx;
    if (!r || r.ended) return;
    const mine = r.turn === i && r.players.length === 2;
    if (m.type === "draw" && mine && (m.kind === "t" || m.kind === "d") && (!r.card || r.card.pass)) { r.card = draw(r, m.kind); push(r); }
    else if (m.type === "pass" && mine && r.card && !r.card.pass && r.players[i].passes > 0) { r.players[i].passes--; r.card = { pass: true }; push(r); }
    else if (m.type === "next" && mine && r.card) { r.turn = 1 - r.turn; r.card = null; push(r); }
    else if (m.type === "end" && i === 0) { r.ended = true; push(r); rooms.delete(r.code); }
  });
  ws.on("close", () => {
    const r = rooms.get(ws.code);
    if (r && r.players[ws.idx] && r.players[ws.idx].ws === ws) { r.players[ws.idx].ws = null; push(r); }
  });
});

setInterval(() => {
  wss.clients.forEach(ws => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); });
  rooms.forEach((r, c) => { if (Date.now() - r.t > MAX_IDLE) rooms.delete(c); });
}, 30000);

server.listen(process.env.PORT || 3000, () => console.log("Running"));
