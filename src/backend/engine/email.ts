// Sign-in by email: a six-digit code as the credential, and nothing else new (#569).
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// WHAT THIS IS, AND WHAT IT DELIBERATELY IS NOT
//
// A third provider beside Apple and Google. The code is the whole identity proof: whoever reads
// the inbox reads the account, so the code is drawn, stored and spent like a credential — CSPRNG,
// sha256 at rest, timing-safe compare, ten minutes, single use, five wrong tries burn it.
//
// The ADDRESS is the subject, trimmed and lowercased, and `identities` keys on it exactly like a
// provider `sub`. It is NEVER joined to an `identities.email` recorded off an Apple or Google
// sign-in: private relay makes the match unreliable, and a match would hand that account to
// whoever controls the inbox. An address on two providers is two accounts — by design, not by
// accident. Nothing here looks an account up by address, and the 204 the send route gives is the
// same answer either way, so the route cannot enumerate one.
//
// The five sign-in outcomes are `completeSignIn`'s, reached with the subject the code proved —
// not a second copy of them.
// ─────────────────────────────────────────────────────────────────────────────────────────────

import type { AuthProviderResponse, Lang } from "@eait/shared";
import type { Config } from "../config.ts";
import { timingSafeEqual } from "../auth/timingsafe.ts";
import { hashToken } from "../auth/tokens.ts";
import { AuthError } from "../auth/verify.ts";
import type { EngineDeps } from "./deps.ts";
import { completeSignIn } from "./identity.ts";

/** How long a code is worth typing — a security parameter, like `PAIR_TTL_MS`, not a setting. */
export const EMAIL_CODE_TTL_MS = 10 * 60_000;
/** A send refused inside this window after the last one — the countdown the client shows. */
export const EMAIL_RESEND_SEC = 60;
/** Wrong tries before a code is burnt. Six digits is a million codes; five is not a guess, it is a typo. */
export const EMAIL_CODE_ATTEMPTS = 5;

/**
 * What the store is ever asked about. Everything else — stray whitespace, a trailing dot in the
 * local part a person typed, case — is normalised before it reaches here, because the subject is
 * the address and two spellings of one inbox are one account.
 */
export const EMAIL_ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** The address's one stored form: trimmed and lowercased, the subject `identities` keys on. */
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

/**
 * The store-review address (eait#713): on only when BOTH settings are set, and only for that exact
 * address. Its code is `storeReviewCode`, never mailed, never burnt — a reviewer locked out by five
 * typos fails the review. What bounds guessing it is `STORE_REVIEW_WRONG_PER_HOUR`, counted across
 * every peer, because the `auth` limit is per network address and a guesser has many.
 */
export const isStoreReviewer = (config: Pick<Config, "storeReviewEmail" | "storeReviewCode">, email: string): boolean =>
  config.storeReviewEmail !== "" && config.storeReviewCode !== "" && normalizeEmail(email) === config.storeReviewEmail;

/** Wrong store-review codes per hour, from anybody, before that sign-in refuses until the hour rolls. */
export const STORE_REVIEW_WRONG_PER_HOUR = 10;

// ponytail: in process memory, keyed on the config object (one per process, one per test router):
// a restart or a second replica forgives, like `api/ratelimit.ts`. Into the store if traffic splits.
const reviewWrong = new WeakMap<object, { count: number; startedAt: number }>();

/** Seconds until the store-review sign-in takes a code again, or null when it does now. */
function reviewLockedFor(config: object, at: number): number | null {
  const w = reviewWrong.get(config);
  if (!w || at - w.startedAt >= 60 * 60_000 || w.count < STORE_REVIEW_WRONG_PER_HOUR) return null;
  return Math.ceil((w.startedAt + 60 * 60_000 - at) / 1000);
}

function recordReviewWrong(config: object, at: number): void {
  const w = reviewWrong.get(config);
  if (!w || at - w.startedAt >= 60 * 60_000) reviewWrong.set(config, { count: 1, startedAt: at });
  else w.count++;
  // Visible, so a guessing run shows in the log. No code, no address, no peer.
  console.warn(`[eait] store-review sign-in: wrong code (${reviewWrong.get(config)!.count} of ${STORE_REVIEW_WRONG_PER_HOUR} this hour)`);
}

/**
 * Six digits from a CSPRNG, without modulo bias.
 *
 * `value % 1_000_000` over a raw uint32 favours the first ~967,296 codes by a factor of about
 * one part in 4,300 — small enough that nobody would notice, and exactly the kind of bias the
 * pairing code's ALPHABET comment says a second copy of the arithmetic eventually produces.
 * Rejection to a multiple of a million makes every code equally likely; the bound accepts
 * ~99.98% of draws.
 */
export function newEmailCode(): string {
  const LIMIT = 4_294_000_000; // the largest multiple of 1e6 below 2^32
  const buf = new Uint32Array(1);
  let v: number;
  do {
    crypto.getRandomValues(buf);
    v = buf[0]!;
  } while (v >= LIMIT);
  return String(v % 1_000_000).padStart(6, "0");
}

