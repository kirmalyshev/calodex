// The AI assistants card in Settings (#1180), boards phone/you-mcp*.html: one Copy link button, each connected
// assistant under it, and Disconnect in the assistant's own panel. Absent where the server answers 404 (the
// `mcp.server` switch is off) or does not answer. The server alone decides who gets the link: `url` is null without a
// subscription, and the button is then See plans.

import type { ConnectionsResponse, McpConnection } from "@eait/shared/contract";
import { assistantsCopyFor, assistantUsedLine } from "../../shared/app/assistants-copy.ts";
import { payCopyFor } from "../../shared/app/pay-copy.ts";
import type { Lang } from "../../shared/types.ts";
import { api, ApiError, apiSend } from "../api.ts";
import { kitEl } from "../kit.ts";
import { openPanel } from "../panel.ts";
import { COPY, el } from "../shell.ts";

const button = (cls: string): HTMLButtonElement => {
  const b = el("button", cls) as HTMLButtonElement;
  b.type = "button";
  return b;
};
const icon = (name: string): Element => kitEl(`<i class="ico i-${name}" aria-hidden="true"></i>`);

export async function assistantsCard(lang: Lang, zone: string): Promise<HTMLElement | null> {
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
  card.append(el("span", "lab", c.title), el("p", "t13 m", c.body), main, next, rows);

  if (url === null) {
    main.textContent = payCopyFor(lang).seePlansPhone;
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

  const open = (a: McpConnection, used: string): void => {
    const { body, close } = openPanel(a.name);
    const failed = el("p", "t13 asline");
    failed.setAttribute("role", "alert");
    const off = button("cta s asoff");
    off.textContent = c.disconnect;
    off.addEventListener("click", () => {
      off.disabled = true;
      failed.textContent = "";
      const gone = (): void => {
        const at = connections.findIndex((x) => x.id === a.id);
        close();
        paint(connections.filter((x) => x.id !== a.id));
        // Its row had the focus: the one now in its place takes it, else the card's button.
        const row = rows.children[Math.min(at, connections.length - 1)];
        (row instanceof HTMLElement ? row : main).focus();
      };
      void apiSend(`/connections/${encodeURIComponent(a.id)}`, { method: "DELETE" }).then(gone, (err: unknown) => {
        // Already disconnected, in another tab or on the phone.
        if (err instanceof ApiError && err.status === 404) return gone();
        console.error(err);
        failed.textContent = COPY.somethingWrong;
        off.disabled = false;
      });
    });
    body.append(el("p", "m asline", used), el("p", "asline", c.gone), failed, off);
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
      const used = assistantUsedLine(lang, zone, a.lastUsedAt, url === null, new Date());
      const row = button("opt");
      const text = el("div", "", a.name);
      text.append(el("div", "t13 m", used));
      row.append(text, icon("chevron-right"));
      row.addEventListener("click", () => open(a, used));
      return row;
    }));
  };
  paint(first.connections);
  return card;
}
