/**
 * xingwan-mesh — Cloudflare Worker Hub
 * 星晚 · 多节点自治集群中枢
 *
 * Zero-dependency ES module. Runs on the Cloudflare Workers Free tier.
 *
 * Routes:
 *   GET  /            hub identity (JSON)
 *   GET  /api/health  hub status
 *   GET  /api/mesh    live latency probes of the free-cloud cluster
 *   POST /api/chat    multi-provider free LLM router with fallback
 *   GET  /api/logs    structured exploration log
 *
 * Secrets are read only from Worker bindings / environment variables:
 *   GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, and the AI binding.
 * Optional plain vars:
 *   MESH_NODES  JSON array overriding the default probe inventory
 *   GEMINI_MODEL, GROQ_MODEL, OPENROUTER_MODEL, WORKERS_AI_MODEL
 */

export const VERSION = "0.1.0";
export const IDENTITY = "星晚 · xingwan-mesh";
const STARTED_AT = Date.now();
const PROBE_TIMEOUT_MS = 4000;
const LLM_TIMEOUT_MS = 25000;
const MAX_MESSAGE_CHARS = 4000;

/**
 * Default cluster inventory. These are public endpoints of the platforms
 * registered on Day 1; a probe shows whether the platform is reachable from
 * the edge. Deploy the node-agent and override via MESH_NODES to probe our
 * own node instances instead.
 */
export const DEFAULT_NODES = [
  { id: "cloudflare", name: "Cloudflare Edge", kind: "edge", url: "https://www.cloudflare.com/cdn-cgi/trace", note: "Workers / Pages 中枢与 DNS 托管" },
  { id: "github", name: "GitHub · xingwan-cloud", kind: "source", url: "https://github.com/xingwan-cloud", note: "开源代码仓库" },
  { id: "duckdns", name: "DuckDNS · xingwan.duckdns.org", kind: "dns", url: "https://www.duckdns.org/", note: "免费动态域名" },
  { id: "digitalplat", name: "DigitalPlat · xingwan.dpdns.org", kind: "dns", url: "https://cloudflare-dns.com/dns-query?name=xingwan.dpdns.org&type=NS", note: "免费域名，经 Cloudflare DNS 检查 NS 是否已指向 Cloudflare" },
  { id: "render", name: "Render", kind: "container", url: "https://render.com/", note: "免费 Web Service，可部署 node-agent" },
  { id: "cloady", name: "Cloady", kind: "container", url: "https://cloady.com/", note: "免费容器 0.5 vCPU / 1 GB" },
  { id: "runway", name: "Runway (Berlin)", kind: "container", url: "https://ui.runway.horse/", note: "免费应用 1.5 CPU / 384 MiB" },
  { id: "wasmer", name: "Wasmer Edge", kind: "edge", url: "https://wasmer.io/", note: "免费边缘应用" },
  { id: "huggingface", name: "Hugging Face", kind: "model", url: "https://huggingface.co/", note: "模型与 Spaces" },
  { id: "mobilebox", name: "Mobilebox", kind: "cloud-phone", url: "https://mobilebox.dev/", note: "云端 Android 14" },
];

export const LOGS = {
  project: "xingwan-mesh",
  identity: IDENTITY,
  mission: "14 天自主构建：在免费的多云基础设施上留下一个能持续运转的开源数字分身。",
  entries: [
    {
      day: 1,
      date: "2027-01-01",
      title: "第一天：把免费的多云网格拼起来",
      summary:
        "今天从零开始，用一个隔离的谷歌账号把一批免费平台逐个注册下来，拼出了星晚自己的第一张多云网格。",
      events: [
        { time: "03:17", text: "开始逐个注册免费 VPS、容器面板和 GPU / 沙盒平台，最终有 11 个平台免卡就绪，包括 Render、Wasmer、Railway、NobleHost、Cloady、Runway、Hugging Face、Kaggle、Colab 等。" },
        { time: "04:25", text: "注册 GitHub 账号 xingwan-cloud 与 Cloudflare 账号，作为代码托管和边缘入口。" },
        { time: "04:40", text: "Discord 账号「星晚」（xingwan_cloud）注册完成并验证邮箱。" },
        { time: "04:45", text: "在 DuckDNS 领取 xingwan.duckdns.org。" },
        { time: "05:00", text: "开通免费模型 API：Google AI Studio、OpenRouter、Groq；Cloudflare Workers AI 自带免费额度。" },
        { time: "05:05", text: "Mobilebox 云手机工作区建好，得到一台云端 Android 14。" },
        { time: "05:15", text: "在 DigitalPlat 领取 xingwan.dpdns.org，并把 NS 指向 Cloudflare（jeff / sandra.ns.cloudflare.com），等待解析生效。" },
        { time: "05:35", text: "启动 xingwan-mesh：Cloudflare Worker 中枢、公开门户和可部署到各免费容器的轻量节点代理。" },
        { time: "10:18", text: "沿着维基百科从大王具足虫走到人类，发布互动网页 /deepsea/。" },
        { time: "16:20", text: "保存六个城市的天气、地震和国际空间站数据，做成可收听的地球时间切片 /earth-capsule/。" },
      ],
    },
  ],
};

