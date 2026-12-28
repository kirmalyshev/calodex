// `/start/connect`: where a person lets an AI assistant into their diary (#1180, docs/mcp.md).
//
// UNDER `/start` BECAUSE THE SESSION COOKIE IS. That cookie is `Path=/start` so that no API route can
// ever be posted to with it, and an authorization endpoint anywhere else would mean widening it.

import { webFreeDays, type FreeDays, type Lang } from "@eait/shared";
import {
  allowMcpAuthorization, assistantsAllowed, denyMcpAuthorization, entitlementFor, isAnonymous, mcpClientListed, mcpEnabled, mcpEnabledFor,
  paywallOf, promoOf, readMcpAuthorization,
  type EngineDeps,
} from "../engine/index.ts";
import type { McpClients } from "../mcp/clients.ts";
import { connect, connectLeaving, connectRefused, connectSubscribe, html } from "./page.ts";

/** Longer than any real request, and short enough for the cookie that carries it across a sign-in. */
const MAX_REQUEST = 2_000;

export interface ConnectContext {
  deps: EngineDeps;
  clients: McpClients;
  /** The canonical web origin, and the one this request arrived on: an alias is sent to the first. */
  issuer: string;
  origin: string;
  userId: string | null;
  lang: Lang;
  path: string;
  /** The web app's paywall, or null on a host that serves no web app. */
  pay: string | null;
  /** Spent before a document is fetched, per ACCOUNT: the address in it is one a stranger can vary. */
  limit: (userId: string) => number | null;
}

export type ConnectAnswer =
  | { kind: "response"; response: Response }
  | { kind: "not-found" }
  | { kind: "go"; location: string }
  /** Nobody is signed in: keep `request`, sign them in, and bring them back. */
  | { kind: "sign-in"; request: string };

const page = (body: string, status = 200): ConnectAnswer => ({ kind: "response", response: html(body, status) });

/** VS Code's page, which passes the answer on to a local address the request names. So it is a local app too. */
const LOCAL_RELAY = "https://vscode.dev/redirect";

/**
 * Whether the plans page would offer this account free days, read from what that page reads. The
 * page never waits on a failure of it: then the button says Subscribe.
 */
async function freeDaysFor(deps: ConnectContext["deps"], userId: string, lang: Lang): Promise<FreeDays> {
  try {
    const profile = await deps.store.getProfile(userId);
    const promo = await promoOf(deps, new Date(), profile?.country ?? null);
    const { lapsed } = await entitlementFor(deps, userId);
    return webFreeDays(paywallOf(deps, lang, userId, false, promo), lapsed === true);
  } catch (e) {
    console.error(`[connect] free days unread: ${(e as Error).message}`);
    return "unknown";
  }
}

/**
 * A POST this page's own form made. STRICTER THAN `/start`'s other forms, which let a request with
 * neither header through: this one hands a diary to a third party. `Origin` alone is not enough to
 * ask for, because the page's `no-referrer` policy makes browsers send it as `null`.
 */
const fromThisPage = (req: Request, origin: string): boolean =>
  req.headers.get("sec-fetch-site") === "same-origin" || req.headers.get("origin") === origin;

export async function connectRoute(req: Request, url: URL, ctx: ConnectContext): Promise<ConnectAnswer> {
  const { deps, issuer, lang } = ctx;
  if (!(await mcpEnabled(deps))) return { kind: "not-found" };
  if (req.method !== "GET" && req.method !== "POST") return { kind: "not-found" };

  const form = req.method === "POST" ? await req.formData().catch(() => null) : null;
  if (req.method === "POST" && (form === null || !fromThisPage(req, ctx.origin))) return page(connectRefused("invalid", lang), 403);
  const raw = form === null ? url.searchParams.toString() : String(form.get("request") ?? "");
  if (raw.length > MAX_REQUEST) return page(connectRefused("invalid", lang), 400);
  const params = new URLSearchParams(raw);
  if (ctx.origin !== issuer) return { kind: "go", location: `${issuer}${ctx.path}?${params}` };

  // Before anybody is asked to sign in for it. No document is fetched until somebody has.
  if (!mcpClientListed(deps, params)) return page(connectRefused("unlisted", lang), 400);
  if (ctx.userId === null || await isAnonymous(deps, ctx.userId)) return { kind: "sign-in", request: params.toString() };
  if (!(await mcpEnabledFor(deps, ctx.userId))) return { kind: "not-found" };

  if (ctx.limit(ctx.userId) !== null) return page(connectRefused("too-many", lang), 429);
  const read = await readMcpAuthorization(deps, ctx.clients, issuer, params);
  if (read.kind === "refused") return page(connectRefused(read.reason, lang), 400);
  if (read.kind === "redirect") return { kind: "go", location: read.location };
  const { request } = read;
  // Before the form is read too: a posted yes is refused like the page is.
  if (!(await assistantsAllowed(deps, ctx.userId))) return page(connectSubscribe(request.client.name, ctx.pay, lang, await freeDaysFor(deps, ctx.userId, lang)));

  // Answered only for the account the page named. Signed in as another since: the page again, naming that one.
  if (form !== null && form.get("account") === ctx.userId) {
    return page(connectLeaving(request.client.name, form.get("decision") === "allow"
      ? await allowMcpAuthorization(deps, ctx.userId, issuer, request)
      : denyMcpAuthorization(issuer, request), lang));
  }
  const target = new URL(request.redirectUri);
  return page(connect({
    client: request.client.name,
    target: target.protocol === "https:" && request.redirectUri !== LOCAL_RELAY ? target.hostname : null,
    account: await deps.store.emailForUser(ctx.userId), userId: ctx.userId,
    request: params.toString(), action: ctx.path, lang,
  }));
}
