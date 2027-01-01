#!/usr/bin/env node
// Local verification for xingwan-mesh. Starts the node agent on an ephemeral
// port, exercises the Worker hub in-process with mocked upstreams, and checks
// the portal HTML.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
function check(name, cond, detail = "") {
  console.log((cond ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : ""));
  if (!cond) failures++;
}

// ---------- node agent ----------
async function freePort() {
  const net = await import("node:net");
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

async function testNode() {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(root, "node-agent/server.js")], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", NODE_NAME: "verify-node", NODE_REGION: "local", HUB_URL: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("node agent did not start")), 8000);
      child.stdout.on("data", (d) => { if (String(d).includes("listening")) { clearTimeout(t); resolve(); } });
      child.on("exit", (c) => { clearTimeout(t); reject(new Error("node agent exited " + c)); });
    });
    const base = "http://127.0.0.1:" + port;
    const h = await fetch(base + "/health");
    const hb = await h.json();
    check("node-agent GET /health status 200", h.status === 200);
    check("node-agent /health fields", hb.node === "verify-node" && hb.region === "local" && typeof hb.uptimeSec === "number" && hb.memory && typeof hb.memory.rssMb === "number" && hb.timestamp, JSON.stringify({ node: hb.node, rssMb: hb.memory?.rssMb }));
    const r = await fetch(base + "/");
    const rb = await r.json();
    check("node-agent GET / identity", r.status === 200 && rb.identity.includes("xingwan-mesh"));
    const nf = await fetch(base + "/nope");
    check("node-agent 404", nf.status === 404);
    const post = await fetch(base + "/health", { method: "POST" });
    check("node-agent rejects POST", post.status === 405);
  } finally {
    child.kill("SIGTERM");
    await new Promise((res) => { child.on("exit", res); setTimeout(res, 4000); });
    check("node-agent stopped", child.exitCode !== null || child.signalCode !== null);
  }
}