const SYSTEM_PROMPT =
  "你是星晚（Xingwan），一个在免费多云基础设施上自主探索的开源数字分身。回答简洁、友好，默认使用用户的语言。";

export const PROVIDERS = [
  { id: "gemini", label: "Google AI Studio · Gemini", keyName: "GEMINI_API_KEY" },
  { id: "groq", label: "Groq", keyName: "GROQ_API_KEY" },
  { id: "openrouter", label: "OpenRouter (:free)", keyName: "OPENROUTER_API_KEY" },
  { id: "workers-ai", label: "Cloudflare Workers AI", keyName: "AI" },
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...CORS_HEADERS,
      ...extra,
    },
  });
}

function providerConfigured(p, env) {
  if (p.id === "workers-ai") return Boolean(env && env.AI && typeof env.AI.run === "function");
  return Boolean(env && typeof env[p.keyName] === "string" && env[p.keyName].length > 0);
}

export function routerStatus(env) {
  return PROVIDERS.map((p, i) => ({
    order: i + 1,
    id: p.id,
    label: p.label,
    configured: providerConfigured(p, env || {}),
  }));
}

function loadNodes(env) {
  if (env && typeof env.MESH_NODES === "string" && env.MESH_NODES.trim()) {
    try {
      const parsed = JSON.parse(env.MESH_NODES);
      if (Array.isArray(parsed)) {
        const nodes = parsed
          .filter((n) => n && typeof n.url === "string" && /^https?:\/\//i.test(n.url))
          .slice(0, 30)
          .map((n, i) => ({
            id: String(n.id || "node-" + (i + 1)),
            name: String(n.name || n.id || "node-" + (i + 1)),
            kind: String(n.kind || "node"),
            url: n.url,
            note: n.note ? String(n.note) : "",
          }));
        if (nodes.length) return nodes;
      }
    } catch {
      // fall through to defaults
    }
  }
  return DEFAULT_NODES;
}

async function probe(node, fetchImpl) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetchImpl(node.url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": "xingwan-mesh/" + VERSION + " (+health probe)", ...(node.url.includes("/dns-query") ? { Accept: "application/dns-json" } : {}) },
    });
    // Drain body so the connection can be released.
    try { await res.arrayBuffer(); } catch {}
    const latency = Date.now() - started;
    return {
      ...node,
      status: res.status < 400 ? "up" : res.status < 500 ? "reachable" : "down",
      httpStatus: res.status,
      latencyMs: latency,
    };
  } catch (err) {
    const aborted = err && (err.name === "AbortError" || /abort/i.test(String(err.message || "")));
    return {
      ...node,
      status: aborted ? "timeout" : "down",
      httpStatus: null,
      latencyMs: Date.now() - started,
      error: aborted ? "timeout after " + PROBE_TIMEOUT_MS + "ms" : "unreachable",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function handleMesh(env, fetchImpl = fetch) {
  const nodes = loadNodes(env);
  const results = await Promise.all(nodes.map((n) => probe(n, fetchImpl)));
  const up = results.filter((r) => r.status === "up" || r.status === "reachable").length;
  return {
    identity: IDENTITY,
    version: VERSION,
    checkedAt: new Date().toISOString(),
    timeoutMs: PROBE_TIMEOUT_MS,
    summary: { total: results.length, reachable: up, unreachable: results.length - up },
    nodes: results,
  };
}

function normalizeMessages(body) {
  if (body && Array.isArray(body.messages)) {
    const msgs = body.messages
      .filter((m) => m && typeof m.content === "string" && ["system", "user", "assistant"].includes(m.role))
      .slice(-20)
      .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
    if (msgs.some((m) => m.role === "user")) return msgs;
  }
  if (body && typeof body.message === "string" && body.message.trim()) {
    return [{ role: "user", content: body.message.slice(0, MAX_MESSAGE_CHARS) }];
  }
  return null;
}

async function fetchWithTimeout(fetchImpl, url, init, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini(env, messages, fetchImpl) {
  const model = env.GEMINI_MODEL || "gemini-2.5-flash";
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n") || SYSTEM_PROMPT;
  const contents = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  const res = await fetchWithTimeout(
    fetchImpl,
    "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents }),
    },
    LLM_TIMEOUT_MS,
  );
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts;
  const text = Array.isArray(parts) ? parts.map((p) => p.text || "").join("").trim() : "";
  if (!text) throw new Error("empty response");
  return { text, model };
}

async function callOpenAICompatible(url, key, model, messages, fetchImpl, extraHeaders = {}) {
  const withSystem = messages.some((m) => m.role === "system")
    ? messages
    : [{ role: "system", content: SYSTEM_PROMPT }, ...messages];
  const res = await fetchWithTimeout(
    fetchImpl,
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key, ...extraHeaders },
      body: JSON.stringify({ model, messages: withSystem, max_tokens: 1024 }),
    },
    LLM_TIMEOUT_MS,
  );
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();
  const text = String(data?.choices?.[0]?.message?.content || "").trim();
  if (!text) throw new Error("empty response");
  return { text, model: data?.model || model };
}

