// The AI assistants card in Settings (#1180), boards phone/you-mcp*.html: one Copy link button, each connected
// assistant under it, and Disconnect in the assistant's own panel. Absent where the server answers 404 (the
// `mcp.server` switch is off) or does not answer. The server alone decides who gets the link: `url` is null without a
// subscription, and the button then says what the subscribe dock says, less the goal words.

import type { ConnectionsResponse, McpConnection, ProfileResponse } from "@eait/shared/contract";
import { assistantsCopyFor, assistantUsedLine } from "../../shared/app/assistants-copy.ts";
import { dockLabel, payCopyFor, webFreeDays } from "../../shared/app/pay-copy.ts";
import type { Lang } from "../../shared/types.ts";
import { api, ApiError, apiSend } from "../api.ts";
import { kitEl } from "../kit.ts";
import { openPanel } from "../panel.ts";
import { COPY, cachedProfile, el } from "../shell.ts";

const button = (cls: string): HTMLButtonElement => {
  const b = el("button", cls) as HTMLButtonElement;
  b.type = "button";
  return b;
};
const icon = (name: string): Element => kitEl(`<i class="ico i-${name}" aria-hidden="true"></i>`);

export async function assistantsCard(lang: Lang, zone: string, me: ProfileResponse): Promise<HTMLElement | null> {
  const first = await api<ConnectionsResponse>("/connections").catch(() => null);
  if (first === null) return null;
  const { url } = first;
  const c = assistantsCopyFor(lang);

  const card = el("section", "card refcard");
  card.setAttribute("aria-label", c.title);
  const main = button("cta p");
  const next = el("p", "t13");
  next.setAttribute("role", "status");
  const rows = el("div", "asrows");
  // A failure that lands in a row is said from here, so that a repaint never says it again.
  const said = el("p", "visually-hidden");
  said.setAttribute("role", "alert");
  card.append(el("span", "lab", c.title), el("p", "t13 m", c.body), main, next, rows, said);

  if (url === null) {
    // The cache can hold a newer answer than the frame this card is painting; the frame is the
    // fallback when a forgotten read never refilled it.
    const current = cachedProfile() ?? me;
    main.textContent = dockLabel(payCopyFor(lang), null, webFreeDays(current.paywall, current.entitlement.lapsed === true));
    main.addEventListener("click", () => { location.hash = "#/pay"; });
  } else {
    main.append(icon("copy"), document.createTextNode(c.copy));
    main.addEventListener("click", () => {
      // Inside `then`, so a browser with no clipboard fails the same way a refused one does.
      void Promise.resolve().then(() => navigator.clipboard.writeText(url)).then(() => {
        main.replaceChildren(icon("check"), document.createTextNode(c.copied));
        next.textContent = c.paste;
      }, (err: unknown) => {
        console.error(err);
        next.textContent = COPY.somethingWrong;
      });
    });
  }

  // Disconnects that failed with no panel of theirs on the page: each stands in its own row (#1249).
  const failures = new Set<string>();
  // The newest press for each assistant: an older one's late failure is not said.
  const presses = new Map<string, number>();
  let shown: { id: string; failed: HTMLElement; off: HTMLButtonElement } | null = null;
  const line = (row: Element, used: string, bad: boolean): void => {
    const p = row.querySelector(".t13")!;
    p.className = bad ? "t13 asfail" : "t13 m";
    p.textContent = bad ? COPY.somethingWrong : used;
  };
  const usedLine = (a: McpConnection): string => assistantUsedLine(lang, zone, a.lastUsedAt, url === null, new Date());
  const unmark = (a: McpConnection): void => {
    if (!failures.delete(a.id)) return;
    line(rows.children[connections.findIndex((x) => x.id === a.id)]!, usedLine(a), false);
    said.textContent = "";
  };

  const open = (a: McpConnection): void => {
    const { body, close } = openPanel(a.name);
    unmark(a);
    const failed = el("p", "t13 asline");
    failed.setAttribute("role", "alert");
    const off = button("cta s asoff");
    off.textContent = c.disconnect;
    shown = { id: a.id, failed, off };
    off.addEventListener("click", () => {
      const press = (presses.get(a.id) ?? 0) + 1;
      presses.set(a.id, press);
      off.disabled = true;
      failed.textContent = "";
      const gone = (): void => {
        const at = connections.findIndex((x) => x.id === a.id);
        close();
        failures.delete(a.id);
        said.textContent = "";
        paint(connections.filter((x) => x.id !== a.id));
        // Its row had the focus: the one now in its place takes it, else the card's button.
        const row = rows.children[Math.min(at, connections.length - 1)];
        (row instanceof HTMLElement ? row : main).focus();
      };
      void apiSend(`/connections/${encodeURIComponent(a.id)}`, { method: "DELETE" }).then(gone, (err: unknown) => {
        // Already disconnected, in another tab or on the phone.
        if (err instanceof ApiError && err.status === 404) return gone();
        console.error(err);
        const at = connections.findIndex((x) => x.id === a.id);
        if (at < 0 || presses.get(a.id) !== press) return;
        // Its panel is on the page, this one or one opened since: the failure stands there.
        if (shown?.id === a.id && shown.failed.isConnected) {
          shown.failed.textContent = COPY.somethingWrong;
          shown.off.disabled = false;
          return;
        }
        failures.add(a.id);
        line(rows.children[at]!, "", true);
        said.textContent = COPY.somethingWrong;
      });
    });
    body.append(el("p", "m asline", usedLine(a)), el("p", "asline", c.gone), failed, off);
  };

  let connections: McpConnection[] = [];
  const paint = (now: McpConnection[]): void => {
    connections = now;
    if (url === null) {
      next.className = now.length > 0 ? "t13" : "t13 m";
      next.textContent = now.length > 0 ? c.waiting : c.subscription;
    }
    rows.hidden = now.length === 0;
    rows.replaceChildren(...now.map((a) => {
      const row = button("opt");
      const text = el("div", "", a.name);
      text.append(el("div", "t13"));
      row.append(text, icon("chevron-right"));
      line(text, usedLine(a), failures.has(a.id));
      row.addEventListener("click", () => open(a));
      return row;
    }));
  };
  paint(first.connections);
  return card;
}
