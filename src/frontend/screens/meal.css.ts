// The meal surface's styles (Register P's W6, #93) — web/meal.html's master-detail pair and the
// delete board's header row, dialog and menu drawn over it. Only what the kit doesn't already
// carry: the two columns, the split card, the popped menu, the overlays, the gone state.

export const mealCss = `
/* The master-detail pair — the day's list at 400 px, the meal card in the wider column, over the
   shell's one-column main. */
.mdetail{display:grid;grid-template-columns:400px minmax(0,1fr);gap:24px;align-items:start}
.mdetail .wcol{min-width:0}
.mdetail .lab{display:block;margin-bottom:12px}
.mlist .meal.sel{margin-left:-12px;margin-right:-12px;padding-left:12px;padding-right:12px;
  background:var(--accent-tint);border-radius:var(--r-card)}

/* The detail card: padding 0, the header row across the top, then photo | sheet at 1fr 1fr. */
.mdet{padding:0;overflow:hidden;display:flex;flex-direction:column}
/* The pane's own first row — X and the ⋯ menu inside the card, nothing over the photo
   (web/meal.html): the boards dropped the strip header. */
.mctl{margin-bottom:2px}
.mctl .ib{width:36px;height:36px;flex-basis:36px}
.mctl .ib[disabled]{opacity:.45;pointer-events:none}
/* The queued meal's step list (web/log-queue-meal.html) — the boards' .qs rows. */
.msteps{padding:6px 16px}
.qs{display:flex;align-items:center;gap:12px;padding:11px 0;font-size:15px;font-weight:500;color:var(--muted)}
.qs+.qs{border-top:1px solid var(--hair)}
.qs>i{width:22px;height:22px;border-radius:11px;flex:0 0 22px;display:flex;align-items:center;justify-content:center;border:2px solid var(--line);font-size:12px;font-weight:700;font-style:normal}
.qs.ok,.qs.now{color:var(--ink)}.qs.now{font-weight:600}
.qs.ok>i{background:var(--accent);border-color:var(--accent);color:#fff}
.qs.now>i{border-color:var(--accent);border-top-color:transparent;animation:k-spin .9s linear infinite}
.qs small{margin-left:auto;font-size:13px;color:var(--muted);font-weight:400}
.mqueued{position:relative;overflow:hidden}
/* Photo | sheet at 2:3 — the sheet's ~60% gives the tiles ~110 px at 1440 (calodex#1273). Below
   1101 px that share falls under the phone's card width, so the pair stacks as the narrow boards
   draw it; the detail column caps at ~656 px inside the 1160 main, so no split ratio could have
   kept them side by side at the band's first widths. */
.msplit{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);min-height:0}
@media (max-width:1100px){
  .msplit{grid-template-columns:1fr}
}
/* #3297: fitHero writes the photo's own aspect-ratio on load and the box sits at the column's
   top rather than stretching to the sheet's height; 4/3 is the frame before the photo arrives. */
.msplit .hero{align-self:start;aspect-ratio:4/3;max-height:70vh}
.msplit .hero.mnoimg{align-self:stretch;aspect-ratio:auto;max-height:none;min-height:320px}
/* #1273: stacked in the 961–1100 band the photo would square off at ~600 px and push the sheet
   under the fold, so it crops to 280 px at the column's full width. Both sides are set because
   fitHero writes the photo's own aspect-ratio on the box — a lone max-height would shrink the
   width with it — width:100% pins the box to the column and the cap clamps the ratio's height.
   Kept after the 70vh rule so this wins at equal specificity; a height: would be the fixed frame
   #3297 removed. */
@media (min-width:961px) and (max-width:1100px){
  .msplit .hero{width:100%;max-height:280px}
}
.msplit .mnoimg{display:flex;align-items:center;justify-content:center;background:var(--accent-tint)}
.msplit .mnoimg .ico{width:44px;height:44px;background:var(--accent)}
.msheet{padding:22px;display:flex;flex-direction:column;gap:12px;min-width:0}
.msheet .kfig{gap:6px;flex:none}
.msheet .kfig .ico{width:30px;height:30px}
.msheet .mmeta{margin-top:4px}
.msheet .cta{margin-top:auto}
.mupd:empty{display:none}
.mupd{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:12px;background:var(--accent-tint)}
.msteps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;font-size:13px;color:var(--muted)}
.msteps .now{color:var(--ink);font-weight:600}.msteps .done{color:var(--muted)}
.mbar{display:block;height:4px;border-radius:2px;background:var(--accent);transition:width 600ms ease-out}
.mdet.updating .msheet>:not(.mupd):not(.cta){opacity:.45}.mdet.updating .cta,.mdet.updating .ingbtn{pointer-events:none}

/* The "…" menu — popped under its trigger, the phone menu's items in order, delete last and bad. */
.mwrap{position:relative}
.mpopup{position:absolute;right:0;top:calc(100% + 8px);z-index:30;min-width:220px;background:var(--surface);
  border-radius:var(--r-card);box-shadow:var(--shadow);padding:6px;display:flex;flex-direction:column}
/* display:flex above beats the UA's [hidden] rule — without this the menu arrived open (#172). */
.mpopup[hidden]{display:none}
.mi{display:flex;align-items:center;gap:10px;width:100%;padding:10px 12px;border:0;background:none;
  font:inherit;font-size:14px;font-weight:500;color:var(--ink);border-radius:var(--r-ctl);
  cursor:pointer;text-align:left}
.mi .ico{width:18px;height:18px;background:var(--muted)}
.mi:hover{background:var(--bg)}
.mi.bad{color:var(--bad)} .mi.bad .ico{background:var(--bad)}
.mi:disabled{opacity:.5;cursor:default}
.mnote{padding:0 12px 8px;font-size:12px;line-height:1.4;color:var(--muted)}

/* The overlays — the score breakdown at 36 % ink, the delete ask at 42 %, both boards' own dims. */
.mscrim{position:fixed;inset:0;background:color-mix(in srgb, var(--ink) 36%, transparent);display:flex;align-items:center;
  justify-content:center;z-index:50}
.mscrim.hard{background:color-mix(in srgb, var(--ink) 42%, transparent)}
.mscore{width:440px;max-width:calc(100vw - 32px);max-height:80vh;overflow:auto;padding:24px;
  margin:0;display:flex;flex-direction:column}
.mscore .mnote{margin:6px 0 10px}
.mscore .cta{margin-top:16px}
.mdel{width:380px;padding:24px;text-align:center;margin:0}
.mdel p{margin:8px 0 18px}
.mdel .mrow{gap:10px}
.mdel .cta.danger{background:var(--bad);color:var(--accent-ink);white-space:nowrap}
.mdel .cta.danger:hover{filter:none}

/* The share-card preview (#3876) — the boards' phone sheet, centred on the web: title/close,
   the format switch, the server-rendered image, one Share button. */
.msharecard{width:390px;max-width:calc(100vw - 28px);max-height:calc(100vh - 32px);padding:18px 20px 20px;margin:0;
  display:flex;flex-direction:column;gap:14px;overflow:auto}
.msharehead{align-items:center}
.mshareclose{border:0;background:none;padding:6px 0 6px 12px;font:inherit;font-size:15px;color:var(--muted);cursor:pointer}
.mshareseg{display:flex;gap:2px;padding:3px;border-radius:12px;background:var(--hair)}
.mshareseg button{flex:1;border:0;background:none;border-radius:9px;padding:7px 4px;font:inherit;font-size:13px;color:var(--muted);cursor:pointer}
.mshareseg button.on{background:var(--surface);box-shadow:0 1px 3px rgba(23,25,28,.18);font-weight:600;color:var(--ink)}
.msharestage{min-height:280px;display:flex;align-items:center;justify-content:center}
.mshareimg{display:block;max-width:176px;max-height:min(52vh,420px);border-radius:18px;box-shadow:0 0 0 1px var(--hair),0 18px 40px -18px rgba(23,25,28,.45)}
.msharestage.ispost .mshareimg{max-width:300px;max-height:min(48vh,375px)}
.msharetext{width:100%;padding:14px 16px;border-radius:12px;background:var(--hair);font-size:14px;line-height:1.45}
.msharetext[hidden],.mshareimg[hidden]{display:none}
.msharecontrols{display:flex;flex-direction:column;gap:2px}.msharetextin{min-height:44px;border:1px solid var(--hair);border-radius:12px;padding:0 12px;font:inherit;font-size:14px;background:transparent;color:inherit}.msharename{display:flex;align-items:center;justify-content:space-between;min-height:44px;font-size:14px;font-weight:600}
.mshareswt{width:46px;height:28px;border-radius:999px;flex:0 0 46px;position:relative;background:var(--hair);border:0;padding:0;cursor:pointer}
.mshareswt[aria-checked="true"]{background:var(--accent)}
.mshareswt i{position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(23,25,28,.25)}
.mshareswt[aria-checked="true"] i{left:21px}
.mshareswt:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

/* The gone state — a deleted, moved or foreign meal id reads the same way. */
.mgone{padding:36px 24px;text-align:center;display:flex;flex-direction:column;align-items:center}
.mgone p{margin:8px 0 18px}
.mgone .cta{max-width:260px}

/* The Cal-AI panels (#188) — the fix sheet and the ingredient editor on the shared scrim, the
   boards' 480px card: 18/22 padding, 14px between the rows. */
.mfix,.ming{width:480px;max-width:calc(100vw - 32px);padding:18px 22px 22px;margin:0;
  display:flex;flex-direction:column;gap:14px}
.mfix .card,.ming .card{margin:0}
.fixtitle{gap:10px;align-items:center}
.fixtitle .ico{width:28px;height:28px}
.fixmeal{gap:10px;align-items:center}
.fixthumb{width:40px;height:40px;flex:0 0 40px;border-radius:8px;overflow:hidden;
  background:var(--accent-tint);display:flex;align-items:center;justify-content:center}
.fixthumb img{width:100%;height:100%;object-fit:cover}
.fixthumb.chat .ico{width:22px;height:22px;background:var(--accent)}
.fixfield{min-height:96px;padding:14px 16px;border:0;border-radius:var(--r-card);resize:vertical;
  background:var(--surface);box-shadow:0 0 0 1.5px var(--ink);font:inherit;font-size:15px;
  color:var(--ink)}
.fixfield::placeholder{color:var(--faint)}
.fixex{padding:14px 16px;background:var(--hair);box-shadow:none;font-size:15px;line-height:1.45}

/* Recipe portions (#3877): the board's quiet row under the macro tiles. The buttons are round like
   the servings stepper's, but the row itself is one muted line rather than a bordered edit card. */
.pkfig{align-items:baseline;flex-wrap:wrap;row-gap:2px}
.pkfig .t13{margin-left:2px}
.portionsrow{align-items:center;justify-content:space-between;padding:2px 0;font-size:13px;color:var(--muted)}
.portionsrow .svlab{flex:none;font-size:inherit;color:inherit}
.portionsctl{display:flex;align-items:center;gap:12px;color:var(--ink)}
.portionsctl .svnum{min-width:0;font-size:13px;white-space:nowrap}
.portionsctl button.svbtn{width:28px;height:28px;font-size:17px}

/* A label meal's servings stepper (ieat-app#2087): the row, two round buttons, the figure between. */
.svrow{align-items:center;gap:12px;padding:8px 0;border-top:1px solid var(--hair);border-bottom:1px solid var(--hair)}
.svlab{flex:1;font-size:16px}
.card button.svbtn{width:36px;height:36px;min-height:0;padding:0;border-radius:50%;background:none;
  box-shadow:inset 0 0 0 1.5px var(--line);font-size:20px;font-weight:400;color:var(--ink);cursor:pointer}
.svnum{min-width:28px;text-align:center;font-size:18px}
.svtotals{align-items:baseline;gap:14px;flex-wrap:wrap}
.svactions{gap:10px}
.svactions .cta{flex:1}

/* The ingredient rows open their editor — a button wrapping the kit's .ing row. Inside a .card
   the shell draws every button a pill; the row is the exception — matching that rule's
   specificity and coming later is what wins. */
.card button.ingbtn{display:block;width:100%;border:0;background:none;padding:0;min-height:0;
  margin:0;box-shadow:none;font:inherit;font-weight:400;color:inherit;cursor:pointer;
  text-align:left;border-radius:var(--r-ctl)}
button.ingbtn:hover .ing{background:var(--bg)}
button.ingbtn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

/* The ingredient editor's rows: the label 600, the amount pill an editable figure. */
.ming .amlab{font-weight:600}
.amtpill{display:inline-flex;align-items:center;gap:8px;padding:10px 16px;border-radius:12px;
  box-shadow:0 0 0 1.5px var(--ink);font-weight:700;cursor:text}
.amtpill .ico{width:16px;height:16px}
.amtin{border:0;background:none;padding:0;font:inherit;font-weight:700;color:var(--ink);
  text-align:right;min-width:2ch}
.amtin:focus-visible{outline:none}
.amtpill:focus-within{box-shadow:0 0 0 2px var(--accent)}
.ingwas{align-self:flex-end;margin-top:-6px}
.ingkcal{padding:16px 18px}
.ingname{background:none;border:0;padding:0;text-align:left;color:inherit;cursor:pointer}
.ingswap{display:flex;flex-direction:column;gap:8px;margin:8px 0}
.ingswaplist{display:flex;flex-direction:column;border-radius:12px;background:var(--card,#fff);padding:0 12px}
.ingswaprow{background:none;border:0;padding:12px 0;text-align:left;font-weight:600;color:inherit;cursor:pointer}
.ingkrow{gap:8px;margin-top:2px}
.ingkrow .ico{width:26px;height:26px}
.ingmeal{padding:14px 16px}
.ingsrc{padding:14px 16px;display:flex;flex-direction:column;gap:10px}
.ingsrc .hr{margin:0}
.ingsrcrow{font-size:15px}
.ingsrccredit{margin-top:4px;line-height:1.4}
.ingsrccols{gap:8px;margin-top:4px}
.ingsrccols>div{flex:1}
.ingsrccols b{font-size:15px}
.ingmeal .hr{margin:10px 0}

/* Narrow screens: the pair stacks, the photo over the sheet. */
@media (max-width:960px){
  .mdetail{grid-template-columns:1fr}
}
/* How we calculate · Sources (calodex_app#4013): #/sources and the row that opens it. */
.srcs .mtop{display:flex;align-items:center;gap:8px}
.srcs .srcl{margin-top:14px;display:flex;flex-direction:column;gap:18px}
.srcs .srct{display:flex;flex-direction:column;gap:6px}
.srcs .srcu{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:6px}
.srcs .srcu a,.srcr{color:var(--accent);text-decoration:none}
.srcr{display:flex;align-items:center;min-height:44px}
/* The 390 board (phone/web-meal-narrow.html): no diary column, the photo a rounded block on its
   own, then the card — the streak+calendar row rides the wrapped top bar. */
@media (max-width:760px){
  .mdetail>.wcol:first-child{display:none}
  .mdet{padding:0;background:transparent;box-shadow:none}
  .mdet .hero{aspect-ratio:4/3;min-height:0;max-height:220px;border-radius:12px;overflow:hidden}
  .mdet .hero.mnoimg{aspect-ratio:auto;min-height:220px}
  .mdet .msheet{background:var(--surface);border-radius:var(--r-card);box-shadow:var(--shadow);margin-top:12px}
}
`;
