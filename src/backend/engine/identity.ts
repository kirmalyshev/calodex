// Signing in with Apple or Google, and what that does to the account you already had.
//
// The interesting part is not verification (that is `auth/verify.ts`) — it is the five outcomes
// below. A nutrition app is used before it is signed into: someone photographs a meal, then logs
// in, and the meals they already logged must not evaporate. Equally, signing into an account that
// already exists must not quietly graft a stranger's data onto it.
//
// So: an ANONYMOUS session merges into the identity's account. A session that already carries a
// real identity does not — it just switches. That asymmetry is the whole design, and it is the
// reason `isAnonymous` exists rather than the code merging whenever two accounts meet.

import { PROVIDERS, signsIn } from "@eait/shared";
import type { AuthProviderResponse, Lang, LinkOutcome, Provider } from "@eait/shared";
import { AuthError, type IdentityVerifier, type VerifiedIdentity } from "../auth/verify.ts";
import { blankProfile, type ProfilePatch } from "../store.ts";
import type { EngineDeps } from "./deps.ts";
import { claimCode } from "./pairing.ts";
import { followNewestWeighIn, newestWeighIn } from "./weights.ts";
import { releaseHeldMessagesAfterAccess } from "./held-release.ts";

/**
 * An account is anonymous while `device` is the only thing that SIGNS ANYBODY IN to it.
 *
 * A `telegram` row is not a sign-in (`signsIn`), so it must not answer this question either way.
 * Counted as one, it made a device account with a connected bot read as real, and the first Apple
 * or Google sign-in then switched away from it instead of merging: the meals, the device and the
 * link all left behind on an account nothing downstream ever repairs, with the bot still writing
 * to it.
 */
export async function isAnonymous(deps: EngineDeps, userId: string): Promise<boolean> {
  const identities = await deps.store.listIdentities(userId);
  return identities.filter((i) => signsIn(i.provider)).every((i) => i.provider === "device");
}

export async function signInWithProvider(
  deps: EngineDeps,
  verifier: IdentityVerifier,
  provider: "apple" | "google",
  idToken: string,
  nonce: string | undefined,
  /** The account the caller is currently in, if they sent a bearer token. */
  currentUserId: string | null,
  /**
   * The language to BIRTH a new account in — the caller's best evidence, and used nowhere else.
   *
   * REQUIRED, with no `en` default, because a default here is invisible: four of the five outcomes
   * ignore this argument entirely, so a call site that forgot it goes on working for every
   * returning user and silently creates every new account in English. That is exactly what
   * happened — `/start` reads `Accept-Language` for its front door and then hands the browser to
   * Apple, and this function created the account with `"en"` hardcoded, which made German web
   * onboarding unreachable: the picker that would fix it lives behind the questions.
   *
   * AN ACCOUNT THAT ALREADY EXISTS IS NEVER RE-DECIDED. `users.lang` is the user's own setting
   * after the first screen, and a sign-in from a borrowed laptop is not a request to change it.
   */
  lang: Lang,
  /**
   * The sign-up consent (S8). `terms` is required — a call without it is refused before
   * the token is even verified, cheaply. Whichever account the person lands on carries the stamps:
   * the FIRST terms date stands (ieat-app#2806), the marketing date only when its box was ticked.
   */
  consent: { terms: boolean; marketing: boolean },
): Promise<AuthProviderResponse> {
  if (!consent.terms) throw new AuthError("terms-required");
  // Throws `AuthError` on anything wrong with the token. The route turns that into a 401 and logs
  // the reason; the reason never reaches the client, because it can echo the token.
  const verified = await verifier.verify(provider, idToken, nonce);
  return completeSignIn(deps, provider, verified, currentUserId, lang, consent);
}

/**
 * The five outcomes, on a subject that is already trusted (#569).
 *
 * `signInWithProvider` reaches this through the provider's signature-verified ID token;
 * `verifyEmailCode` reaches it with the address a live, single-use code just proved — the code IS
 * the verification, and by the time this runs the mail has already been spent. A third caller is
 * fine the day it can PROVE a subject; a parallel copy of the merge rules is not, which is why
 * the rest of the sign-in lives here and not in two providers' callers.
 */
