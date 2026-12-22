// Whether reminders reach this browser is its subscription, not its permission (calodex_app#4899, E8).
import { expect, it } from "bun:test";
import { subscribedHere } from "../push.ts";

it("is off when the browser dropped the subscription and kept the permission", async () => {
  let sub: object | null = null;
  const g = globalThis as Record<string, unknown>;
  const was = { Notification: g.Notification, sw: Object.getOwnPropertyDescriptor(navigator, "serviceWorker") };
  g.Notification = { permission: "granted" };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true, value: { getRegistration: async () => ({ pushManager: { getSubscription: async () => sub } }) },
  });
  try {
    expect(await subscribedHere()).toBe(false);
    sub = {};
    expect(await subscribedHere()).toBe(true);
    g.Notification = { permission: "default" };
    expect(await subscribedHere()).toBe(false);
  } finally {
    g.Notification = was.Notification;
    if (was.sw) Object.defineProperty(navigator, "serviceWorker", was.sw);
    else delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  }
});
