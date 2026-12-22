// Who an AI assistant says it is (#1180, docs/mcp.md): its Client ID Metadata Document.
//
// THE `client_id` IS A URL A STRANGER TYPED, AND THIS SERVER FETCHES IT. What makes that safe is the
// host list: nothing outside `config.mcpClientHosts` is ever requested, so the server cannot be sent
// to an internal address, and a page on somebody's own domain cannot call itself "Claude" on our
// consent screen. The other rules here narrow what a listed host can do by accident.

import { z } from "zod";
import type { Config } from "../config.ts";
import { normalizePromptText } from "../llm/prompt.ts";

export interface McpClient {
  id: string;
  name: string;
  redirectUris: string[];
}

export type McpClients = (clientId: string) => Promise<McpClient | null>;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const FETCH_TIMEOUT_MS = 5_000;
const MAX_DOCUMENT_BYTES = 64 * 1024;
const CACHE_MS = 60 * 60 * 1000;
const CACHE_MAX = 100;

const Document = z.object({
  client_id: z.string(),
  client_name: z.string(),
  redirect_uris: z.array(z.string()).min(1).max(50),
  token_endpoint_auth_method: z.string().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});

/**
 * Cursor publishes a document like the others, but versions of it only know how to register. Those are
 * answered with that document's address, so there is nothing to store and nobody else to register.
 */
const CURSOR = "https://cursor.com/oauth/mcp-client.json";
const CURSOR_REDIRECTS = ["http://localhost:8787/callback", "https://www.cursor.com/agents/mcp/oauth/callback"];

/** `POST /oauth/register`: Cursor's client for the addresses asked for, or null when none is Cursor's. */
export function registered(config: Pick<Config, "mcpClientHosts">, asked: unknown): McpClient | null {
  if (!Array.isArray(asked) || !clientListed(config, CURSOR)) return null;
  const redirectUris = CURSOR_REDIRECTS.filter((r) => asked.includes(r));
  return redirectUris.length === 0 ? null : { id: CURSOR, name: "Cursor", redirectUris };
}

/** Whether a `client_id` names a document on a listed host. No request is made to find out. */
export function clientListed(config: Pick<Config, "mcpClientHosts">, clientId: string): boolean {
  if (!URL.canParse(clientId) || clientId.length > 500) return false;
  const u = new URL(clientId);
  // `href` equality refuses every second spelling of one address: a dot segment, a default port, an
  // upper-case host. The document must repeat this string exactly, so there is only one.
  return u.protocol === "https:" && u.port === "" && u.username === "" && u.password === "" && u.hash === ""
    && u.pathname !== "/" && u.href === clientId && config.mcpClientHosts.includes(u.hostname);
}

/** No `[::1]`: no client on the list returns there. */
const LOOPBACK = new Set(["localhost", "127.0.0.1"]);

/**
 * Whether `asked` is one of the client's registered addresses. EXACT, with the one exception the
 * OAuth specs make: a program on the person's own machine listens on whatever port it was given, so
 * on a loopback address the port alone is ignored.
 *
 * AND A WEB ADDRESS IS ON A LISTED HOST TOO. A document on a listed host is trusted for its name, not
 * for sending codes anywhere: a host that lets its users publish files must not be a way around the list.
 */
export function redirectAllowed(config: Pick<Config, "mcpClientHosts">, client: McpClient, asked: string): boolean {
  if (!URL.canParse(asked)) return false;
  const a = new URL(asked);
  if (a.hash !== "" || a.username !== "" || a.password !== "") return false;
  if (a.protocol === "https:") return config.mcpClientHosts.includes(a.hostname) && client.redirectUris.includes(asked);
  if (a.protocol !== "http:" || !LOOPBACK.has(a.hostname)) return false;
  return client.redirectUris.some((r) => {
    if (!URL.canParse(r)) return false;
    const b = new URL(r);
    return b.protocol === "http:" && b.hostname === a.hostname && b.pathname === a.pathname && b.search === a.search;
  });
}

/** A body as text, or null once it passes `max` bytes: `content-length` is the sender's word. */
export async function boundedText(from: Pick<Response, "body">, max: number): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of from.body ?? []) {
    size += chunk.byteLength;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function mcpClients(config: Pick<Config, "mcpClientHosts">, fetchFn: Fetch = fetch): McpClients {
  const cache = new Map<string, { client: McpClient; until: number }>();
  return async (clientId) => {
    if (!clientListed(config, clientId)) return null;
    const hit = cache.get(clientId);
    if (hit !== undefined && Date.now() < hit.until) return hit.client;
    try {
      const res = await fetchFn(clientId, {
        headers: { accept: "application/json" },
        // A redirect could leave the listed host, which is the only thing that makes this fetch safe.
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.status !== 200) throw new Error(`status ${res.status}`);
      if (!/^application\/([\w.-]+\+)?json\b/.test(res.headers.get("content-type") ?? "")) throw new Error("not a JSON document");
      const text = await boundedText(res, MAX_DOCUMENT_BYTES);
      if (text === null) throw new Error("document too large");
      const doc = Document.parse(JSON.parse(text));
      if (doc.client_id !== clientId) throw new Error("client_id does not match its address");
      // We authenticate a client by PKCE alone, so one that can only sign its requests is not served.
      const methods = [doc.token_endpoint_auth_method ?? "none", ...(doc.token_endpoint_auth_methods_supported ?? [])];
      if (!methods.includes("none")) throw new Error("not a public client");
      const client: McpClient = {
        id: clientId,
        name: normalizePromptText(doc.client_name, 60) || new URL(clientId).hostname,
        redirectUris: doc.redirect_uris,
      };
      if (cache.size >= CACHE_MAX) cache.clear();
      cache.set(clientId, { client, until: Date.now() + CACHE_MS });
      return client;
    } catch (e) {
      console.error(`[eait] mcp client document refused (${new URL(clientId).hostname}): ${(e as Error)?.message ?? e}`);
      return null;
    }
  };
}
