// The web application, as its own process on its own port.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// #423. This used to live in the backend (`backend/web/app.ts`), which served the page and the
// bundle alongside its API. The reason given was the nonce below — a strict Content-Security-Policy
// needs a value that differs on every response, and only something generating the response can
// produce one. That argument rules out Caddy's `file_server`; it never said the generator had to be
// the API. The landing page has been its own image, its own container and its own port since it
// existed, and this is the same shape: three applications, three deploys, one origin composed at
// the edge.
//
// WHAT THIS PROCESS SERVES, IN FULL: `/` (the shell), `/app.js` (the bundle), `/health`. Caddy's
// `@app` matcher sends it those and nothing else — `/api`, `/start` and `/admin` are the backend's
// on the same hostname — so everything else here answers 404 rather than a catch-all shell that
// would mask an edge which had stopped routing.
//
// OFF UNLESS BUILT. No bundle on disk means the shell and the bundle answer 404, the same shape
// `/admin`, `/start` and the purchase webhook take when they are not configured. `/health` still
// answers, because it is asked whether this PROCESS is alive; a healthcheck that also demanded a
// build would restart the container forever over a missing file and read as a crash.
//
// The bundle is read ONCE, at first request, and kept. It is one file that changes only when the
// image does.
// ─────────────────────────────────────────────────────────────────────────────────────────────

import { currentBrand } from "../../shared/brand.ts";
import { lightVars } from "../../shared/palette.ts";
import { fontFaces, motionCss } from "../../shared/design.ts";
import { brandSvg, iconCss } from "../../shared/ui/icons.ts";
import { BOOT_SHINE, bootShineCss, bootShineSvg } from "../../shared/ui/boot-shine.ts";
import { kitCss } from "../../shared/ui/kit.ts";
// The one `<style>` block is COMPOSED (#87): the shell's own styles in `../shell.css.ts`, then one
// string per surface from `screens/<surface>.css.ts`, so a W-package owns its surface's CSS the way
// it owns its screen. The generated parts stay interpolations — `lightVars`, `fontFaces`,
// `motionCss`, `iconCss` — from `shared`, never retyped into a string here.
import { shellCss } from "../shell.css.ts";
import { todayCss } from "../screens/today.css.ts";
import { chatCss } from "../screens/chat.css.ts";
import { logCss } from "../screens/log.css.ts";
import { youCss } from "../screens/you.css.ts";
import { mealCss } from "../screens/meal.css.ts";
import { firstMealCss } from "../screens/first-meal.css.ts";
import { progressCss } from "../screens/progress.css.ts";
import { payCss } from "../screens/pay.css.ts";
import { milestonesCss } from "../screens/milestones.css.ts";
import { streakAskCss } from "../screens/streak-ask.css.ts";
import { workoutsCss } from "../screens/workouts.css.ts";

/**
 * The loading screen never outlives the app (calodex_app#5236): a bundle that did not load, or threw
 * before its first frame, leaves the page as it was without the tile. Inline, because the failure
 * it answers is the bundle's.
 */
const BOOT_GUARD =
  `document.documentElement.classList.add("js");const gone=(e)=>{if(e.target===window||e.target instanceof HTMLScriptElement||e.type==="unhandledrejection")document.getElementById("boot")?.remove()};` +
  `addEventListener("error",gone,true);addEventListener("unhandledrejection",gone)`;

/** Where `bun run build` in this workspace puts the bundle. The only default; tests pass their own. */
export const DEFAULT_BUNDLE_PATH = new URL("../dist/main.js", import.meta.url);

export const SHELL_PATH = "/";
export const BUNDLE_PATH = "/app.js";
export const WORKER_PATH = "/sw.js";
export const HEALTH_PATH = "/health";
export const MEDAL_PATH = /^\/medals\/(\d{2}-[a-z0-9-]+)\.webp$/;

/** Slot 0's port. Every other slot derives its own — `src/scripts/dev-env.ts` owns that arithmetic. */
export const DEFAULT_PORT = 8485;

const notFound = () => new Response(JSON.stringify({ error: "not found" }), {
  status: 404,
  headers: { "content-type": "application/json" },
});

/**
 * The page.
 *
 * No inline script and no inline event handler — every line of behaviour is in the bundle, which is
 * a separate request carrying the same nonce. The one inline `<style>` carries it too, so the
 * policy never needs `'unsafe-inline'` for either.
 */
