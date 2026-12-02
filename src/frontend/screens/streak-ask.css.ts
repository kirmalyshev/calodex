// The streak ask's own styles (#3906) — the sheet is first-meal.css.ts's `.fscrim`/`.fsheet`; the
// rows are the app's onboarding/streak (board 19c-streak, `cz.css` `.cz-opt`): 20px cards 16px
// apart, the picked one tinted, the kg at the row's end.

export const streakAskCss = `
/* chat.css.ts's \`.opts\` is unscoped (the thread's starter rows); this list is not one of those. */
.opts.fstreak { align-self: stretch; width: auto; max-width: none; margin: 16px 0 0; gap: 16px; }
.opts.fstreak > .opt { min-height: 68px; padding: 0 22px; border-radius: 20px; font-size: 17px; font-weight: 600; }
.opts.fstreak > .opt.sel { background: var(--accent-tint); box-shadow: 0 0 0 2px var(--accent); color: var(--accent); }
.fstreak .opt .end { margin-left: auto; font-weight: 500; color: var(--muted); }
.fstreak .opt.sel .end { color: var(--accent); }
`;
