// Connecting an AI assistant to an account (#1180, docs/mcp.md): the OAuth 2.1 half of the MCP server.
//
// One rule decides the shape of every refusal: UNTIL THE CLIENT AND ITS REDIRECT ADDRESS ARE BOTH
// VERIFIED, NOTHING IS SENT TO THAT ADDRESS. Those refusals are a page the person reads. Only after
// that is a refusal the client's to hear, as a redirect.

import { MCP_SCOPES, isMcpScope, type ConnectionsResponse, type McpScope } from "@eait/shared";
import { hashToken, newSessionToken } from "../auth/tokens.ts";
import { timingSafeEqual } from "../auth/timingsafe.ts";
import { clientListed, redirectAllowed, type McpClient, type McpClients } from "../mcp/clients.ts";
import type { McpAccess, McpTokenPair } from "../store.ts";
import type { EngineDeps } from "./deps.ts";
import { assistantsAllowed } from "./entitlement.ts";
import { switchOn } from "./switches.ts";

/** The endpoint itself. `${origin}${MCP_PATH}` is the resource every token is for. */
export const MCP_PATH = "/mcp";

const CODE_TTL_MS = 60 * 1000;
const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A refresh token presented again this soon is a client that lost the answer, not a thief. */
const REFRESH_GRACE_MS = 30 * 1000;
/** base64url of a SHA-256: what an S256 challenge always is. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export const mcpEnabled = (deps: EngineDeps): Promise<boolean> => switchOn(deps, "mcp.server");

export interface McpAuthorization {
  client: McpClient;
  redirectUri: string;
  scopes: McpScope[];
  challenge: string;
  state: string | null;
}

export type McpAuthorizationResult =
  | { kind: "ok"; request: McpAuthorization }
  /** Not verified: said on our own page. */
  | { kind: "refused"; reason: "unlisted" | "invalid" }
  /** Verified, and wrong in some other way: said to the client. */
  | { kind: "redirect"; location: string };

/** One value, or null when it is absent, empty or sent twice — which of two would count is a guess. */
const one = (params: URLSearchParams, name: string): string | null => {
  const all = params.getAll(name);
  return all.length === 1 && all[0] !== "" ? all[0]! : null;
};

/** The client's address with the answer on it. `iss` names this server (RFC 9207). */
function answer(redirectUri: string, issuer: string, state: string | null, fields: Record<string, string>): string {
  const to = new URL(redirectUri);
  for (const [k, v] of Object.entries(fields)) to.searchParams.set(k, v);
  if (state !== null) to.searchParams.set("state", state);
  to.searchParams.set("iss", issuer);
  return to.toString();
}

/** Whether the request names a client this server would serve. Answerable before anybody signs in. */
export const mcpClientListed = (deps: EngineDeps, params: URLSearchParams): boolean =>
  clientListed(deps.config, one(params, "client_id") ?? "");

/** Judge an authorization request. Run again on the consent POST: the form's copy is the browser's word. */
export async function readMcpAuthorization(
  deps: EngineDeps, clients: McpClients, issuer: string, params: URLSearchParams,
): Promise<McpAuthorizationResult> {
  if (!mcpClientListed(deps, params)) return { kind: "refused", reason: "unlisted" };
  const client = await clients(one(params, "client_id")!);
  const redirectUri = one(params, "redirect_uri");
  if (client === null || redirectUri === null || !redirectAllowed(deps.config, client, redirectUri)) return { kind: "refused", reason: "invalid" };

  const state = one(params, "state");
  const wrong = (error: string): McpAuthorizationResult =>
    ({ kind: "redirect", location: answer(redirectUri, issuer, state, { error }) });
  if (one(params, "response_type") !== "code") return wrong("unsupported_response_type");
  const challenge = one(params, "code_challenge");
  if (one(params, "code_challenge_method") !== "S256" || challenge === null || !CHALLENGE.test(challenge)) return wrong("invalid_request");
  if (params.has("resource") && one(params, "resource") !== `${issuer}${MCP_PATH}`) return wrong("invalid_target");
  const asked = one(params, "scope");
  const scopes = asked === null ? [...MCP_SCOPES] : MCP_SCOPES.filter((s) => asked.split(" ").includes(s));
  if (scopes.length === 0) return wrong("invalid_scope");
  return { kind: "ok", request: { client, redirectUri, scopes, challenge, state } };
}

/** Where the browser goes after a "no". */
export const denyMcpAuthorization = (issuer: string, r: McpAuthorization): string =>
  answer(r.redirectUri, issuer, r.state, { error: "access_denied" });

/**
 * Where the browser goes after a "yes": the client, with a code. `ticked` is what the person left on,
 * and can only narrow what the client asked for. Nothing ticked is a "no".
 */