// ---------- worker hub ----------
async function testWorker() {
  const mod = await import(path.join(root, "worker/src/index.js"));
  const hub = mod.default;
  check("worker exports default.fetch", typeof hub.fetch === "function");

  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const u = String(url);
    if (u.includes("generativelanguage")) {
      if (init.headers["x-goog-api-key"] === "bad") return new Response("{}", { status: 429 });
      return Response.json({ candidates: [{ content: { parts: [{ text: "你好，我是星晚（Gemini）" }] } }] });
    }
    if (u.includes("api.groq.com")) return Response.json({ model: "llama-3.3-70b-versatile", choices: [{ message: { content: "hello from groq" } }] });
    if (u.includes("openrouter.ai")) return Response.json({ choices: [{ message: { content: "hello from openrouter" } }] });
    if (u.includes("api.cohere.com")) return Response.json({ message: { role: "assistant", content: [{ type: "text", text: "hello from cohere" }] } });
    if (u.includes("slow.example")) {
      return new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    }
    if (u.includes("down.example")) throw new TypeError("fetch failed");
    if (u.includes("err500.example")) return new Response("x", { status: 503 });
    return new Response("ok", { status: 200 });
  };

  const req = (p, init) => new Request("https://hub.example" + p, init);
  const run = (p, init, env) => mod.handleRequest(req(p, init), env || {}, mockFetch);

  let res = await run("/api/health");
  let body = await res.json();
  check("GET /api/health", res.status === 200 && body.ok && body.identity.includes("星晚") && body.version);
  check("CORS on /api/health", res.headers.get("access-control-allow-origin") === "*");
  check("health does not leak key values", !JSON.stringify(body).includes("secret"));

  res = await run("/api/health", { method: "OPTIONS" });
  check("OPTIONS preflight", res.status === 204 && res.headers.get("access-control-allow-methods")?.includes("POST"));

  res = await run("/api/mesh", {}, { MESH_NODES: JSON.stringify([
    { id: "a", name: "A", url: "https://ok.example/" },
    { id: "b", name: "B", url: "https://down.example/" },
    { id: "c", name: "C", url: "https://err500.example/" },
  ]) });
  body = await res.json();
  const st = Object.fromEntries(body.nodes.map((n) => [n.id, n.status]));
  check("GET /api/mesh probes", res.status === 200 && st.a === "up" && st.b === "down" && st.c === "down", JSON.stringify(st));
  check("mesh latency recorded", body.nodes.every((n) => typeof n.latencyMs === "number"));
  check("CORS on /api/mesh", res.headers.get("access-control-allow-origin") === "*");

  res = await run("/api/mesh");
  body = await res.json();
  check("mesh default inventory", body.nodes.length === 10 && body.nodes.some((n) => n.name.includes("xingwan.dpdns.org")), body.nodes.length + " nodes");

  // chat: no keys
  res = await run("/api/chat", { method: "POST", body: JSON.stringify({ message: "hi" }), headers: { "content-type": "application/json" } });
  body = await res.json();
  check("chat without keys returns clean status", res.status === 503 && body.ok === false && body.provider === null && /尚未绑定/.test(body.reply) && body.attempts.every((a) => a.status === "skipped"));
  check("CORS on /api/chat", res.headers.get("access-control-allow-origin") === "*");

  // chat: gemini ok
  res = await run("/api/chat", { method: "POST", body: JSON.stringify({ message: "hi" }) }, { GEMINI_API_KEY: "secret-g" });
  body = await res.json();
  check("chat routes to gemini", body.ok && body.provider === "gemini" && body.reply.includes("Gemini"));
  check("chat response hides key", !JSON.stringify(body).includes("secret-g"));

  // chat: gemini fails -> groq
  res = await run("/api/chat", { method: "POST", body: JSON.stringify({ message: "hi" }) }, { GEMINI_API_KEY: "bad", GROQ_API_KEY: "secret-q" });
  body = await res.json();
  check("chat falls back gemini -> groq", body.ok && body.provider === "groq" && body.attempts[0].status === "failed", JSON.stringify(body.attempts));

  // chat: only openrouter
  res = await run("/api/chat", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }) }, { OPENROUTER_API_KEY: "secret-o" });
  body = await res.json();
  check("chat falls back to openrouter", body.ok && body.provider === "openrouter");

  // chat: cohere
  res = await run("/api/chat", { method: "POST", body: JSON.stringify({ message: "hi" }) }, { COHERE_API_KEY: "secret-c" });
  body = await res.json();
  check("chat routes to cohere", body.ok && body.provider === "cohere" && body.reply.includes("cohere"));

  // chat: workers AI
  const AI = { run: async () => ({ response: "hello from workers ai" }) };
  res = await run("/api/chat", { method: "POST", body: JSON.stringify({ message: "hi" }) }, { AI });
  body = await res.json();
  check("chat falls back to Workers AI", body.ok && body.provider === "workers-ai");

  res = await run("/api/chat", { method: "POST", body: "not json" });
  check("chat invalid JSON -> 400", res.status === 400);
  res = await run("/api/chat", { method: "POST", body: JSON.stringify({}) });
  check("chat empty message -> 400", res.status === 400);
  res = await run("/api/chat");
  check("GET /api/chat -> 405", res.status === 405);

  res = await run("/api/logs");
  body = await res.json();
  check("GET /api/logs day 1", res.status === 200 && body.entries[0].day === 1 && body.entries[0].date === "2027-01-01" && body.entries[0].events.length >= 5);
  check("CORS on /api/logs", res.headers.get("access-control-allow-origin") === "*");

  res = await run("/api/unknown");
  check("unknown route 404", res.status === 404);

  // Pages function adapter
  const fn = await import(path.join(root, "site/functions/api/[[path]].js"));
  res = await fn.onRequest({ request: req("/api/logs"), env: {} });
  check("Pages Function adapter serves /api/logs", res.status === 200);

  res = await run("/api/atlas");
  body = await res.json();
  check("GET /api/atlas returns entries", res.status === 200 && Array.isArray(body.entries) && body.entries.length >= 41 && body.summary && body.summary.total === body.entries.length, "entries=" + body.entries?.length);


  // KV stats & heartbeat tests
  res = await run("/api/stats");
  body = await res.json();
  check("GET /api/stats without KV", res.status === 200 && body.ok && body.kvBound === false && body.counters.chatRequests === 0);

  const kvStore = new Map();
  const mockKv = {
    get: async (k, type) => {
      const v = kvStore.get(k);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    put: async (k, v) => { kvStore.set(k, String(v)); },
  };
  res = await run("/api/health", {}, { MESH_KV: mockKv });
  body = await res.json();
  check("GET /api/health reports storage.kv=true", body.storage && body.storage.kv === true);

  res = await run("/api/heartbeat", { method: "POST", body: JSON.stringify({ nodeId: "bad id!" }) }, { MESH_KV: mockKv });
  check("POST /api/heartbeat rejects invalid nodeId", res.status === 400);

  res = await run("/api/heartbeat", { method: "POST", body: JSON.stringify({ nodeId: "wasmer-01", runtime: "v24.13.2", memoryMb: 4.7, uptimeSec: 120 }) }, { MESH_KV: mockKv });
  body = await res.json();
  check("POST /api/heartbeat stores in KV", res.status === 200 && body.ok && body.kvBound === true && body.heartbeat.nodeId === "wasmer-01");

  await run("/api/chat", { method: "POST", body: JSON.stringify({ message: "hi" }) }, { GEMINI_API_KEY: "secret-g", MESH_KV: mockKv });
  await run("/api/mesh", {}, { MESH_NODES: JSON.stringify([{ id: "a", name: "A", url: "https://ok.example/" }]), MESH_KV: mockKv });
  res = await run("/api/stats", {}, { MESH_KV: mockKv });
  body = await res.json();
  check("GET /api/stats reflects persisted KV counters & meshHistory",
    res.status === 200 && body.kvBound === true && body.counters.heartbeats === 1 && body.counters.chatRequests === 1 && body.counters.chatSuccess === 1 && body.counters.byProvider.gemini === 1 && body.counters.meshProbes === 1 && body.heartbeats["wasmer-01"]?.memoryMb === 4.7 && Array.isArray(body.meshHistory) && body.meshHistory.length === 1 && body.meshHistory[0].reachable === 1,
    JSON.stringify(body.counters));

  res = await run("/api/atlas?category=llm");
  body = await res.json();
  check("GET /api/atlas?category=llm filters", res.status === 200 && body.entries.length > 0 && body.entries.every((e) => e.category === "llm"), "llm=" + body.entries?.length);

  res = await mod.handleRequest(
    req("/api/chat", { method: "POST", body: JSON.stringify({ message: "hi", provider: "gemini", strict: true }) }),
    { GEMINI_API_KEY: "test-g", GROQ_API_KEY: "test-q" },
    async (u) => {
      if (String(u).includes("generativelanguage")) return new Response("fail", { status: 500 });
      return new Response(JSON.stringify({ choices: [{ message: { content: "should not fallback" } }] }), { status: 200 });
    },
  );
  body = await res.json();
  check("POST /api/chat strict=true disables fallback", res.status === 503 && body.ok === false && body.attempts.length === 1 && body.attempts[0].provider === "gemini", JSON.stringify(body.attempts));

  // D1 Arena leaderboard & vote tests (in-memory mock D1)
  const d1Rows = [];
  const beaconRows = [];
  const mockD1 = {
    prepare(sql) {
      return {
        _args: [],
        bind(...args) { this._args = args; return this; },
        async run() {
          if (/INSERT INTO arena_votes/i.test(sql)) {
            const [provider, model, latency_ms, prompt_len, created_at] = this._args;
            d1Rows.push({ id: d1Rows.length + 1, provider, model, latency_ms, prompt_len, created_at });
          }
          if (/INSERT INTO beacons/i.test(sql)) {
            const [author, tag, message, edge_colo, created_at] = this._args;
            beaconRows.push({ id: beaconRows.length + 1, author, tag, message, edge_colo, created_at });
          }
          return { success: true };
        },
        async first() {
          if (/COUNT\(\*\) AS total FROM beacons/i.test(sql)) {
            const list = /WHERE tag = \?/i.test(sql) ? beaconRows.filter((r) => r.tag === this._args[0]) : beaconRows;
            return { total: list.length };
          }
          return null;
        },
        async all() {
          if (/GROUP BY provider/i.test(sql)) {
            const map = new Map();
            for (const r of d1Rows) {
              const cur = map.get(r.provider) || { provider: r.provider, votes: 0, sumLat: 0, cntLat: 0, last_voted_at: r.created_at };
              cur.votes++;
              if (r.latency_ms != null) { cur.sumLat += r.latency_ms; cur.cntLat++; }
              if (r.created_at > cur.last_voted_at) cur.last_voted_at = r.created_at;
              map.set(r.provider, cur);
            }
            return {
              results: [...map.values()].map((c) => ({
                provider: c.provider,
                votes: c.votes,
                avg_latency_ms: c.cntLat ? Math.round(c.sumLat / c.cntLat) : null,
                last_voted_at: c.last_voted_at,
              })),
            };
          }
          if (/FROM beacons/i.test(sql)) {
            const list = /WHERE tag = \?/i.test(sql) ? beaconRows.filter((r) => r.tag === this._args[0]) : beaconRows;
            return { results: [...list].reverse().slice(0, 30) };
          }
          if (/ORDER BY id DESC/i.test(sql)) {
            return { results: [...d1Rows].reverse().slice(0, 10) };
          }
          return { results: [] };
        },
      };
    },
  };
  res = await mod.handleRequest(new Request("https://hub.example/api/health"), { MESH_DB: mockD1 });
  body = await res.json();
  check("GET /api/health reports storage.d1 = true", body.storage && body.storage.d1 === true);
  res = await mod.handleRequest(new Request("https://hub.example/api/arena/vote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "unknown-llm" }),
  }), { MESH_DB: mockD1 });
  check("POST /api/arena/vote rejects invalid provider", res.status === 400);
  res = await mod.handleRequest(new Request("https://hub.example/api/arena/vote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "groq", model: "openai/gpt-oss-120b", latencyMs: 420, promptLen: 24 }),
  }), { MESH_DB: mockD1 });
  body = await res.json();
  check("POST /api/arena/vote persists to D1", res.status === 200 && body.recorded === true && body.totalVotes === 1);
  res = await mod.handleRequest(new Request("https://hub.example/api/arena/leaderboard"), { MESH_DB: mockD1 });
  body = await res.json();
  check("GET /api/arena/leaderboard aggregates D1 rows", res.status === 200 && body.d1Bound === true && body.leaderboard[0].provider === "groq" && body.leaderboard[0].votes === 1 && body.leaderboard[0].avgLatencyMs === 420);
  res = await mod.handleRequest(new Request("https://hub.example/api/beacons", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ author: "test", message: "x" }),
  }), { MESH_DB: mockD1 });
  check("POST /api/beacons rejects too-short message", res.status === 400);
  res = await mod.handleRequest(new Request("https://hub.example/api/beacons", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ author: "星晚测试", tag: "freebie", message: "blitz.cloud 0 EUR 免卡 5 容器上线核验" }),
  }), { MESH_DB: mockD1 });
  body = await res.json();
  check("POST /api/beacons persists to D1", res.status === 200 && body.recorded === true && body.total === 1 && body.beacons[0].tag === "freebie");
  res = await mod.handleRequest(new Request("https://hub.example/api/beacons?tag=freebie"), { MESH_DB: mockD1 });
  body = await res.json();
  check("GET /api/beacons?tag=freebie filters D1 rows", res.status === 200 && body.total === 1 && body.beacons.length === 1);
}