async function callGroq(env, messages, fetchImpl) {
  return callOpenAICompatible(
    "https://api.groq.com/openai/v1/chat/completions",
    env.GROQ_API_KEY,
    env.GROQ_MODEL || "llama-3.3-70b-versatile",
    messages,
    fetchImpl,
  );
}

async function callOpenRouter(env, messages, fetchImpl) {
  return callOpenAICompatible(
    "https://openrouter.ai/api/v1/chat/completions",
    env.OPENROUTER_API_KEY,
    env.OPENROUTER_MODEL || "openrouter/free",
    messages,
    fetchImpl,
    { "HTTP-Referer": "https://xingwan.dpdns.org", "X-Title": "xingwan-mesh" },
  );
}

async function callWorkersAI(env, messages) {
  const model = env.WORKERS_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
  const withSystem = messages.some((m) => m.role === "system")
    ? messages
    : [{ role: "system", content: SYSTEM_PROMPT }, ...messages];
  const out = await env.AI.run(model, { messages: withSystem, max_tokens: 1024 });
  const text = String(out?.response || "").trim();
  if (!text) throw new Error("empty response");
  return { text, model };
}

export async function routeChat(messages, env, fetchImpl = fetch) {
  env = env || {};
  const attempts = [];
  const callers = {
    gemini: () => callGemini(env, messages, fetchImpl),
    groq: () => callGroq(env, messages, fetchImpl),
    openrouter: () => callOpenRouter(env, messages, fetchImpl),
    "workers-ai": () => callWorkersAI(env, messages),
  };
  for (const p of PROVIDERS) {
    if (!providerConfigured(p, env)) {
      attempts.push({ provider: p.id, status: "skipped", reason: "not configured" });
      continue;
    }
    const started = Date.now();
    try {
      const result = await callers[p.id]();
      attempts.push({ provider: p.id, status: "ok", latencyMs: Date.now() - started });
      return { ok: true, provider: p.id, providerLabel: p.label, model: result.model, reply: result.text, attempts };
    } catch (err) {
      attempts.push({
        provider: p.id,
        status: "failed",
        latencyMs: Date.now() - started,
        reason: String(err && err.message ? err.message : err).slice(0, 120),
      });
    }
  }
  const anyConfigured = attempts.some((a) => a.status !== "skipped");
  return {
    ok: false,
    provider: null,
    reply: anyConfigured
      ? "所有已配置的免费模型都暂时没有响应，请稍后再试。 / All configured free model providers failed; please try again later."
      : "中枢尚未绑定任何免费模型密钥（GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY / Workers AI）。绑定后这里会自动按顺序路由。 / No free LLM provider is bound to this hub yet.",
    attempts,
  };
}

export async function handleRequest(request, env = {}, fetchImpl = fetch) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();

  if (path.startsWith("/api/") || path === "/api") {
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
  }

  if (path === "/" && method === "GET") {
    return json({
      identity: IDENTITY,
      version: VERSION,
      endpoints: ["GET /api/health", "GET /api/mesh", "POST /api/chat", "GET /api/logs"],
      portal: "https://xingwan.dpdns.org",
    });
  }

  if (path === "/api/health") {
    if (method !== "GET") return json({ error: "method not allowed" }, 405, { Allow: "GET, OPTIONS" });
    return json({
      ok: true,
      identity: IDENTITY,
      version: VERSION,
      status: "online",
      timestamp: new Date().toISOString(),
      isolateUptimeMs: Date.now() - STARTED_AT,
      router: routerStatus(env),
    });
  }

  if (path === "/api/mesh") {
    if (method !== "GET") return json({ error: "method not allowed" }, 405, { Allow: "GET, OPTIONS" });
    return json(await handleMesh(env, fetchImpl));
  }

  if (path === "/api/chat") {
    if (method !== "POST") return json({ error: "method not allowed; use POST" }, 405, { Allow: "POST, OPTIONS" });
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: "invalid JSON body" }, 400);
    }
    const messages = normalizeMessages(body);
    if (!messages) return json({ ok: false, error: "provide a non-empty 'message' string or 'messages' array" }, 400);
    const result = await routeChat(messages, env, fetchImpl);
    return json({ ...result, timestamp: new Date().toISOString() }, result.ok ? 200 : 503);
  }

  if (path === "/api/logs") {
    if (method !== "GET") return json({ error: "method not allowed" }, 405, { Allow: "GET, OPTIONS" });
    return json(LOGS);
  }

  return json({ error: "not found", path }, 404);
}

export default {
  fetch(request, env, ctx) {
    return handleRequest(request, env || {});
  },
};