export async function allowMcpAuthorization(
  deps: EngineDeps, userId: string, issuer: string, r: McpAuthorization, ticked: readonly string[],
): Promise<string> {
  const scopes = r.scopes.filter((s) => ticked.includes(s));
  if (scopes.length === 0) return denyMcpAuthorization(issuer, r);
  const code = newSessionToken();
  await deps.store.putMcpCode(userId, await hashToken(code), {
    clientId: r.client.id, clientName: r.client.name, scopes,
    redirectUri: r.redirectUri, challenge: r.challenge, expiresAt: Date.now() + CODE_TTL_MS,
  });
  return answer(r.redirectUri, issuer, r.state, { code });
}

export interface McpTokens {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}
/** OAuth's own error words (RFC 6749 §5.2, RFC 8707). Never says which check failed. */
export type McpTokenError = { error: "invalid_request" | "invalid_client" | "invalid_grant" | "invalid_target" | "unsupported_grant_type" };

async function mint(): Promise<{ access: string; refresh: string; pair: McpTokenPair }> {
  const [access, refresh] = [newSessionToken(), newSessionToken()];
  const now = Date.now();
  return { access, refresh, pair: {
    accessHash: await hashToken(access), accessExpiresAt: now + ACCESS_TTL_MS,
    refreshHash: await hashToken(refresh), refreshExpiresAt: now + REFRESH_TTL_MS,
  } };
}

/** `POST /oauth/token`: a code, or a refresh token, for a new pair. */
export async function mcpToken(deps: EngineDeps, issuer: string, form: URLSearchParams): Promise<McpTokens | McpTokenError> {
  const clientId = one(form, "client_id");
  if (clientId === null) return { error: "invalid_request" };
  if (!clientListed(deps.config, clientId)) return { error: "invalid_client" };
  if (form.has("resource") && one(form, "resource") !== `${issuer}${MCP_PATH}`) return { error: "invalid_target" };

  const tokens = await mint();
  const issued = (scopes: readonly McpScope[]): McpTokens => ({
    access_token: tokens.access, token_type: "Bearer", expires_in: ACCESS_TTL_MS / 1000,
    refresh_token: tokens.refresh, scope: scopes.join(" "),
  });

  switch (one(form, "grant_type")) {
    case "authorization_code": {
      const [code, redirectUri, verifier] = [one(form, "code"), one(form, "redirect_uri"), one(form, "code_verifier")];
      if (code === null || redirectUri === null || verifier === null || !VERIFIER.test(verifier)) return { error: "invalid_request" };
      // Spent before it is judged: a code tried with the wrong verifier is a code somebody else has.
      const grant = await deps.store.spendMcpCode(await hashToken(code));
      if (grant === null || grant.clientId !== clientId || grant.redirectUri !== redirectUri) return { error: "invalid_grant" };
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      if (!timingSafeEqual(Buffer.from(digest).toString("base64url"), grant.challenge)) return { error: "invalid_grant" };
      const id = await deps.store.openMcpConnection(grant.userId, grant, tokens.pair);
      console.log(`[eait] mcp connected: account ${grant.userId}, connection ${id}, scopes ${grant.scopes.join(" ")}`);
      return issued(grant.scopes);
    }
    case "refresh_token": {
      const refresh = one(form, "refresh_token");
      if (refresh === null) return { error: "invalid_request" };
      const access = await deps.store.refreshMcpConnection(await hashToken(refresh), clientId, tokens.pair, REFRESH_GRACE_MS);
      return access === null ? { error: "invalid_grant" } : issued(access.scopes);
    }
    default:
      return { error: "unsupported_grant_type" };
  }
}

/** `POST /oauth/revoke` (RFC 7009). Says nothing about whether the token existed. */
export async function revokeMcpToken(deps: EngineDeps, form: URLSearchParams): Promise<void> {
  const [token, clientId] = [one(form, "token"), one(form, "client_id")];
  if (token !== null && clientId !== null) await deps.store.revokeMcpToken(await hashToken(token), clientId);
}

/** The account behind a request at `/mcp`. A host taken off the list ends the access it had given. */
export async function mcpAccess(deps: EngineDeps, token: string): Promise<McpAccess | null> {
  const access = await deps.store.mcpAccess(await hashToken(token));
  return access !== null && clientListed(deps.config, access.clientId) ? access : null;
}

export async function connections(deps: EngineDeps, userId: string, issuer: string): Promise<ConnectionsResponse> {
  return {
    url: (await assistantsAllowed(deps, userId)) ? `${issuer}${MCP_PATH}` : null,
    connections: (await deps.store.mcpConnections(userId)).map((c) => ({
      id: c.id, name: c.clientName, host: new URL(c.clientId).hostname, scopes: c.scopes.filter(isMcpScope),
      connectedAt: new Date(c.createdAt).toISOString(), lastUsedAt: new Date(c.lastUsedAt).toISOString(),
    })),
  };
}

/** Null when the id is not one of this account's connections. */
export async function disconnect(deps: EngineDeps, userId: string, id: string, issuer: string): Promise<ConnectionsResponse | null> {
  if (!(await deps.store.revokeMcpConnection(userId, id))) return null;
  console.log(`[eait] mcp disconnected: account ${userId}, connection ${id}`);
  return connections(deps, userId, issuer);
}
