// Reply with a quote (calodex#1510): a turn names a line of the thread; the server keeps it with the
// line, gives it back and hands it to the model. Only the account's own text lines can be quoted.
import { beforeEach, describe, expect, it } from "bun:test";
import { MAX_QUOTE, type ChatEntry } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { grantEveryAccount } from "../dev/grant.ts";
import { demoPorts } from "../llm/demo.ts";
import type { CoachInput, LlmPorts, TextInput } from "../llm/port.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { chatHistory, confirmPendingMeal, deleteLine, drainJobs, handleText, holdUnpaidText, patchProfile, photoJob, releaseHeldMessagesAfterAccess, queueMealUpdate, startJobs, type EngineDeps } from "./index.ts";

const CONFIG: Config = { ...configDefaults(), port: 0, databaseUrl: "memory://test", llmProvider: "demo", llmModel: "demo", llmApiKey: "unused" };

let store: Store;
let deps: EngineDeps;
let routed: TextInput[];
let coached: CoachInput[];

const spyPorts = (): LlmPorts => {
  const demo = demoPorts();
  return {
    ...demo,
    routeText: async (input) => { routed.push(input); return demo.routeText(input); },
    coach: async (input, tools) => { coached.push(input); return demo.coach(input, tools); },
  };
};

beforeEach(() => {
  store = grantEveryAccount(memoryStore(), 1_000_000);
  routed = [];
  coached = [];
  deps = { store, config: CONFIG, llm: spyPorts(), push: fakePush(), mail: logMail() };
});

async function onboard(): Promise<string> {
  const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
  const out = await patchProfile(deps, userId, {
    goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
    target_weight_kg: 65, activity: "some", pace: "steady", country: "de", restrictions: [], complete_onboarding: true,
  });
  if (!out || !out.ok) throw new Error("onboarding failed");
  await store.addIdentity(userId, "google", "g-" + userId.slice(0, 8));
  return userId;
}

type UserText = Extract<ChatEntry, { role: "user"; kind: "text" }>;
const thread = async (userId: string) => (await chatHistory(deps, userId, {})).entries;
const mine = async (userId: string, text: string) =>
  (await thread(userId)).find((e): e is UserText => e.role === "user" && e.kind === "text" && e.text === text)!;
const answer = async (userId: string) => (await thread(userId)).filter((e) => e.role === "assistant" && e.kind === "text").at(-1) as Extract<ChatEntry, { role: "assistant"; kind: "text" }>;

const QUESTION = "how did my week go?";
const REPLY = "and how much protein was that?";

describe("the mark that a line of one's own may be edited", () => {
  // Only a line that changed nothing carries it: a client offers Edit with the mark and not without.
  const marked = async (userId: string, text: string) => {
    const lines = (await thread(userId)).filter((e): e is UserText => e.role === "user" && e.kind === "text" && e.text === text);
    expect(lines.length).toBeGreaterThan(0);
    return lines.some((e) => e.editable === true);
  };

  it("stands on a question, and on nothing that made, corrected or moved anything", async () => {
    const userId = await onboard();
    const say = (text: string, more?: { focusMealId: string }) => handleText(deps, userId, { text, ...more });
    const offer = await say("porridge with a banana");
    if (offer.kind !== "proposed") throw new Error(offer.kind);
    expect((await say("half of that")).kind).toBe("proposed");
    const logged = await confirmPendingMeal(deps, userId, offer.pendingId);
    if (!logged || !("mealId" in logged)) throw new Error("not logged");
    expect((await say("half of that", { focusMealId: logged.mealId })).kind).toBe("updated");
    expect((await say("that was yesterday", { focusMealId: logged.mealId })).kind).toBe("redated");
    await say(QUESTION);

    for (const text of ["porridge with a banana", "half of that", "that was yesterday"]) {
      expect([text, await marked(userId, text)]).toEqual([text, false]);
    }
    expect(await marked(userId, QUESTION)).toBe(true);
  });

  it("is absent on a standing offer moved to another day", async () => {
    const userId = await onboard();
    const offer = await handleText(deps, userId, { text: "porridge with a banana" });
    if (offer.kind !== "proposed") throw new Error(offer.kind);
    expect((await handleText(deps, userId, { text: "that was yesterday", focusMealId: offer.pendingId })).kind).toBe("proposed");
    expect(await marked(userId, "that was yesterday")).toBe(false);
  });

  it("is absent on a held line, and on a line with no stored intent", async () => {
    const userId = await onboard();
    await store.setFreeAnalyses(userId, null);
    expect(await holdUnpaidText(deps, userId, { text: QUESTION, clientId: crypto.randomUUID() })).toMatchObject({ kind: "held" });
    await store.appendChat(userId, [{ role: "user", kind: "text", text: "an old line" }]);
    expect(await marked(userId, QUESTION)).toBe(false);
    expect(await marked(userId, "an old line")).toBe(false);
  });
});

