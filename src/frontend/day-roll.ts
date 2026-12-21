// Home stays open across midnight: today moves, and a screen looking at today moves with it. A past
// day somebody opened stays open.
export const rollDay = (at: { today: string; viewing: string }, now: string): { today: string; viewing: string } =>
  now === at.today ? at : { today: now, viewing: at.viewing === at.today ? now : at.viewing };
