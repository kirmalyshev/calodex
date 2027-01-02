// `web/outbox.ts`'s `sendTurn`, driven rather than read — see `api.test.ts` for why it lives in
// `test/` and how fetch is stubbed.
//
// calodex#1212: the streamed text send is the rule the photo send already followed — "a refusal
// the stream carries in-band is thrown as the `ApiError` the JSON path throws". The text branch
// returned the last line raw, so a turn the server refused (`analysis-failed`) resolved as if it
// had answered: the busy bubble was removed and NOTHING replaced it — the message vanished with
// no error. Thrown here, the same ApiError lands in the one catch every caller already has, and
// the turn is kept held with its reason.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { ApiError, forget, signIn } from "../api.ts";
import { sendTurn, type WebQueued } from "../outbox.ts";

let answer: (url: string) => Response;
const realFetch = globalThis.fetch;

beforeEach(() => {
  forget();
  globalThis.fetch = ((input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("/") || url.startsWith("//")) return realFetch(input as never, init);
    return Promise.resolve(answer(url));
  }) as unknown as typeof fetch;
});

afterEach(() => { globalThis.fetch = realFetch; });

const ndjson = (...lines: unknown[]) =>
  new Response(lines.map((l) => JSON.stringify(l)).join("\n") + "\n", {
    status: 200, headers: { "content-type": "application/x-ndjson" },
  });

const ENTRY: WebQueued = {
  id: "turn-1", userId: "u1", capturedAt: new Date().toISOString(),
  kind: "text", text: "is butter ok?", photos: [],
};

const mint = () => { answer = (url) => url === "/start/session/token" ? new Response(JSON.stringify({ token: "t" })) : ndjson(); };

describe("a streamed text send throws the refusal the last line carries", () => {
  it("an answered turn resolves as before", async () => {
    mint();
    await signIn();
    answer = () => ndjson({ kind: "answered", text: "yes, in small amounts" });
    expect(await sendTurn(ENTRY)).toEqual({ kind: "answered", text: "yes, in small amounts" });
  });

  it("a refusal is the ApiError the JSON path would have thrown — held, with its reason", async () => {
    mint();
    await signIn();
    answer = () => ndjson({ kind: "analysis-failed" });
    const err = await sendTurn(ENTRY).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).body?.error).toBe("analysis-failed");
  });

  it("a capped refusal keeps its scope for the wording", async () => {
    mint();
    await signIn();
    answer = () => ndjson({ kind: "cap-exceeded", scope: "user" });
    const err = await sendTurn(ENTRY).then(() => null, (e) => e);
    expect((err as ApiError).body?.error).toBe("cap-exceeded");
    expect((err as ApiError).body?.scope).toBe("user");
  });

  it("a stream that could not settle is the unknown, thrown the same way", async () => {
    mint();
    await signIn();
    answer = () => ndjson({ kind: "outcome-unknown" });
    const err = await sendTurn(ENTRY).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).body?.error).toBe("outcome-unknown");
  });
});

describe("typed words without access are held by the server", () => {
  it("every text send asks for the hold, and the held answer resolves", async () => {
    mint();
    await signIn();
    let sent: Record<string, unknown> = {};
    answer = () => ndjson({ kind: "held", clientId: ENTRY.id });
    const stub = globalThis.fetch;
    globalThis.fetch = ((input: string, init: RequestInit = {}) => {
      if (typeof init.body === "string") sent = JSON.parse(init.body);
      return stub(input, init);
    }) as unknown as typeof fetch;
    expect(await sendTurn(ENTRY)).toEqual({ kind: "held", clientId: ENTRY.id });
    expect(sent.holdUnpaid).toBe(true);
  });
});

describe("a kept reply", () => {
  it("is sent again with the line it quotes", async () => {
    mint();
    await signIn();
    let sent: Record<string, unknown> = {};
    answer = () => ndjson({ kind: "answered", text: "yes" });
    const stub = globalThis.fetch;
    globalThis.fetch = ((input: string, init: RequestInit = {}) => {
      if (typeof init.body === "string") sent = JSON.parse(init.body);
      return stub(input, init);
    }) as unknown as typeof fetch;
    await sendTurn({ ...ENTRY, replyToLineId: "line-1" });
    expect(sent.replyToLineId).toBe("line-1");
  });
});