export async function completeSignIn(
  deps: EngineDeps,
  provider: Provider,
  verified: VerifiedIdentity,
  currentUserId: string | null,
  lang: Lang,
  consent: { terms: boolean; marketing: boolean },
): Promise<AuthProviderResponse> {
  let existing = await deps.store.userIdForIdentity(provider, verified.subject);

  let userId: string;
  let outcome: LinkOutcome;
  let mergedMeals: number | undefined;

  if (currentUserId === null) {
    if (existing) {
      // A returning user on a new device. This is the case that makes signing in worth doing at
      // all — the account outlives the phone.
      userId = existing;
      outcome = "switched";
    } else {
      userId = await deps.store.createUser(lang);
      await deps.store.addIdentity(userId, provider, verified.subject);
      outcome = "created";
    }
  } else {
    // THE RESOLUTION CAN GO STALE (#1343): mergeUsers answers "into-gone" when the account the
    // identity named is deleted between the lookup and the merge's locks — and the identity's row
    // went with it (the cascade), so resolving again is the SAME decision on fresh state, taken
    // all over: it can land on nobody (`linked`), on this very session (a parallel sign-in already
    // attached it — `already`), or on another account (a merge, decided again: stale profile,
    // overlay and weigh-ins included). Bounded like the store's own grown-set retries: a target
    // that keeps vanishing is a bug to hear about, and the message names no id.
    decide: for (let attempt = 0; ; attempt++) {
      if (existing === null) {
        // Nothing claims this identity yet — attach it to whoever is asking. Works both for an
        // anonymous session (the common case) and for adding Google to an Apple account.
        await deps.store.addIdentity(currentUserId, provider, verified.subject);
        userId = currentUserId;
        outcome = "linked";
      } else if (existing === currentUserId) {
        userId = currentUserId;
        outcome = "already";
      } else if (await isAnonymous(deps, currentUserId)) {
        // The only merge we perform: anonymous data moves into the real account. The account id is
        // kept, not the session's — the RevenueCat app user id, entitlement, Health days, consent
        // history and pairing all hang on the one the identity already names (overseer's call, #85).
        //
        // THE PROFILE IS THE EXCEPTION, and it is field by field. When the existing account never
        // finished its own onboarding, the session's answers are the person's CURRENT intent — the
        // questions they answered a minute ago — so each answered field overwrites, while a field
        // only the stale account has stays. An ONBOARDED existing account wins wholesale instead
        // (§F 8): its answers are complete and the session's are dropped. The overlay is applied by
        // `mergeUsers` inside its own transaction, so a merge that is refused overlays nothing.
        let overlay: ProfilePatch | undefined;
        const stale = await deps.store.getProfile(existing);
        if (stale !== null && stale.onboarded_at === null) {
          const answered = await deps.store.getProfile(currentUserId);
          if (answered !== null) {
            overlay = {};
            const untouched = blankProfile(currentUserId, answered.lang) as unknown as Record<string, unknown>;
            for (const [k, v] of Object.entries(answered)) {
              // `user_id` is not a field, `lang` is never re-decided by a sign-in (above), and null
              // is "never answered", not an answer — the field only the stale account filled survives.
              // A field the SYSTEM filled is not an answer, so it is not copied, and `filled_fields`
              // itself is provenance, not a field (ieat-app#2676).
              // Nor is a value the row was BORN with (a switch still on, no restrictions yet), except that
              // no restrictions is an answer once the walk is complete.
              if (JSON.stringify(v) === JSON.stringify(untouched[k]) && !(k === "restrictions" && answered.onboarded_at !== null)) continue;
              if (k !== "user_id" && k !== "lang" && k !== "filled_fields" && v !== null
                && !(answered.filled_fields ?? []).includes(k)) {
                (overlay as Record<string, unknown>)[k] = v;
              }
            }
            // What the stale account filled stays filled, unless an answer just overwrote it.
            const staleFilled = stale.filled_fields ?? [];
            const kept = staleFilled.filter((f) => !(f in overlay!));
            if (kept.length !== staleFilled.length) overlay.filled_fields = kept;
          }
        }
        const [brought, held] = [await newestWeighIn(deps, currentUserId), await newestWeighIn(deps, existing)];
        const moved = await deps.store.mergeUsers(currentUserId, existing, overlay);
        if (moved === "into-gone") {
          // The target vanished under the resolution (see the loop comment): take the
          // same decision again on a fresh lookup — and only a few times before this
          // is declared a bug rather than a race.
          if (attempt >= 2) {
            throw new Error("completeSignIn: the identity's account was gone on every try");
          }
          existing = await deps.store.userIdForIdentity(provider, verified.subject);
          continue decide;
        }
        userId = existing;
        if (moved === "not-anonymous") {
          // The session gained a real identity between the read above and the merge (a link raced
          // it): two real accounts, so nothing is merged — the other branch's rule.
          outcome = "switched";
        } else if (moved === "gone") {
          // The anonymous account is already gone: a parallel sign-in from this session merged it
          // first, or an earlier attempt merged it and then failed after the merge (a retry). Either
          // way this one reports the same outcome. `merged` and not `switched`: the phone retags its outbox on `merged` and CLEARS
          // it on `switched`, and the second handler must not wipe the first one's unsent turns.
          outcome = "merged";
          mergedMeals = 0;
        } else {
          outcome = "merged";
          mergedMeals = moved;
          deps.analytics?.merge(existing, currentUserId);
          // The session's weigh-ins moved into the log, and the profile the plan is computed from
          // follows the newest trusted one. Run even when the session's entry is not newer: its overlay
          // answer may already have overwritten the surviving profile with an older or same-day weight,
          // and the merged log is the arbiter. The merge is committed, so a failure here is a log line.
          if (brought && (overlay?.weight_kg != null || !held || brought.date > held.date)) {
            await followNewestWeighIn(deps, existing).catch((e: unknown) => {
              console.error(`[eait] merged weight not followed: ${(e as Error)?.message ?? e}`);
            });
          }
          await releaseHeldMessagesAfterAccess(deps, existing);
        }
      } else {
        // Two accounts that both have real identities. Merging them is a decision with no safe
        // default — whose profile wins? whose targets? — so we sign into the one being presented and
        // leave the other exactly as it was. Nothing is destroyed and nothing is guessed.
        userId = existing;
        outcome = "switched";
      }
      break decide;
    }
  }

  // THE ADDRESS, ON WHICHEVER ACCOUNT THE BRANCHES ABOVE LANDED ON. After the branch and not
  // inside it, because four of the five outcomes can carry one and only two of them link anything
  // — a returning user (`switched`) adds no identity at all, and that is the ONLY path an account
  // linked before the scope was requested will ever take again.
  //
  // Absent means absent: Apple sends an address on the first authorization and never again, so a
  // token without one says nothing about the user and must not overwrite what is stored.
  //
  // IT NEVER FAILS THE SIGN-IN, the same rule the thread write follows and for a harder reason.
  // By the time this runs the account has been created, the identity linked, and — on the `merged`
  // path — the anonymous account's meals MOVED and its device identity dropped. All of that is
  // committed and none of it is repeatable. A throw here reaches `api/routes.ts` as something
  // other than an `AuthError`, so the client gets a 500 and "sign-in didn't complete", and the
  // retry lands on `switched` with the merge already done. For Apple that also spends the address
  // permanently: it arrives in the FIRST authorization and in no later one. An address is worth
  // less than the account it belongs to, so a store failure is logged and the turn continues.
  await recordEmail(deps, userId, provider, verified, outcome);

  // The consent stamps, on the account the person actually lands on — the surviving account when
  // an existing one won, the session's own when the identity attached. Unlike the address this is
  // NOT best-effort: it is the proof the tick happened, so a store failure fails the sign-in and a
  // retry lands on `switched`/`already` and writes it there.
  await deps.store.recordConsent(userId, consent);

  const token = await deps.store.issueToken(userId);
  const profile = await deps.store.getProfile(userId);

  return {
    token,
    userId,
    outcome,
    onboarded: profile?.onboarded_at !== null && profile !== null,
    ...(mergedMeals !== undefined ? { mergedMeals } : {}),
  };
}