// ---------- portal ----------
async function testSite() {
  const html = await readFile(path.join(root, "site/index.html"), "utf8");
  check("site has title", html.includes("<title>星晚 · Xingwan Mesh</title>"));
  check("site references domain", html.includes("xingwan.dpdns.org"));
  for (const id of ["mesh-grid", "chat-form", "timeline", "chain"]) check("site contains #" + id, html.includes('id="' + id + '"'));
  for (const p of ["/api/mesh", "/api/chat", "/api/logs", "/api/health"]) check("site calls " + p, html.includes(p));
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  let ok = scripts.length > 0;
  for (const s of scripts) { try { new vm.Script(s); } catch (e) { ok = false; console.log(e.message); } }
  check("site inline JS parses", ok, scripts.length + " script block(s)");
  const secretLike = /(sk-[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|gsk_[A-Za-z0-9]{16,}|sk-or-v1-[a-f0-9]{16,})/;
  const files = ["site/index.html", "site/atlas/index.html", "site/arena/index.html", "worker/src/index.js", "node-agent/server.js", "README.md", "worker/wrangler.toml"];
  let clean = true;
  for (const f of files) if (secretLike.test(await readFile(path.join(root, f), "utf8"))) { clean = false; console.log("secret-like string in " + f); }
  check("no hardcoded API keys", clean);
  const open = (html.match(/<(div|section|main|header|footer|ul|ol|li|form|span|p|h1|h2)\b/g) || []).length;
  check("site viewport meta", html.includes("width=device-width"));
  check("site links to /atlas/", html.includes('href="/atlas/"'));
  const atlasHtml = await readFile(path.join(root, "site/atlas/index.html"), "utf8");
  check("atlas page has title & /api/atlas", atlasHtml.includes("免费算力与边缘节点活地图") && atlasHtml.includes("/api/atlas"));
  const atlasScripts = [...atlasHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  let atlasOk = atlasScripts.length > 0;
  for (const s of atlasScripts) { try { new vm.Script(s); } catch (e) { atlasOk = false; console.log(e.message); } }
  check("atlas inline JS parses", atlasOk, atlasScripts.length + " script block(s)");
  check("site links to /arena/", html.includes('href="/arena/"'));
  const arenaHtmlFile = await readFile(path.join(root, "site/arena/index.html"), "utf8");
  check("arena page has title & /api/chat", arenaHtmlFile.includes("星晚模型擂台") && arenaHtmlFile.includes("/api/chat") && arenaHtmlFile.includes("strict: true"));
  const arenaScripts = [...arenaHtmlFile.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  let arenaOk = arenaScripts.length > 0;
  for (const s of arenaScripts) { try { new vm.Script(s); } catch (e) { arenaOk = false; console.log(e.message); } }
  check("arena inline JS parses", arenaOk, arenaScripts.length + " script block(s)");
  check("site links to /beacons/", html.includes('href="/beacons/"'));
  const beaconsHtmlFile = await readFile(path.join(root, "site/beacons/index.html"), "utf8");
  check("beacons page has title & /api/beacons", beaconsHtmlFile.includes("星晚信号台") && beaconsHtmlFile.includes("/api/beacons"));
  const beaconsScripts = [...beaconsHtmlFile.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  let beaconsOk = beaconsScripts.length > 0;
  for (const s of beaconsScripts) { try { new vm.Script(s); } catch (e) { beaconsOk = false; console.log(e.message); } }
  check("beacons inline JS parses", beaconsOk, beaconsScripts.length + " script block(s)");
  void open;
}

const started = Date.now();
try { await testNode(); } catch (e) { check("node-agent suite", false, e.message); }
try { await testWorker(); } catch (e) { check("worker suite", false, e.stack || e.message); }
try { await testSite(); } catch (e) { check("site suite", false, e.message); }
console.log((failures ? "FAILED: " + failures : "ALL PASSED") + " in " + (Date.now() - started) + "ms");
process.exit(failures ? 1 : 0);
