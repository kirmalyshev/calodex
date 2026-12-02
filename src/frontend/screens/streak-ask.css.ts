// The streak ask's own styles (#3906). The sheet is first-meal.css.ts's `.fscrim`/`.fsheet`; what
// is in it is the app's onboarding/streak, board product/design/onboarding/ios/19c-streak.html,
// with its values ported from that board's onboarding/ios/cz.css: `.cz-h` for the ask, `.cz-opts`
// for the gap and spacing, `.cz-opt` and `.cz-opt.on` for the rows, and main.css's `.m` for the kg.

export const streakAskCss = `
/* .cz-h */
.sask .sask-h { display: block; margin: 0; font-size: 34px; font-weight: 700; letter-spacing: -.035em;
  line-height: 1.12; text-wrap: balance; }
/* .cz-opts: 16 apart, 32 under the ask — 22 of margin over \`.fsheet\`'s own 10 of gap. chat.css.ts's
   \`.opts\` is unscoped (the thread's starter rows) and this list is not one of those, so its width
   and indent are undone. */
.sask .opts.fstreak { align-self: stretch; width: auto; max-width: none; margin: 22px 0 0; gap: 16px; }
/* .cz-opt / .cz-opt.on: 68 tall, 20 radius, the hair ring and the soft drop; picked is the tint
   and the 2px accent ring, its words in the accent. */
.sask .opts.fstreak > .opt { height: 68px; gap: 12px; padding: 0 22px; border-radius: 20px;
  background: var(--surface); box-shadow: 0 0 0 1px var(--hair), 0 2px 6px -4px rgba(23,25,28,.12);
  font-size: 17px; font-weight: 600; }
.sask .opts.fstreak > .opt.sel { background: var(--accent-tint); box-shadow: 0 0 0 2px var(--accent);
  color: var(--accent); }
/* The kg at the row's end: \`.m\` (muted) on an unpicked row; on the picked one the board leaves
   it unclassed, so it takes the row's accent (muted on the tint would be 4.4:1, under AA). */
.sask .fstreak .opt .end { margin-left: auto; color: var(--muted); }
.sask .fstreak .opt.sel .end { color: var(--accent); }
`;