/**
 * Store the address, and say so in the log when there was not one.
 *
 * THE ABSENT PATH IS LOGGED because nothing reads this column back. A client upgrade that stops
 * requesting the scope, a Google client whose grant changes, or Apple altering the verified-email
 * shape all land here as a silent false branch on a successful sign-in — and every Apple user who
 * signs in during that window spends their one first authorization and can never be asked again.
 * Only `created` and `linked` are worth a line: `switched` and `already` are the ordinary returning
 * user, whose token carries no Apple address by design and would otherwise log on every sign-in.
 */
async function recordEmail(
  deps: EngineDeps,
  userId: string,
  provider: Provider,
  verified: { subject: string; email?: string },
  outcome: LinkOutcome,
): Promise<void> {
  if (verified.email === undefined) {
    if (outcome === "created" || outcome === "linked") {
      console.warn(`[eait] ${provider} sign-in (${outcome}) carried no verified address`);
    }
    return;
  }
  try {
    await deps.store.setIdentityEmail(userId, provider, verified.subject, verified.email);
  } catch (e) {
    // Never the address itself in the log — it is the personal datum this whole change is about.
    console.error(`[eait] ${provider} address not stored: ${(e as Error)?.message ?? e}`);
  }
}

/**
 * Attach a Telegram user to the account a pairing code names — the bot's `/start <code>`.
 *
 * THE ONLY WAY A `telegram` IDENTITY IS MADE. The code was minted by a signed-in session for its
 * own account (`mintPairingCode`), so only the account's owner can hand one out, and the subject is
 * the `from.id` Telegram put on a private-chat update — never a chat id, never text in a message.
 *
 * A LINK ALREADY ON ANOTHER ACCOUNT MOVES, and that is the safe answer rather than the daring one.
 * A pairing code can be sent to somebody with a pretext, so a person can be talked into linking
 * their Telegram to a stranger's account; refusing to move it left that stranger receiving their
 * photos with nothing they could do about it, because there is no `/unlink` in the bot. Moving
 * needs BOTH halves at once — this Telegram account, and a code minted inside an authenticated
 * session of the account it moves to — so it takes strictly more than making the link did.
 * `store.moveIdentity` never deletes the account it moves off, whatever is left on it.
 *
 * `linked` is a new link or the same pair again; `moved` came off another account; `invalid` is
 * every code failure, as one answer. The code is spent either way.
 */
