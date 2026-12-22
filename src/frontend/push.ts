// Web Push, the page's half: register the worker, hold the subscription, report a tap.
// Every request goes through `api.ts`; the worker (`sw.ts`) has no bearer and makes none.

import { dropPushToken, getPushConsent, postPushOpen, registerPushToken, signedIn } from "./api.ts";
import * as analytics from "./analytics.ts";

export const pushSupported = (): boolean =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export const registerWorker = (): Promise<ServiceWorkerRegistration> => navigator.serviceWorker.register("/sw.js");

const keyBytes = (b64url: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(b64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64url.length / 4) * 4, "="));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

const post = (sub: PushSubscription) => registerPushToken({
  platform: "web",
  token: JSON.stringify(sub.toJSON()),
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

/** Ask permission and subscribe. Call from a user gesture: browsers refuse the prompt otherwise. */
export async function subscribeWeb(webPushKey: string): Promise<"on" | "denied"> {
  const answer = await Notification.requestPermission();
  analytics.capture("notification_permission_result", { granted: answer === "granted", can_ask_again: answer === "default" });
  if (answer !== "granted") return "denied";
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription()
    ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(webPushKey) });
  await post(sub);
  return "on";
}

/** Whether THIS browser holds a subscription. A permission still granted says nothing about it: the browser drops one on its own. */
export async function subscribedHere(): Promise<boolean> {
  if (Notification.permission !== "granted") return false;
  const reg = await navigator.serviceWorker.getRegistration();
  return !!(await reg?.pushManager.getSubscription());
}

export async function unsubscribeWeb(): Promise<void> {
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  if (!sub) return;
  await dropPushToken(JSON.stringify(sub.toJSON()));
  await sub.unsubscribe();
}

/** Every boot, like the phone's every-launch register: a subscription's endpoint can change under it. */
export async function refreshWeb(): Promise<void> {
  if (Notification.permission !== "granted") return;
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  if (sub) await post(sub);
}

/** A tap opened the page as `/?push=<sendId>`: report it once, then take it out of the address. */
export async function reportPushOpen(): Promise<void> {
  const sendId = new URLSearchParams(location.search).get("push");
  if (!sendId) return;
  // A browser notification has no reply action: every open is a tap.
  analytics.capture("push_opened", { reply: false });
  await postPushOpen({ sendId, action: "tap" });
  history.replaceState(null, "", location.pathname + location.hash);
}

/** Boot, once the session is known. Skips everything when unsupported, signed out or the server sends no push. */
export async function startPush(): Promise<void> {
  if (!pushSupported()) return;
  await registerWorker();
  if (!signedIn()) return;
  await reportPushOpen();
  // Only while Notifications are on: a browser the account switched off was deleted server-side
  // (ieat-app#2149), and re-registering it here would put its address back.
  const consent = await getPushConsent();
  if (consent.webPushKey !== null && consent.notifications) await refreshWeb();
}
