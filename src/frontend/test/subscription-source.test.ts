// The web Subscription panel says where the live subscription is managed. Each store source gets
// its own sentence: a Play Store subscription must never be sent to Apple's App Store.
import { expect, test } from "bun:test";
import { youCopyFor } from "../../shared/app/you-copy.ts";
import { subscriptionSourceNote } from "../subscription-source.ts";

test("the subscription management note follows the subscription source", () => {
  const copy = youCopyFor("en");
  expect(subscriptionSourceNote(copy, "web")).toBe(copy.subscriptionOnWeb);
  expect(subscriptionSourceNote(copy, "app_store")).toBe(copy.web.subscriptionWithApple);
  expect(subscriptionSourceNote(copy, "play_store")).toBe(copy.web.subscriptionWithGoogle);
  expect(subscriptionSourceNote(copy, null)).toBe(copy.web.subscriptionWithApple);
});
