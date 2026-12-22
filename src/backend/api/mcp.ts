// The MCP server's machine-facing HTTP (#1180, docs/mcp.md): discovery, tokens, and the endpoint.
// The page a person sees, `/start/connect`, is `web/connect.ts`, because the session cookie is there.
//
// OFF IS 404 ON EVERY PATH, like `/admin`: the switch, and a host where nobody can sign in to consent.

import { createMcpHandler } from "@modelcontextprotocol/server";
import { MCP_PATH, assistantsAllowed, forAccount, mcpAccess, mcpEnabled, mcpToken, revokeMcpToken, type EngineDeps } from "../engine/index.ts";
import { toolServer, type LimitBilled } from "../mcp/tools.ts";
import { boundedText, registered } from "../mcp/clients.ts";
import { START_PREFIX } from "../web/start.ts";

const RESOURCE_METADATA = "/.well-known/oauth-protected-resource";
const SERVER_METADATA = "/.well-known/oauth-authorization-server";
const TOKEN_PATH = "/oauth/token";
const REVOKE_PATH = "/oauth/revoke";
const REGISTER_PATH = "/oauth/register";
const PATHS = new Set([MCP_PATH, RESOURCE_METADATA, `${RESOURCE_METADATA}${MCP_PATH}`, SERVER_METADATA, TOKEN_PATH, REVOKE_PATH, REGISTER_PATH]);

/** A token request is a few hundred bytes; an MCP call is a tool name and a sentence. */
const MAX_FORM_BYTES = 8 * 1024;
const MAX_CALL_BYTES = 64 * 1024;

export const isMcpPath = (pathname: string): boolean => PATHS.has(pathname);

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const notFound = (): Response => json({ error: "not found" }, 404);

export interface McpContext {
  deps: EngineDeps;
  /** This server's canonical web origin: the OAuth issuer, and what the resource is named from. */
  issuer: string;
  /** Whether a person can sign in on this host at all. */
  hasSignIn: boolean;
  /** Per ACCOUNT: every Claude user arrives from Claude's own addresses. Null means go ahead. */
  limitCalls: (userId: string) => number | null;
  /** The same for a call that spends a model read: the app's `analysis` allowance. */
  limitBilled: LimitBilled;
}

/** The posted form, or null when it is not one, or is too big to be one. Checked before it is read. */
async function form(req: Request): Promise<URLSearchParams | null> {
  const length = Number(req.headers.get("content-length") ?? NaN);
  if (!Number.isFinite(length) || length > MAX_FORM_BYTES) return null;
  if (!(req.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded")) return null;
  return new URLSearchParams(await req.text());
}

export async function mcpRoutes(req: Request, pathname: string, ctx: McpContext): Promise<Response> {
  const { deps, issuer } = ctx;
  if (!ctx.hasSignIn || !(await mcpEnabled(deps))) return notFound();

  if (pathname === MCP_PATH) return endpoint(req, ctx);

  if (pathname === TOKEN_PATH || pathname === REVOKE_PATH) {
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405, { allow: "POST" });
    const body = await form(req);
    if (body === null) return json({ error: "invalid_request" }, 400);
    if (pathname === REVOKE_PATH) {
      await revokeMcpToken(deps, body);
      return json({});
    }
    const result = await mcpToken(deps, issuer, body);
    return json(result, "error" in result ? 400 : 200);
  }

  if (pathname === REGISTER_PATH) {
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405, { allow: "POST" });
    const asked = await boundedText(req, MAX_FORM_BYTES).then((t) => JSON.parse(t ?? "null") as { redirect_uris?: unknown } | null, () => null).catch(() => null);
    const client = registered(deps.config, asked?.redirect_uris);
    return client === null ? json({ error: "invalid_redirect_uri" }, 400) : json({
      client_id: client.id, client_name: client.name, redirect_uris: client.redirectUris,
      token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    }, 201);
  }

  if (req.method !== "GET") return json({ error: "method not allowed" }, 405, { allow: "GET" });
  if (pathname === SERVER_METADATA) {
    return json({
      issuer,
      authorization_endpoint: `${issuer}${START_PREFIX}/connect`,
      token_endpoint: `${issuer}${TOKEN_PATH}`,
      revocation_endpoint: `${issuer}${REVOKE_PATH}`,
      registration_endpoint: `${issuer}${REGISTER_PATH}`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  }
  return json({
    resource: `${issuer}${MCP_PATH}`,
    authorization_servers: [issuer],
    bearer_methods_supported: ["header"],
  });
}

/** Whether a browser page may be calling. No `Origin` is not a page; one that is not ours or a listed client's is refused. */
function originAllowed(req: Request, ctx: McpContext): boolean {
  const origin = req.headers.get("origin");
  if (origin === null || origin === ctx.issuer) return true;
  return ctx.deps.config.mcpClientHosts.some((host) => origin === `https://${host}`);
}

async function endpoint(req: Request, ctx: McpContext): Promise<Response> {
  if (!originAllowed(req, ctx)) return json({ error: "forbidden" }, 403);
  const header = req.headers.get("authorization") ?? "";
  const token = /^Bearer ([^ ]+)$/i.exec(header)?.[1] ?? null;
  const access = token === null ? null : await mcpAccess(ctx.deps, token);
  if (access === null) {
    const challenge = `Bearer resource_metadata="${ctx.issuer}${RESOURCE_METADATA}${MCP_PATH}"`
      + (token === null ? "" : `, error="invalid_token"`);
    return json({ error: "unauthenticated" }, 401, { "www-authenticate": challenge });
  }
  const wait = ctx.limitCalls(access.userId);
  if (wait !== null) return json({ error: "rate-limited" }, 429, { "retry-after": String(wait) });
  // Dated by the zone the person's phone last reported: an assistant's servers have no zone of theirs.
  const deps = await forAccount(ctx.deps, access.userId);
  const allowed = await assistantsAllowed(deps, access.userId);
  const server = createMcpHandler(() => toolServer(deps, access, ctx.limitBilled, allowed), {
    maxRequestBodySize: MAX_CALL_BYTES,
    onerror: (e) => console.error(`[eait] mcp: ${e.name}`),
  });
  if (req.method !== "POST") return server.fetch(req);
  const body = await boundedText(req, MAX_CALL_BYTES);
  if (body === null) return json({ error: "too large" }, 413);
  // The SDK runs every message of a batch, and the allowance above counted one.
  if (body.trimStart().startsWith("[")) return json({ error: "batch not supported" }, 400);
  const headers = new Headers(req.headers);
  headers.delete("content-length");
  return server.fetch(new Request(req.url, { method: "POST", headers, body }));
}
