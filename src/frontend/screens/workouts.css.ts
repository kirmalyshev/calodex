// The Workouts screen: one phone-width column under the top bar, the rows and card the app's own.
export const workoutsCss = `
.wks { width: 100%; max-width: 390px; margin: 0 auto; }
.wks .wkt { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.wks .wkt h1 { margin: 0; }
.wks .ib.ghost { visibility: hidden; }
.wks .wkh { font-size: 15px; font-weight: 600; margin: 0 0 4px; }
.wks .wkh + p { margin: 0; }
.wks .card .cta { margin-top: 14px; }
.wks .wkscan { display: flex; align-items: center; gap: 16px; margin-top: 14px; }
.wks .wkscan p { margin: 0; }
.wks .wkqr { width: 132px; height: 132px; flex: none; border-radius: 8px; }
.wks .wkfig { display: flex; align-items: baseline; gap: 4px; margin: 4px 0; }
.wks svg.pgraph { display: block; }
.wks .wkr { font-size: 17px; font-weight: 700; letter-spacing: -.01em; margin: 20px 0 10px; }
.wks .meal .ph.chat .wkicon { color: var(--accent); }
.wks .wkl .meal { content-visibility: auto; contain-intrinsic-size: auto 80px; }
`;
