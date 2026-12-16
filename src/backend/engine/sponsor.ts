// GitHub Sponsors (calodex_app#4521): each new monthly sponsor gets one fresh code of their tier's
// kind, 2 months or 1 year. Sponsor codes are their own table, not `promo_codes`: redeeming one
// does not use up the account's one campaign code, and no campaign rule applies to it.

import type { SponsorCode } from "../store.ts";
import type { EngineDeps } from "./deps.ts";

/** The days a monthly tier is owed, or null below the first tier. */
export const sponsorDays = (dollars: number): number | null => (dollars >= 25 ? 365 : dollars >= 5 ? 60 : null);

// No 0/O/1/I: the code is typed by hand from a mail. Exactly 32 long, so five bits pick one evenly.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = (days: number): string =>
  `SPONSOR${days === 365 ? "1Y" : "2M"}-${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => ALPHABET[b & 31]).join("")}`;

// Public text: a change needs the owner's yes.
export const sponsorMail = (code: string, days: number): string => [
  "Thank you for sponsoring Calodex on GitHub.",
  `Your code gives you ${days === 365 ? "1 year" : "2 months"} of Calodex:`,
  code,
  "To use it, open https://calodex.app/start, answer the questions, then choose Redeem code on the offer. Sign in there to use the same account in the app.",
].join("\n\n");

/**
 * The sponsor's public address. The webhook payload carries none, and GitHub shows one only to an
 * authenticated call, so with no token every sponsor goes to the operator.
 */
async function publicEmail(deps: EngineDeps, login: string): Promise<string | null> {
  if (deps.githubEmail) return deps.githubEmail(login);
  if (deps.config.githubSponsorsToken === "") return null;
  const res = await fetch(`https://api.github.com/users/${encodeURIComponent(login)}`, {
    headers: { authorization: `Bearer ${deps.config.githubSponsorsToken}`, "user-agent": "calodex" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`github answered ${res.status}`);
  return ((await res.json()) as { email?: string | null }).email || null;
}

/**
 * Issue (or find) the sponsor's code for this tier and send it once. The code goes to the sponsor's
 * public address, else to the operator, who passes it on: GitHub has no message API. `false` means a
 * send failed and the delivery should be redelivered. No code is ever logged.
 */
export async function grantSponsor(deps: EngineDeps, sponsorId: string, login: string, days: number): Promise<boolean> {
  const row: SponsorCode | null = await deps.store.issueSponsorCode({ sponsorId, login, days, code: newCode(days) });
  if (row === null || row.sentTo !== null) return true;
  // With no mail provider nothing is sent and nothing is marked: the admin list holds the code.
  if (deps.config.mailProvider !== "resend") return true;
  try {
    // A failed lookup (expired token, rate limit) goes to the operator: GitHub does not redeliver.
    const email = await publicEmail(deps, login).catch((e: Error) => {
      console.error(`[eait] no email for sponsor ${login}: ${e.message}`);
      return null;
    });
    if (email !== null) {
      await deps.mail.sendAlert(email, "Your Calodex code for sponsoring", sponsorMail(row.code, days));
    } else if (deps.config.alertEmail !== "") {
      await deps.mail.sendAlert(deps.config.alertEmail, `GitHub sponsor ${login}: send their code`,
        `No email for the new sponsor ${login} from GitHub. Send them this code (${days} days): ${row.code}`);
    } else {
      return true;
    }
    await deps.store.sponsorCodeSent(row.code, email ?? deps.config.alertEmail);
    return true;
  } catch (e) {
    console.error(`[eait] sponsor code for ${login} was not sent: ${(e as Error).message}`);
    return false;
  }
}
