// Which store-management sentence the web Subscription panel shows. The source is the server's;
// an unknown one keeps the historical Apple sentence rather than guessing a second meaning.

import type { YouCopy } from "../shared/app/you-copy.ts";
import type { SubscriptionSource } from "../shared/entitlement.ts";

export function subscriptionSourceNote(copy: YouCopy, source: SubscriptionSource | null | undefined): string {
  if (source === "web") return copy.subscriptionOnWeb;
  if (source === "play_store") return copy.web.subscriptionWithGoogle;
  return copy.web.subscriptionWithApple;
}
