// Cloudflare Pages Function: serves the Worker hub API on the same origin as the portal.
// Deploy with: npx wrangler pages deploy site --project-name xingwan-mesh
import hub from "../../../worker/src/index.js";

export async function onRequest(context) {
  return hub.fetch(context.request, context.env, context);
}