export async function linkTelegram(
  deps: EngineDeps,
  rawCode: string,
  telegramUserId: string,
): Promise<"linked" | "moved" | "invalid"> {
  const userId = await claimCode(deps, rawCode);
  if (userId === null) return "invalid";
  return deps.store.moveIdentity(userId, "telegram", telegramUserId);
}

/** What is linked to this account, for the settings screen. */
export async function identitiesFor(
  deps: EngineDeps,
  userId: string,
): Promise<{ provider: Provider; linkedAt: string }[]> {
  return deps.store.listIdentities(userId);
}

/**
 * Unlink one provider from the caller's own account (#246).
 *
 * THE SUBJECT COMES OUT OF THE STORE, never out of the request. The route knows a provider and the
 * caller's own `userId`; the subject is resolved from the account's own identities, so there is no
 * shape of body that could name somebody else's link. `removeIdentity` is scoped as well, which
 * makes it two independent reasons rather than one.
 *
 * `device` IS REFUSED. It is the anonymous credential the install was born with rather than
 * something a person linked, the settings list does not render it, and dropping it would leave a
 * signed-out session locked out of an account that still exists.
 *
 * REMOVING THE LAST WAY IN ERASES THE ACCOUNT — that is `removeIdentity`'s own rule and it is one
 * atomic step, so nothing can interleave between "is anything else linked" and the delete. It is
 * left alone deliberately: a paired browser session is NOT an identity and does not count as "this
 * account is reachable", which was decided when #209 was designed. What is added here is that the
 * caller is TOLD, so a phone holding a session for an account that no longer exists finds out from
 * the answer rather than from the next 401.
 */
export async function unlinkIdentity(
  deps: EngineDeps,
  userId: string,
  provider: string,
): Promise<{ ok: true; deleted: boolean; identities: { provider: Provider; linkedAt: string }[] }
  | { ok: false; reason: "unsupported-provider" | "not-linked" }> {
  if (provider === "device" || !(PROVIDERS as readonly string[]).includes(provider)) {
    return { ok: false, reason: "unsupported-provider" };
  }
  const subject = await deps.store.identitySubject(userId, provider as Provider);
  if (subject === null) return { ok: false, reason: "not-linked" };

  const outcome = await deps.store.removeIdentity(userId, provider as Provider, subject);
  // `not-found` is a concurrent delivery having got there first — Apple's revocation notification
  // reaches the same method. Nothing was removed and nothing was deleted, and the account is in the
  // state the caller asked for either way.
  if (outcome === "not-found") return { ok: false, reason: "not-linked" };
  return {
    ok: true,
    deleted: outcome === "account-deleted",
    identities: outcome === "account-deleted" ? [] : await deps.store.listIdentities(userId),
  };
}

/**
 * How far an event may predate the link it names before it is treated as a copy of an old message.
 *
 * A real revocation always happens after the sign-in it revokes, so this margin exists only for
 * clock skew between Apple and this server. Five minutes is far beyond any plausible drift, and
 * what it gives up is narrow: a user who revokes and then re-links within five minutes while a
 * delivery is still being retried gets the fresh link torn down. Erring the other way — refusing a
 * genuine revocation because our clock runs fast — leaves a session alive that somebody asked to
 * end, and that is the failure this whole endpoint exists to prevent.
 */
