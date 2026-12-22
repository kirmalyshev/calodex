import { currentBrand, fill } from "@eait/shared";
import { CONNECT_COPY as COPY } from "../connect-copy.ts";
import { wtop } from "./board.ts";
import { escape, shell } from "./shell.ts";

/**
 * The consent page (#1180): who is asking, what every assistant can do, and where the answer goes.
 */
export interface ConnectView {
  client: string;
  /** Where the browser goes next: a host, or null for a program on this computer. */
  target: string | null;
  /** The signed-in address, or null when the provider gave none. */
  account: string | null;
  /** Whose account that is, carried by the form: the browser may be signed in as somebody else by then. */
  userId: string;
  /** The authorization request, carried by the form and judged again when it comes back. */
  request: string;
  action: string;
}

export function connect(v: ConnectView): string {
  const brand = currentBrand().name;
  const heading = fill(COPY.heading, { client: v.client, brand });
  const lead = v.account === null
    ? fill(COPY.leadNoAddress, { client: v.client })
    : fill(COPY.lead, { client: v.client, account: v.account });
  return shell(heading, `${wtop()}
<div class="wmain one"><div class="wcol">
<div class="sup">
<h1>${escape(heading)}</h1>
<p class="sub">${escape(lead)}</p>
<form method="post" action="${escape(v.action)}">
<input type="hidden" name="request" value="${escape(v.request)}">
<input type="hidden" name="account" value="${escape(v.userId)}">
<div class="consent">
<p>${escape(COPY.can)}</p>
<p>${escape(fill(COPY.privacy, { client: v.client }))}</p>
<p>${escape(v.target === null ? COPY.returnsLocal : fill(COPY.returns, { target: v.target }))}</p>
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

/**
 * After Allow or Don't allow: sends the browser on to the client. A PAGE AND NOT A REDIRECT, because a
 * browser holds every later hop of a form's redirect to `form-action`, and some clients' own addresses
 * redirect again. It also keeps the code out of an access log's `Location`.
 */
export function connectLeaving(client: string, location: string): string {
  const heading = fill(COPY.leavingHeading, { client });
  return shell(heading, `${wtop()}
<meta http-equiv="refresh" content="0;url=${escape(location)}">
<div class="wmain one"><div class="wcol">
<div class="sup">
<h1>${escape(heading)}</h1>
<a class="cta p" href="${escape(location)}">${escape(COPY.leavingLink)}</a>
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
