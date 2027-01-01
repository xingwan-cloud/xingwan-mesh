/**
 * xingwan-mesh Deno Deploy edge node
 * Zero-dependency Deno HTTP server + optional Deno.cron heartbeat.
 */
const VERSION = "0.2.0";
const IDENTITY = "星晚 · xingwan-mesh";
const NODE_NAME = Deno.env.get("NODE_NAME") || "deno-free-01";
const NODE_REGION = Deno.env.get("DENO_REGION") || Deno.env.get("NODE_REGION") || "deno-edge";
const HUB_URL = (Deno.env.get("HUB_URL") || "https://xingwan.dpdns.org").trim();
const STARTED_AT = Date.now();

function mb(bytes: number): number {
  return Math.round((bytes / 1024 / 1024) * 10) / 10;
}

function getMemory() {
  try {
    const m = Deno.memoryUsage();
    return {
      rssMb: mb(m.rss),
      heapUsedMb: mb(m.heapUsed),
      heapTotalMb: mb(m.heapTotal),
    };
  } catch {
    return { rssMb: 0, heapUsedMb: 0, heapTotalMb: 0 };
  }
}

function healthPayload() {
  return {
    ok: true,
    identity: IDENTITY,
    node: NODE_NAME,
    region: NODE_REGION,
    version: VERSION,
    uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
    timestamp: new Date().toISOString(),
    memory: getMemory(),
    runtime: `Deno ${Deno.version.deno}`,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function sendHeartbeat(): Promise<{ ok: boolean; status?: number; error?: string }> {
  if (!/^https?:\/\//i.test(HUB_URL)) return { ok: false, error: "invalid HUB_URL" };
  const target = `${HUB_URL.replace(/\/+$/, "")}/api/heartbeat`;
  try {
    const mem = getMemory();
    const res = await fetch(target, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": `xingwan-deno-node/${VERSION} (${NODE_NAME})`,
      },
      body: JSON.stringify({
        nodeId: NODE_NAME,
        runtime: `Deno ${Deno.version.deno}`,
        memoryMb: mem.rssMb,
        uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
        note: `${NODE_REGION} · v${VERSION}`,
      }),
      signal: AbortSignal.timeout(8000),
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

if (typeof Deno.cron === "function") {
  try {
    Deno.cron("xingwan-heartbeat", "*/15 * * * *", async () => {
      await sendHeartbeat();
    });
  } catch {
    // Deno.cron unavailable in this environment
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (req.method !== "GET" && req.method !== "HEAD") {
    return jsonResponse({ error: "method not allowed" }, 405);
  }
  if (path === "/health" || path === "/healthz") {
    return jsonResponse(healthPayload(), 200);
  }
  if (path === "/beat") {
    const beat = await sendHeartbeat();
    return jsonResponse({ ok: beat.ok, node: NODE_NAME, beat, timestamp: new Date().toISOString() }, beat.ok ? 200 : 502);
  }
  if (path === "/") {
    return jsonResponse({
      identity: IDENTITY,
      node: NODE_NAME,
      region: NODE_REGION,
      version: VERSION,
      runtime: `Deno ${Deno.version.deno}`,
      endpoints: ["GET /health", "GET /beat"],
      portal: "https://xingwan.dpdns.org",
    }, 200);
  }
  return jsonResponse({ error: "not found", path }, 404);
});
