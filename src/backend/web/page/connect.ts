import { currentBrand, dockLabel, fill, payCopyFor, type FreeDays, type Lang } from "@eait/shared";
import { connectCopyFor } from "../connect-copy.ts";
import { pageCopyFor } from "../copy.ts";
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
  lang: Lang;
}

export function connect(v: ConnectView): string {
  const COPY = connectCopyFor(v.lang);
  const brand = currentBrand().name;
  const heading = fill(COPY.heading, { client: v.client, brand });
  return shell(heading, `${wtop()}
<div class="wmain one"><div class="wcol">
<div class="sup conn">
<h1>${escape(heading)}</h1>
${v.account === null ? "" : `<p class="sub">${escape(fill(COPY.lead, { account: v.account }))}</p>`}
<form method="post" action="${escape(v.action)}">
<input type="hidden" name="request" value="${escape(v.request)}">
<input type="hidden" name="account" value="${escape(v.userId)}">
<div class="card">
<p class="can">${escape(COPY.can)}</p>
<p>${escape(fill(COPY.privacy, { client: v.client }))}</p>
<p>${escape(v.target === null ? COPY.returnsLocal : fill(COPY.returns, { target: v.target }))}</p>
</div>
<button class="cta p" type="submit" name="decision" value="allow">${escape(COPY.allow)}</button>
<button class="cta s" type="submit" name="decision" value="deny">${escape(COPY.deny)}</button>
</form>
</div>
</div></div>
`, v.lang, "ob");
}

/** Asked by somebody without a subscription. No Allow, and nothing goes back to the assistant. `pay` is null where no web app is served. */
export function connectSubscribe(client: string, pay: string | null, lang: Lang, free: FreeDays): string {
  const COPY = connectCopyFor(lang);
  const heading = COPY.subscribeHeading;
  return shell(heading, `${wtop()}
<div class="wmain one"><div class="wcol">
<div class="sup conn">
<h1>${escape(heading)}</h1>
<p class="sub">${escape(fill(COPY.subscribe, { brand: currentBrand().name, client }))}</p>
${pay === null ? "" : `<a class="cta p" href="${escape(pay)}">${escape(dockLabel(payCopyFor(lang), null, free))}</a>`}
</div>
</div></div>
`, lang, "ob");
}

/**
 * After Allow or Don't allow: sends the browser on to the client. A PAGE AND NOT A REDIRECT, because a
 * browser holds every later hop of a form's redirect to `form-action`, and some clients' own addresses
 * redirect again. It also keeps the code out of an access log's `Location`.
 */
export function connectLeaving(client: string, location: string, lang: Lang): string {
  const heading = fill(connectCopyFor(lang).leavingHeading, { client });
  return shell(heading, `${wtop()}
<meta http-equiv="refresh" content="0;url=${escape(location)}">
<div class="wmain one"><div class="wcol">
<div class="sup conn">
<h1>${escape(heading)}</h1>
<a class="cta p" href="${escape(location)}">${escape(pageCopyFor(lang).continueLabel)}</a>
</div>
</div></div>
`, lang, "ob");
}

const REFUSED = {
  unlisted: ["unlistedHeading", "unlisted"],
  invalid: ["invalidHeading", "invalid"],
  "too-many": ["tooManyHeading", "tooMany"],
} as const;

/** A request this server will not act on. No link back: the address it came with is not one we trust. */
export function connectRefused(reason: keyof typeof REFUSED, lang: Lang): string {
  const COPY = connectCopyFor(lang);
  const brand = currentBrand().name;
  const [heading, text] = [COPY[REFUSED[reason][0]], COPY[REFUSED[reason][1]]];
  return shell(heading, `${wtop()}
<div class="wmain one"><div class="wcol">
<div class="sup conn">
<h1>${escape(heading)}</h1>
<p class="sub">${escape(fill(text, { brand }))}</p>
</div>
</div></div>
`, lang, "ob");
}