/** The bundle's PostHog key, or nothing. Outside `shell` because that document holds no backtick. */
const posthogMeta = (key: string): string => key === "" ? "" : '<meta name="eait-posthog" content="' + key + '">\n';

const healthLinkMeta = (on: boolean): string => on ? '<meta name="eait-health-link" content="1">\n' : "";

function shell(nonce: string, posthogKey: string, healthLink: boolean): string {
  return `<!doctype html>
<!-- The shell ships as "en" and the client rewrites it the moment the profile lands
     (document.documentElement.lang). It cannot be right here: this file is static and is served
     before anybody is identified. What matters is that it does not STAY wrong — a screen reader
     picks a voice from this attribute. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${currentBrand().name}</title>
<!-- The mark, on this origin: the backend answers /icon.svg, /apple-touch-icon.png and
     /favicon.ico before resolveUserId - in dev the proxy below forwards them, and at the edge the
     deploy tree names the same three paths to the backend (kirmalyshev-org/calodex_app, PR 5052).
     The empty data: icon this replaced existed because an unlinked
     /favicon.ico request was an anonymous 401 in the console on every load.
     (No backticks in this file's HTML: the document is one template literal.) -->
<link rel="icon" href="/favicon.ico" sizes="64x64">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
${posthogMeta(posthogKey)}${healthLinkMeta(healthLink)}<style nonce="${nonce}">
/* THE TOKENS COME FROM shared/palette.ts, not from this file. The app, the landing page and the
   /start flow all draw from that one copy, and a fourth set of hexes here is a fourth thing to
   keep in step. Imported by RELATIVE path, like dayBudget and copy.ts (#608). */
:root { ${lightVars}
  /* The same pair /start declares (backend/web/page.ts): the register's one family under the
     system stack, so a fallback reads like a fallback and not like a second design. */
  --sans: "Montserrat", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, Roboto, Helvetica, Arial, sans-serif;
  --display: "Montserrat", var(--sans);
}
/* LIGHT, ALWAYS — the landing's rule, settled for this surface too (web onboarding, #825): both surfaces
   are light and neither consults the OS, so there is no dark half of this stylesheet to keep in
   step. The tokens' dark block stays in shared/palette.ts for the app, not for this page. */
/* THE ONE TYPEFACE is /start's own, from /start's own route: the backend serves the files kept
   once in shared/assets/fonts (backend/web/page.ts), and the edge puts /start/* on this same
   origin — so font-src 'self' is all the CSP needs and nothing is fetched from anyone else. */
${fontFaces("/start/assets/fonts")}
${shellCss}
${todayCss}
${chatCss}
${logCss}
${youCss}
${mealCss}
${firstMealCss}
${progressCss}
${payCss}
${milestonesCss}
${streakAskCss}
${workoutsCss}
/* The register's icon set, generated (#79): .ico plus an .i-<name> mask class per icon, the
   same file the boards render with — never a glyph retyped into this page. */
${iconCss()}
/* The W1 component kit (#88): one generated string, the same one /start interpolates. */
${kitCss()}
${motionCss()}
${bootShineCss()}
</style>
</head>
<body>
<div id="boot" aria-hidden="true"><div>${brandSvg("eait", { size: BOOT_SHINE.size })}${bootShineSvg("boot")}</div></div>
<script nonce="${nonce}">${BOOT_GUARD}</script>
<div id="app"></div>
<script nonce="${nonce}" src="${BUNDLE_PATH}" type="module"></script>
</body>
</html>`;
}

export interface WebAppOptions {
  /** The bundle this process serves. A test points at one it wrote. */
  bundlePath?: URL;
  /**
   * PostHog's public project key (`EAIT__FRONTEND__POSTHOG_KEY`), handed to the bundle in a meta
   * tag. Unset is no analytics. Events go to `/ingest` on THIS origin and the edge forwards them to
   * PostHog's EU host, so `connect-src 'self'` holds.
   */
  posthogKey?: string;
  /**
   * `EAIT__FRONTEND__HEALTH_LINK=1` (calodex_app#5101): the empty Workouts card links to the iPhone
   * app. Off until the app build that opens `calodex.app/health` is in the store.
   */
  healthLink?: boolean;
  /**
   * DEVELOPMENT ONLY, and unset in production.
   *
   * On a laptop there is no Caddy, so this origin is two ports rather than one: the page comes from
   * here and every relative `/api/v1/*` call it makes would arrive here too, where there is no API.
   * With this set, everything that is not one of the three paths above is forwarded to the backend,
   * which is exactly what the edge does in production — including keeping the browser's Host, see
   * `proxy` below.
   *
   * The alternatives are both worse. An absolute `http://127.0.0.1:8484` in the client makes it
   * cross-origin, which is what `connect-src 'self'` and the absent CORS headers exist to forbid,
   * and it would be a second code path that only development ever runs. Running Caddy locally makes
   * `./dev up` need Docker before it can show a page.
   */
  backendOrigin?: string;
}