describe("reply with a quote", () => {
  it("keeps the quoted line, gives it back and hands it to the router and the coach", async () => {
    const userId = await onboard();
    await handleText(deps, userId, { text: QUESTION });
    const quoted = await answer(userId);
    await handleText(deps, userId, { text: REPLY, replyToLineId: quoted.id });

    const quote = { lineId: quoted.id, role: "assistant", text: quoted.text };
    expect((await mine(userId, REPLY)).quote).toEqual(quote as never);
    expect(routed.at(-1)!.quoted).toEqual({ role: "assistant", text: quoted.text });
    expect(coached.at(-1)!.quoted).toEqual({ role: "assistant", text: quoted.text });
  });

  it("quotes a line of one's own too", async () => {
    const userId = await onboard();
    await handleText(deps, userId, { text: QUESTION });
    const first = await mine(userId, QUESTION);
    await handleText(deps, userId, { text: REPLY, replyToLineId: first.id });
    expect((await mine(userId, REPLY)).quote).toEqual({ lineId: first.id, role: "user", text: QUESTION });
  });

  it("a turn without a reply carries no quote anywhere", async () => {
    const userId = await onboard();
    await handleText(deps, userId, { text: QUESTION });
    expect("quote" in (await mine(userId, QUESTION))).toBe(false);
    expect("quoted" in routed.at(-1)!).toBe(false);
  });

  it("cuts a long quoted line for the client and the model alike", async () => {
    const userId = await onboard();
    const long = "🍎".repeat(MAX_QUOTE + 50);
    await store.appendChat(userId, [{ role: "assistant", kind: "text", text: long }]);
    const line = await answer(userId);
    await handleText(deps, userId, { text: REPLY, replyToLineId: line.id });
    const cut = `${"🍎".repeat(MAX_QUOTE - 1)}…`;
    expect((await mine(userId, REPLY)).quote!.text).toBe(cut);
    expect(routed.at(-1)!.quoted!.text).toBe(cut);
  });

  it("another account's line behaves exactly like an id that does not exist", async () => {
    const other = await onboard();
    await handleText(deps, other, { text: QUESTION });
    const theirs = await answer(other);
    const userId = await onboard();
    for (const replyToLineId of [theirs.id, crypto.randomUUID(), "not-an-id"]) {
      const text = `${REPLY} ${replyToLineId.slice(0, 4)}`;
      const result = await handleText(deps, userId, { text: `how did ${text}`, replyToLineId });
      expect(result.kind).toBe("answered");
      expect("quote" in (await mine(userId, `how did ${text}`))).toBe(false);
      expect("quoted" in routed.at(-1)!).toBe(false);
      expect("quoted" in coached.at(-1)!).toBe(false);
    }
  });

  it("a meal card or a photo is not quoted: a reply to a meal is its focus", async () => {
    const userId = await onboard();
    await store.appendChat(userId, [{ role: "user", kind: "photo", text: "lunch" }]);
    const photo = (await thread(userId))[0]!;
    await handleText(deps, userId, { text: REPLY, replyToLineId: photo.id });
    expect("quote" in (await mine(userId, REPLY))).toBe(false);
  });

  it("a deleted quoted line leaves the reply without a quote", async () => {
    const userId = await onboard();
    await handleText(deps, userId, { text: QUESTION });
    const first = await mine(userId, QUESTION);
    await handleText(deps, userId, { text: REPLY, replyToLineId: first.id });
    await deleteLine(deps, userId, first.id);
    expect("quote" in (await mine(userId, REPLY))).toBe(false);
  });

  it("travels with a chat send that goes as a job", async () => {
    const userId = await onboard();
    await handleText(deps, userId, { text: QUESTION });
    const quoted = await answer(userId);
    startJobs(deps);
    const clientId = crypto.randomUUID();
    await queueMealUpdate(deps, userId, { kind: "note", text: REPLY, clientId, replyToLineId: quoted.id });
    for (let i = 0; i < 400 && (await photoJob(deps, userId, clientId))?.kind !== "settled"; i++) await Bun.sleep(10);
    await drainJobs(deps, 1000);
    expect((await mine(userId, REPLY)).quote!.lineId).toBe(quoted.id);
    expect(routed.at(-1)!.quoted!.text).toBe(quoted.text);
  });

  it("is kept with a held message and reaches the model when access releases it", async () => {
    const userId = await onboard();
    await handleText(deps, userId, { text: QUESTION });
    const quoted = await answer(userId);
    await store.setFreeAnalyses(userId, null);

    const held = await holdUnpaidText(deps, userId, { text: REPLY, clientId: crypto.randomUUID(), replyToLineId: quoted.id });
    expect(held).toMatchObject({ kind: "held" });
    expect((await mine(userId, REPLY)).quote!.lineId).toBe(quoted.id);

    await store.putEntitlement(userId, {
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "com.eait.fit.ios.yearly", eventAt: new Date().toISOString(),
    });
    startJobs(deps);
    await releaseHeldMessagesAfterAccess(deps, userId);
    for (let i = 0; i < 400 && (await store.activeHeldMessages(userId)).length > 0; i++) await Bun.sleep(10);
    await drainJobs(deps, 1000);
    expect(routed.at(-1)!.quoted).toEqual({ role: "assistant", text: quoted.text });
    expect((await mine(userId, REPLY)).quote!.lineId).toBe(quoted.id);
  });
});