/**
 * Mint a code for `email`, superseding whatever the address had, and send it.
 *
 * Null on accept — the mail is on its way — or the seconds to wait when the send was refused by
 * either bound the store enforces: the per-recipient hourly cap (`config.emailCodesPerHour`) and
 * the resend window (`EMAIL_RESEND_SEC`). The caller's own per-address allowance is the ROUTE's,
 * spent before this is ever called — same division as the OAuth callback.
 *
 * The mail goes out AFTER the row lands. The other order is worse: a mail that left while the
 * insert failed is a code nobody can ever spend, and a send refused after the row landed is a
 * code a resend fixes. A mail provider that THROWS reaches the route as a 500 — the row stays
 * live for the retry, and the failure is logged instead of silently answering 204 over a mail
 * that never went out.
 */
export async function sendEmailCode(
  deps: EngineDeps,
  rawEmail: string,
  lang: Lang,
): Promise<number | null> {
  const email = normalizeEmail(rawEmail);
  if (isStoreReviewer(deps.config, email)) return null;
  const code = newEmailCode();
  const codeHash = await hashToken(code);
  const wait = await deps.store.putEmailCode(
    email,
    codeHash,
    Date.now() + EMAIL_CODE_TTL_MS,
    { perHour: deps.config.emailCodesPerHour, perDay: deps.config.emailCodesPerDay, resendSec: EMAIL_RESEND_SEC },
  );
  if (wait !== null) return wait;
  try {
    await deps.mail.sendSignInCode(email, code, lang);
  } catch (e) {
    // The mail never left, so the send costs nothing (calodex_app#3917): kept, its row held the
    // resend window and an hourly send, and every retry was a 429 for a code nobody received.
    // The route still answers the failure; a retry now sends at once.
    await deps.store.unsendEmailCode(email, codeHash).catch((err: unknown) => {
      console.error("[eait] email code unsend failed:", err);
    });
    throw e;
  }
  return null;
}

/**
 * Spend a code and sign the address in.
 *
 * `code-wrong` is a live code the hash did not match — the fifth one burns it. `code-dead` is no
 * live row at all: expired, used, burnt, superseded, or never sent — one answer for all of them,
 * the same shape `claimPairingCode` chose and for the same reason.
 *
 * On the spend's success the address goes through `completeSignIn` like a verified `sub`:
 * `currentUserId` is the session the caller already holds (anonymous → merged, real → linked or
 * switched), and `consent` is what the sign-up screen collected. The route enforces `terms` first,
 * cheaply — same shape as the OAuth routes.
 */
export async function verifyEmailCode(
  deps: EngineDeps,
  rawEmail: string,
  rawCode: string,
  currentUserId: string | null,
  lang: Lang,
  consent: { terms: boolean; marketing: boolean },
): Promise<AuthProviderResponse | { kind: "code-wrong" | "code-dead" } | { kind: "rate-limited"; wait: number }> {
  if (!consent.terms) throw new AuthError("terms-required");
  const email = normalizeEmail(rawEmail);
  if (isStoreReviewer(deps.config, email)) {
    const at = Date.now();
    const wait = reviewLockedFor(deps.config, at);
    if (wait !== null) return { kind: "rate-limited", wait };
    const ok = timingSafeEqual(await hashToken(rawCode.trim()), await hashToken(deps.config.storeReviewCode));
    if (!ok) {
      recordReviewWrong(deps.config, at);
      return { kind: "code-wrong" };
    }
  } else {
    const spent = await deps.store.spendEmailCode(email, await hashToken(rawCode.trim()), EMAIL_CODE_ATTEMPTS);
    if (spent !== "ok") return { kind: spent === "wrong" ? "code-wrong" : "code-dead" };
  }
  // The address IS the verified subject, and `identities.email` gets it too — `recordEmail`
  // inside `completeSignIn` stores it exactly as a provider-vouched address, which this one is.
  // The code is spent, and a throw after this point (consent write, merge) would strand the user
  // behind the resend window with a code that proved the address. Give it back and rethrow.
  // The restore is its own statement after the throw, not part of the failed work: if the process
  // dies between the two, the code stays spent (the old behaviour); and a request replayed while it
  // is restored simply signs the same address in again, which is what a retry is.
  try {
    return await completeSignIn(
      deps, "email", { provider: "email", subject: email, email },
      currentUserId, lang, consent,
    );
  } catch (e) {
    if (!isStoreReviewer(deps.config, email)) {
      // Logged by name only: the error text can carry the address.
      await deps.store.restoreEmailCode(email, await hashToken(rawCode.trim())).catch((r: unknown) => {
        console.error(`[eait] email code not restored after a failed sign-in: ${(r as Error)?.name ?? "error"}`);
      });
    }
    throw e;
  }
}
