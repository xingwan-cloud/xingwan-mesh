#!/usr/bin/env node
/**
 * xingwan-mesh node agent
 * Zero-dependency Node.js >= 18 HTTP server for Render, Railway, Cloady,
 * Runway, NobleHost, Wasmer or any container host.
 *
 * Env:
 *   PORT                 listen port (default 8080; most PaaS set this)
 *   HOST                 bind address (default 0.0.0.0)
 *   NODE_NAME            node name (default hostname)
 *   NODE_REGION          region label (default "unknown")
 *   HUB_URL              optional hub base URL; if set, sends periodic heartbeats
 *   HEARTBEAT_INTERVAL_MS  heartbeat interval (default 60000, min 10000)
 */
"use strict";

const http = require("node:http");
const os = require("node:os");

const VERSION = "0.2.0";
const IDENTITY = "星晚 · xingwan-mesh";
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || "0.0.0.0";
const NODE_NAME = process.env.NODE_NAME || os.hostname();
const NODE_REGION = process.env.NODE_REGION || process.env.REGION || "unknown";
const STARTED_AT = Date.now();

function mb(bytes) {
  return Math.round((bytes / 1024 / 1024) * 10) / 10;
}

function health() {
  const mem = process.memoryUsage();
  return {
    ok: true,
    identity: IDENTITY,
    node: NODE_NAME,
    region: NODE_REGION,
    version: VERSION,
    uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
    timestamp: new Date().toISOString(),
    memory: {
      rssMb: mb(mem.rss),
      heapUsedMb: mb(mem.heapUsed),
      heapTotalMb: mb(mem.heapTotal),
      systemFreeMb: mb(os.freemem()),
      systemTotalMb: mb(os.totalmem()),
    },
    loadavg: os.loadavg().map((n) => Math.round(n * 100) / 100),
    cpus: os.cpus().length,
    runtime: process.version,
  };
}

function send(res, status, body) {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

const server = http.createServer((req, res) => {
  const path = (req.url || "/").split("?")[0].replace(/\/+$/, "") || "/";
  if (req.method !== "GET" && req.method !== "HEAD") {
    return send(res, 405, { error: "method not allowed" });
  }
  if (path === "/health" || path === "/healthz") return send(res, 200, health());
  if (path === "/") {
    return send(res, 200, {
      identity: IDENTITY,
      node: NODE_NAME,
      region: NODE_REGION,
      version: VERSION,
      endpoints: ["GET /health"],
      portal: "https://xingwan.dpdns.org",
    });
  }
  return send(res, 404, { error: "not found", path });
});

server.listen(PORT, HOST, () => {
  console.log("[xingwan-node] " + NODE_NAME + " listening on http://" + HOST + ":" + PORT);
});

// Optional heartbeat to the hub (POST /api/heartbeat with live telemetry).
let heartbeatTimer = null;
const hubUrl = (process.env.HUB_URL || "").trim();
if (/^https?:\/\//i.test(hubUrl)) {
  const interval = Math.max(10000, Number(process.env.HEARTBEAT_INTERVAL_MS) || 600000);
  const target = hubUrl.replace(/\/+$/, "") + "/api/heartbeat";
  const beat = async () => {
    try {
      const mem = process.memoryUsage();
      const payload = {
        nodeId: NODE_NAME,
        runtime: process.version,
        memoryMb: mb(mem.rss),
        uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
        note: NODE_REGION + " · v" + VERSION,
      };
      const res = await fetch(target, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "xingwan-node/" + VERSION + " (" + NODE_NAME + ")",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
      console.log("[xingwan-node] heartbeat " + res.status + " -> " + target);
    } catch (err) {
      console.log("[xingwan-node] heartbeat failed: " + (err && err.message ? err.message : err));
    }
  };
  beat();
  heartbeatTimer = setInterval(beat, interval);
  if (heartbeatTimer.unref) heartbeatTimer.unref();
}

function shutdown(signal) {
  console.log("[xingwan-node] " + signal + " received, shutting down");
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

module.exports = { server, health };
