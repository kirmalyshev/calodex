// The words of the consent page (#1180). ENGLISH ONLY WHILE THE `mcp.server` SWITCH IS OFF: the other
// languages arrive with the settings screen, in one wording for both, before it is turned on.

export const CONNECT_COPY = {
  heading: "Connect {client} to {brand}?",
  lead: "{client} wants to work with your diary. You are signed in as {account}.",
  leadNoAddress: "{client} wants to work with your diary.",
  can: "It will be able to see your meals, targets and weight, and to add, change or delete meals.",
  privacy: "What you allow is sent to {client}, and their privacy terms apply to it. You can disconnect at any time.",
  returns: "You will go back to {target}.",
  /** A local app's name cannot be checked, so the page says what the person can. */
  returnsLocal: "You will go back to the app on this computer that opened this page. Allow this only if you just started it yourself.",
  /** After the answer, for the moment before the browser moves on. */
  leavingHeading: "Going back to {client}",
  leavingLink: "Continue",
  allow: "Allow",
  deny: "Don't allow",
  subscribeHeading: "AI assistants need a subscription",
  subscribe: "Subscribe to {brand}, then add it in {client} again. Nothing was shared.",
  seePlans: "See plans",
  unlistedHeading: "This assistant can't be connected",
  unlisted: "{brand} only connects assistants it knows. Nothing was shared.",
  tooManyHeading: "Too many tries",
  tooMany: "Wait an hour, then connect {brand} from your assistant again. Nothing was shared.",
  invalidHeading: "This connection request didn't work",
  invalid: "The request was incomplete or came from the wrong address. Nothing was shared. Go back to your assistant and add {brand} again.",
} as const;
