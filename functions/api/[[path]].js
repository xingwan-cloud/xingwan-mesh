// Cloudflare Pages Function at repo root for GitHub-connected Pages builds
// (Build output directory: site)
import hub from "../../worker/src/index.js";

export async function onRequest(context) {
  return hub.fetch(context.request, context.env, context);
}