/**
 * The web application, bound to one bundle on disk.
 *
 * A FACTORY RATHER THAN A MODULE-LEVEL CACHE, so a test can point at a bundle it wrote instead of
 * depending on whether somebody ran a build first — which would make the same test assert two
 * different things on two machines. The file is read once, on the first request that needs it, and
 * kept: it is one file that changes only when the image does.
 */
export function createWebApp(options: WebAppOptions = {}) {
  const bundlePath = options.bundlePath ?? DEFAULT_BUNDLE_PATH;
  const backendOrigin = (options.backendOrigin ?? "").replace(/\/$/, "");
  // Only a PUBLIC project key reaches the page: a personal `phx_` key is a secret, and the shape
  // check is also what makes interpolating it into an attribute safe.
  const posthogKey = /^phc_[A-Za-z0-9]+$/.test(options.posthogKey ?? "") ? options.posthogKey! : "";
  interface Bundle { text: string; gzip: Uint8Array; etag: string }
  let loaded: Promise<Bundle | null> | undefined;

  // Read once, and the gzip and the etag once with it: the file changes only when the image does,
  // so neither is ever stale for a request that arrives after this resolved.
  const bundle = (): Promise<Bundle | null> => loaded ??= (async () => {
    const file = Bun.file(bundlePath);
    if (!(await file.exists())) return null;
    const text = await file.text();
    return { text, gzip: Bun.gzipSync(text), etag: `"${Bun.hash(text).toString(16)}"` };
  })();

  /**
   * Forward a request the backend owns, the way the edge does.
   *
   * THE HOST HEADER IS PASSED THROUGH, and that is the load-bearing line. `routes.ts` answers
   * `/start` with a 301 to `EAIT__BACKEND__PUBLIC_WEB_URL` whenever the request arrived on a
   * different host — which is how the API's name sends a phone to the browser's name. Rewriting
   * the Host to the backend's own port makes that condition true on every proxied request, so the
   * backend redirects to this port, the browser comes back, and the two bounce until Chrome gives
   * up. Caddy forwards the original Host; so does this.
   *
   * `redirect: "manual"` because `/start` ends in a 303 the BROWSER has to take, carrying the
   * Set-Cookie of the hop before it. `accept-encoding` is dropped because this hop would decompress
   * a response and forward the header claiming otherwise.
   *
   * The body is buffered rather than streamed. That is a development-only cost on a request whose
   * ceiling is one meal's photos, and `duplex: "half"` is the alternative — a flag whose support
   * differs between runtimes for a code path production never executes.
   */
  const proxy = async (req: Request, url: URL): Promise<Response> => {
    const headers = new Headers(req.headers);
    // Stated rather than inherited. `Bun.serve` builds `req.url` FROM the Host header, so on a real
    // request this writes back the value that is already there; without it, `fetch` supplies the
    // backend's own address and the redirect above fires.
    headers.set("host", url.host);
    headers.delete("accept-encoding");
    // ONE REQUEST, ONE SOCKET. `fetch` pools keep-alive connections, and the backend retires an
    // idle one on its own clock: a request that draws a socket the server is mid-way through
    // closing dies ECONNRESET without the server ever seeing it — the navigation the browser
    // asked for is gone, and the spec waiting on that page times out (ieat-app#2759). `close`
    // governs this hop only; on loopback a handshake is what certainty costs.
    headers.set("connection", "close");
    const method = req.method;
    const body = method === "GET" || method === "HEAD" ? undefined : await req.arrayBuffer();
    const res = await fetch(`${backendOrigin}${url.pathname}${url.search}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      redirect: "manual",
    });
    // Hop-by-hop, and the hop is over: the answer above says nothing about the browser's socket.
    res.headers.delete("connection");
    return res;
  };

  const fetchHandler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const { pathname } = url;

    // First, and independent of whether anything was ever built: this answers for the PROCESS.
    if (pathname === HEALTH_PATH) return new Response("ok\n", {
      headers: { "content-type": "text/plain; charset=utf-8" },
    });

    // The service worker, built beside the bundle. Never cached past a revalidation: the browser
    // re-fetches a worker script itself, and a stale one is a push handler nobody can replace.
    if (pathname === WORKER_PATH && req.method === "GET") {
      const file = Bun.file(new URL("sw.js", bundlePath));
      if (!(await file.exists())) return notFound();
      return new Response(file, {
        headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" },
      });
    }

    // The medal images, from `static/medals` — a name is matched against the directory's own
    // pattern, never joined from the request, so no path can climb out of it.
    const medal = MEDAL_PATH.exec(pathname);
    if (medal !== null && req.method === "GET") {
      const file = Bun.file(new URL(`../static/medals/${medal[1]}.webp`, import.meta.url));
      if (!(await file.exists())) return notFound();
      return new Response(file, {
        headers: { "content-type": "image/webp", "cache-control": "public, max-age=86400" },
      });
    }

    if (pathname === SHELL_PATH || pathname === BUNDLE_PATH) {
      const file = await bundle();
      if (file === null) return notFound();

      if (req.method === "GET" && pathname === BUNDLE_PATH) {
        // `no-cache` means store-but-revalidate, and the etag is what the revalidation is AGAINST —
        // a 304 and one header round trip on every load, which is what makes keeping the unhashed
        // filename safe: a stale bundle can never be served, and a fresh one costs the browser a
        // conditional GET rather than the whole body. `vary` keeps a shared cache from handing the
        // gzipped representation to a client that never offered to decompress it.
        const headers: Record<string, string> = {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-cache",
          etag: file.etag,
          vary: "accept-encoding",
        };
        if (req.headers.get("if-none-match") === file.etag) {
          return new Response(null, { status: 304, headers });
        }
        if (req.headers.get("accept-encoding")?.includes("gzip")) {
          return new Response(file.gzip, {
            headers: { ...headers, "content-encoding": "gzip" },
          });
        }
        return new Response(file.text, { headers });
      }

      if (req.method === "GET" && pathname === SHELL_PATH) {
        const nonce = crypto.randomUUID();
        return new Response(shell(nonce, posthogKey, options.healthLink === true), {
          headers: {
            "content-type": "text/html; charset=utf-8",
            // `default-src 'none'` and then only what this page actually uses. NO `'unsafe-inline'`:
            // the whole reason the shell is generated rather than served from disk is to be able to
            // say that. `connect-src` is `self` alone, which is what makes the "call /api relative,
            // never api.eait.fit" rule enforced by the browser rather than by good intentions.
            "content-security-policy": [
              "default-src 'none'",
              `script-src 'nonce-${nonce}'`,
              `style-src 'nonce-${nonce}'`,
              "img-src 'self' data:",
              // Montserrat comes off the backend's own /start/assets route — same origin here.
              "font-src 'self'",
              "connect-src 'self'",
              "worker-src 'self'",
              "base-uri 'none'",
              // Nothing here posts a form. `/start` does, and it is a different document.
              "form-action 'none'",
              "frame-ancestors 'none'",
            ].join("; "),
            "referrer-policy": "no-referrer",
            "x-frame-options": "DENY",
          },
        });
      }

      return notFound();
    }

    if (backendOrigin !== "") return await proxy(req, url);
    return notFound();
  };

  return { fetch: fetchHandler };
}

if (import.meta.main) {
  const port = Number(process.env.EAIT__FRONTEND__PORT ?? DEFAULT_PORT);
  // 127.0.0.1 on a laptop; the container sets 0.0.0.0, which inside one means "reachable by the
  // other containers on this network", not "reachable by the internet" — compose publishes no port
  // for this service and Caddy is the only route in.
  const hostname = process.env.EAIT__FRONTEND__HOST ?? "127.0.0.1";
  const app = createWebApp({
    backendOrigin: process.env.EAIT__FRONTEND__BACKEND_ORIGIN ?? "",
    posthogKey: process.env.EAIT__FRONTEND__POSTHOG_KEY ?? "",
    healthLink: process.env.EAIT__FRONTEND__HEALTH_LINK === "1",
  });
  const server = Bun.serve({ port, hostname, fetch: app.fetch });
  console.log(`[eait-web] ${server.url}`);
  // A deploy recreates this container (ieat-app#3108). Without a handler bun dies on the signal and
  // cuts every page in flight; `stop()` lets them finish while Caddy holds new ones for the next.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, async () => {
      try {
        await server.stop();
      } finally {
        process.exit(0);
      }
    });
  }
}