const STALE_MARGIN_MS = 5 * 60 * 1000;

/**
 * Sign in with Apple was revoked for this subject, or the Apple Account behind it was deleted.
 *
 * ONE function for both, because the consequence is identical: that identity can never
 * authenticate here again. Apple's guidance for receiving the notification is to sign the user
 * out, so this ends every session the account has anywhere — not the one that happens to be in
 * front of us, because there is no request in front of us at all.
 *
 * The account itself survives IF something else can still reach it (a Google identity, or the
 * device it started on). If nothing can, it is deleted: an account nobody will ever open again,
 * holding what somebody typed about their kidneys, is special-category data kept with no basis
 * and no way for its owner to ask for it back. That test and that deletion are ONE store call, for
 * the reason its port comment gives — asked as two, a second delivery lands between them and
 * erases an account a device could still reach.
 *
 * AN EVENT OLDER THAN THE LINK IT NAMES IS IGNORED. Apple's notifications carry no expiry, and its
 * deliveries are neither ordered nor once-only, so a redelivery of a revocation the user has since
 * undone arrives looking exactly like a fresh one. Applied, it tears down a link that was
 * re-granted after the revocation — and on an account whose only way in is Apple, it erases
 * everything logged since. This is the rule `putEntitlement` and `weight_measured_at` already
 * enforce elsewhere: apply an event only when it is newer than what is stored. An event with no
 * usable time is applied, because a revocation that cannot be ordered is still a revocation and
 * refusing it would leave the session alive.
 *
 * THE ORDER IS THE OTHER CORRECTNESS PROPERTY, because there is no transaction spanning these
 * calls and Apple's answer to a 500 is to send the message again. The `identities` row is the
 * lookup key this function resolves through, so whatever destroys it goes LAST: revoking tokens
 * first is idempotent, and a redelivery after any failure resolves the same account and repeats
 * the sequence. Dropping the identity first instead would leave the retry resolving nothing,
 * answering 200, and the session the user revoked alive — silently, since the log would read
 * exactly like an unknown subject. `identity.test.ts` fails each step in turn and asserts the
 * redelivery finishes the job.
 *
 * ONE WINDOW IS LEFT OPEN, deliberately, and it is worth describing accurately. BETWEEN the token
 * revocation and the removal the identity row is still there, so a sign-in landing in that gap
 * resolves the ORIGINAL account and mints a fresh session for it — reviving exactly the access the
 * revocation just ended. AFTER the removal, the same sign-in instead creates a new, empty account
 * for the same subject (`signInWithProvider` above), which holds nothing.
 *
 * Both need an Apple ID token minted before the revocation — they live minutes and Apple publishes
 * no revocation list — landing inside a window measured in milliseconds. Folding these two writes
 * into one transaction would NARROW the first case and not close it: the sign-in's own read and its
 * token insert are not serialized against this either, so a token issued from a read taken before
 * the commit survives regardless. Closing it means the sign-in path locking the identity row, which
 * is more machinery than this is worth.
 *
 * `subject` is the ONE user-identifying value in this engine that did not come from a session. It
 * is safe because it arrived inside a signature-verified message from Apple — see
 * `api/apple-notifications.ts` — and because an unknown one resolves to no account and does
 * nothing. Nothing here creates a user.
 */
export async function revokeAppleIdentity(
  deps: EngineDeps,
  subject: string,
  /** Apple's `event_time`, in epoch milliseconds, or null when it did not send a usable one. */
  eventTimeMs: number | null,
): Promise<"unknown" | "stale" | "unlinked" | "deleted"> {
  const identity = await deps.store.identityFor("apple", subject);
  if (identity === null) return "unknown";

  const linkedAt = Date.parse(identity.linkedAt);
  if (eventTimeMs !== null && Number.isFinite(linkedAt) && eventTimeMs + STALE_MARGIN_MS < linkedAt) {
    return "stale";
  }

  await deps.store.revokeTokensFor(identity.userId);
  await deps.store.revokeMcpConnections(identity.userId);

  // `not-found` is a concurrent delivery having removed the row first. Nothing left to do, and
  // nothing to report differently: the identity is gone either way.
  const removed = await deps.store.removeIdentity(identity.userId, "apple", subject);
  return removed === "account-deleted" ? "deleted" : "unlinked";
}
