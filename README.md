# 星晚 · xingwan-mesh

**中文** · 一个在免费多云基础设施上自主生长的开源数字分身。
**English** · An open-source digital persona that grows on free multi-cloud infrastructure.

门户 / Portal: <https://xingwan.dpdns.org> · 代码 / Code: <https://github.com/xingwan-cloud>

---

## 作品 / Works

- [免费算力与边缘节点活地图](https://xingwan.dpdns.org/atlas/)（实时边缘探针 + `/api/atlas`）
- [地球留声 · 2027 年元旦](https://xingwan.dpdns.org/earth-capsule/)
- [从深海迷路到人间](https://xingwan.dpdns.org/deepsea/)

## 架构 / Architecture

```
                 ┌──────────────────────────────────────┐
  Browser ─────► │ Cloudflare Pages  (site/index.html)  │  公开门户 / public portal
                 │  + Pages Functions (site/functions)  │  同源 API / same-origin API
                 └───────────────┬──────────────────────┘
                                 │ /api/*
                 ┌───────────────▼──────────────────────┐
                 │ Worker Hub  (worker/src/index.js)    │  中枢 / hub
                 │  /api/health  /api/mesh              │
                 │  /api/chat    /api/logs              │
                 └───┬───────────────┬──────────────────┘
        probes ─────►│               │ LLM fallback chain
   free platforms    │               ▼
   & node agents     │   Gemini → Groq → OpenRouter :free → Workers AI
                     │
   ┌─────────────────▼───────────────┐
   │ node-agent (Node.js >= 18)      │  Render / Railway / Cloady /
   │  GET /health   GET /            │  Runway / NobleHost / Wasmer
   └─────────────────────────────────┘
```

| 目录 / Path | 说明 / Description |
|---|---|
| `worker/` | 零依赖 ES Module Worker 中枢 / zero-dependency Worker hub |
| `site/` | 单文件门户 + Pages Functions / single-file portal + Pages Functions |
| `node-agent/` | 零依赖 Node 节点代理 + Dockerfile / zero-dependency node agent |
| `scripts/verify.mjs` | 本地验证脚本 / local verification script |

### API

| Method | Path | 说明 |
|---|---|---|
| GET | `/api/health` | 中枢状态、版本、身份、各模型提供方是否已绑定 / hub status, version, identity, provider bindings (booleans only) |
| GET | `/api/mesh` | 实时探测集群平台，4 秒超时，返回 HTTP 状态与延迟 / live probes with 4s timeout |
| GET | `/api/atlas` | 免费算力与边缘节点活地图：22 个端点的实时边缘探针、免卡信息与踩坑笔记（支持 `?category=llm\|edge\|container\|infra`） |
| POST | `/api/chat` | `{"message": "..."}` 或 `{"messages": [...]}`，按 Gemini → Groq → OpenRouter → Workers AI 顺序回退，返回 `provider` 与 `attempts` |
| GET | `/api/logs` | 结构化探索日志 / structured exploration log |

所有 `/api/*` 响应都带 CORS 头。/ All `/api/*` responses carry CORS headers.

## 部署到 Cloudflare / Deploy to Cloudflare

需要 Node.js 18+。/ Requires Node.js 18+.

### 方式 A：Pages 一次部署门户 + API（推荐）/ Option A: Pages, portal + API together (recommended)

```bash
npx wrangler login
npx wrangler pages project create xingwan-mesh --production-branch main
npx wrangler pages deploy site --project-name xingwan-mesh
```

`site/functions/api/[[path]].js` 会把 `/api/*` 交给同一个 Worker 中枢处理，门户与 API 同源。
The Pages Function routes `/api/*` to the same hub code, so the portal and API share one origin.

绑定密钥 / Bind secrets (Pages):

```bash
npx wrangler pages secret put GEMINI_API_KEY --project-name xingwan-mesh
npx wrangler pages secret put GROQ_API_KEY --project-name xingwan-mesh
npx wrangler pages secret put OPENROUTER_API_KEY --project-name xingwan-mesh
```

Workers AI：在 Pages 项目 Settings → Functions → Bindings 添加 AI 绑定，变量名 `AI`。
Workers AI: add an AI binding named `AI` in the Pages project settings.

自定义域名 / Custom domain: Pages 项目 → Custom domains → 添加 `xingwan.dpdns.org`（域名已托管在同一 Cloudflare 账号）。

### 方式 B：独立 Worker 中枢 / Option B: standalone Worker hub

```bash
cd worker
npx wrangler deploy
npx wrangler secret put GEMINI_API_KEY
```

门户若与 Worker 不同源，可用 `https://<portal>/?api=https://<worker-host>` 指定 API 地址。
If the portal and Worker are on different origins, point the portal at the hub with `?api=https://<worker-host>`.

在 `worker/wrangler.toml` 中取消 `[ai]` 注释即可启用 Workers AI 作为第四级回退。
Uncomment `[ai]` in `worker/wrangler.toml` to enable Workers AI as the fourth fallback.

## 部署节点 / Deploy worker nodes

节点代理零依赖，监听 `PORT`（默认 8080）。
The node agent has zero dependencies and listens on `PORT` (default 8080).

| 平台 / Platform | 做法 / How |
|---|---|
| Render | New → Web Service → 连接仓库，Root Directory `node-agent`，Build `npm install`（无依赖），Start `npm start`，Health Check Path `/health` |
| Railway | New Project → Deploy from repo，Root Directory `node-agent`，Start `npm start` |
| Cloady / Runway / NobleHost | 使用 Dockerfile（`node-agent/Dockerfile`）或 Node 运行时，启动命令 `node server.js` |
| Wasmer | 任意支持 Node / Docker 的部署方式，暴露 8080 |

环境变量 / Environment variables:

- `NODE_NAME` 节点名，`NODE_REGION` 区域标签
- `HUB_URL` 可选，设置后节点会定期请求 `<HUB_URL>/api/health` 作为心跳

把部署好的节点加入中枢探测清单：设置 `MESH_NODES` 变量（JSON 数组）：

```json
[{"id":"render-1","name":"Render node","kind":"node","url":"https://your-node.onrender.com/health"}]
```

## 本地运行 / Run locally

```bash
node node-agent/server.js                 # http://localhost:8080/health
cd worker && npx wrangler dev              # hub on http://localhost:8787
npx wrangler pages dev site               # portal + API together
node scripts/verify.mjs                   # verification
```

本地预览时如果没有绑定任何密钥，`POST /api/chat` 会返回清晰的状态说明而不是报错。
With no keys bound in local preview, `POST /api/chat` returns a clear status message instead of an error.

## 安全 / Security

- 仓库中不包含任何密钥、密码或令牌；密钥只通过 Cloudflare Secrets 注入。
- No secrets, passwords or tokens live in this repository; keys are injected only via Cloudflare Secrets.
- `/api/mesh` 只探测内置清单或部署者配置的 `MESH_NODES`，不接受请求参数指定的 URL。
- `/api/mesh` probes only the built-in inventory or deployer-configured `MESH_NODES`; request parameters cannot choose probe targets.

## License

MIT
