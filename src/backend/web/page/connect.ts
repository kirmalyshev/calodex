import { currentBrand, fill, type McpScope } from "@eait/shared";
import { CONNECT_COPY as COPY } from "../connect-copy.ts";
import { wtop } from "./board.ts";
import { escape, shell } from "./shell.ts";

/**
 * The consent page (#1180): who is asking, what for, and where the answer goes. `diary:read` starts
 * ticked and `diary:write` does not: changing the diary is the choice a person makes, not the one they miss.
 */
export interface ConnectView {
  client: string;
  /** The host the name is vouched for by. */
  host: string;
  /** Where the browser goes next: a host, or null for a program on this computer. */
  target: string | null;
  /** The signed-in address, or null when the provider gave none. */
  account: string | null;
  scopes: readonly McpScope[];
  /** The authorization request, carried by the form and judged again when it comes back. */
  request: string;
  action: string;
}

export function connect(v: ConnectView): string {
  const brand = currentBrand().name;
  const heading = fill(COPY.heading, { client: v.client, brand });
  const lead = v.account === null
    ? fill(COPY.leadNoAddress, { client: v.client, host: v.host })
    : fill(COPY.lead, { client: v.client, host: v.host, account: v.account });
  return shell(heading, `${wtop()}
<div class="wmain one"><div class="wcol">
<div class="sup">
<h1>${escape(heading)}</h1>
<p class="sub">${escape(lead)}</p>
<form method="post" action="${escape(v.action)}">
<input type="hidden" name="request" value="${escape(v.request)}">
<div class="consent">
${v.scopes.map((s) =>
  `<label><input type="checkbox" name="scope" value="${s}"${s === "diary:read" ? " checked" : ""}><span>${escape(COPY.scopes[s])}</span></label>`,
).join("\n")}
<p>${escape(fill(COPY.privacy, { client: v.client }))}</p>
<p>${escape(fill(COPY.returns, { target: v.target ?? COPY.thisComputer }))}</p>
</div>
<button class="cta p" type="submit" name="decision" value="allow">${escape(COPY.allow)}</button>
<button class="cta s" type="submit" name="decision" value="deny">${escape(COPY.deny)}</button>
</form>
</div>
</div></div>
`, "en", "ob");
}

/** Asked by somebody without a subscription. No Allow, and nothing goes back to the assistant. `pay` is null where no web app is served. */
export function connectSubscribe(client: string, pay: string | null): string {
  const heading = COPY.subscribeHeading;
  return shell(heading, `${wtop()}
<div class="wmain one"><div class="wcol">
<div class="sup">
<h1>${escape(heading)}</h1>
<p class="sub">${escape(fill(COPY.subscribe, { brand: currentBrand().name, client }))}</p>
${pay === null ? "" : `<a class="cta p" href="${escape(pay)}">${escape(COPY.seePlans)}</a>`}
</div>
</div></div>
`, "en", "ob");
}

const REFUSED = {
  unlisted: [COPY.unlistedHeading, COPY.unlisted],
  invalid: [COPY.invalidHeading, COPY.invalid],
  "too-many": [COPY.tooManyHeading, COPY.tooMany],
} as const;

/** A request this server will not act on. No link back: the address it came with is not one we trust. */
export function connectRefused(reason: keyof typeof REFUSED): string {
  const brand = currentBrand().name;
  const [heading, text] = REFUSED[reason];
  return shell(heading, `${wtop()}
<div class="wmain one"><div class="wcol">
<div class="sup">
<h1>${escape(heading)}</h1>
<p class="sub">${escape(fill(text, { brand }))}</p>
</div>
</div></div>
`, "en", "ob");
}
