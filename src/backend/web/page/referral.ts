// Refer a friend's invite page (#899): what a friend's link opens. Board: `web/ob-referral-invite.html`.

import type { Lang } from "@eait/shared";
import { brandSvg } from "@eait/shared/ui/icons";
import { currentBrand } from "@eait/shared";
import { pageCopyFor } from "../copy.ts";
import { ctaLink, ctaSubmit, dash, say, wtop } from "./board.ts";
import { escape, shell } from "./shell.ts";

export interface InviteView {
  /** The App Store listing with `ct=referral`, or null when this host names none. */
  appStore: string | null;
  /** `/start?ref=<code>`, or null when this host has no web sign-up. */
  start: string | null;
  lang: Lang;
}

/** The invite page: one page on a phone and a desktop; both buttons are plain links. */
export function invite(v: InviteView): string {
  const c = pageCopyFor(v.lang);
  const app = v.appStore === null ? ""
    : ctaLink(v.appStore, c.inviteApp, "p");
  const web = v.start === null ? "" : ctaLink(v.start, c.inviteWeb, v.appStore === null ? "p" : "s");
  return shell(c.inviteTitle, `${wtop()}
<div class="wmain one"><div class="wcol mid"><div class="invite">
${say([c.inviteHeading])}
<p class="muted-sub">${escape(c.inviteLead)}</p>
<div class="wctas">${app}${web}</div>
</div></div></div>
`, v.lang, "ob");
}

