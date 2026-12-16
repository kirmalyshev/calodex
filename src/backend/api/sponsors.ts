// The GitHub Sponsors webhook (calodex_app#4521). Off (404) without a secret; the signature is over
// the raw bytes and checked before anything is parsed.

import { grantSponsor, sponsorDays, type EngineDeps } from "../engine/index.ts";
import { timingSafeEqual } from "../auth/timingsafe.ts";

export const GITHUB_SPONSORS_PATH = "/v1/github/sponsors";
const MAX_BODY_BYTES = 64 * 1024;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function signature(secret: string, body: ArrayBuffer): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return "sha256=" + Buffer.from(await crypto.subtle.sign("HMAC", key, body)).toString("hex");
}

export async function handleGithubSponsors(req: Request, deps: EngineDeps): Promise<Response> {
  const secret = deps.config.githubSponsorsWebhookSecret;
  if (secret === "" || req.method !== "POST") return json({ error: "not found" }, 404);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return json({ error: "too large" }, 413);
  const raw = await req.arrayBuffer();
  if (raw.byteLength > MAX_BODY_BYTES) return json({ error: "too large" }, 413);
  if (!timingSafeEqual(req.headers.get("x-hub-signature-256") ?? "", await signature(secret, raw))) {
    return json({ error: "unauthorized" }, 401);
  }
  if (req.headers.get("x-github-event") !== "sponsorship") return json({ ok: true });
  let body: { action?: unknown; sponsorship?: { sponsor?: { id?: unknown; login?: unknown }; tier?: { monthly_price_in_dollars?: unknown; is_one_time?: unknown } } };
  try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return json({ error: "bad body" }, 400); }
  const s = body?.sponsorship;
  // `tier_changed` covers both directions; the store refuses a second code for a lower tier.
  if ((body.action !== "created" && body.action !== "tier_changed") || s?.tier?.is_one_time === true) return json({ ok: true });
  const id = s?.sponsor?.id, login = s?.sponsor?.login, price = s?.tier?.monthly_price_in_dollars;
  if (typeof id !== "number" || typeof login !== "string" || typeof price !== "number") return json({ error: "bad body" }, 400);
  const days = sponsorDays(price);
  if (days === null) return json({ ok: true });
  return (await grantSponsor(deps, String(id), login, days)) ? json({ ok: true }) : json({ error: "not sent" }, 502);
}
