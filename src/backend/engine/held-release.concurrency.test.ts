// The release race exactly as two replicas meet it, against the memory store and real Postgres:
// one trigger has released the row but not enqueued it yet when the second trigger looks.

import { afterAll, describe, expect, it } from "bun:test";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { logMail } from "../mail/log.ts";
import { fakePush } from "../push/fake.ts";
import { memoryStore } from "../store.memory.ts";
import { postgresStore } from "../store.pg.ts";
import type { Store } from "../store.ts";
import { releaseHeldMessages, type EngineDeps } from "./index.ts";

const PG_URL = process.env.TEST_DATABASE_URL;
const TEST_POOL = 2;
const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
};

const depsFor = (store: Store): EngineDeps => ({
  store, llm: demoPorts(), push: fakePush(), mail: logMail(), config: CONFIG,
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function race(name: string, openPair: () => Promise<[Store, Store]>) {
  describe(`held release race — ${name}`, () => {
    const stores = new Set<Store>();
    afterAll(async () => { await Promise.all([...stores].map((s) => s.close())); });

    it("losing the race to enqueue means somebody else runs it, never failed", async () => {
      const [firstStore, secondStore] = await openPair();
      stores.add(firstStore).add(secondStore);
      const { userId } = await firstStore.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
      const clientId = crypto.randomUUID();
      expect(await firstStore.holdMessage(userId, {
        clientId, text: "rice with chicken", focusMealId: null, focusMealNote: false,
        capturedAt: null, timezone: "Europe/Berlin", maxActive: 2,
      })).not.toBe("cap");
      expect(await firstStore.putEntitlement(userId, {
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: new Date().toISOString(),
      })).toBe(true);

      // The first caller pauses in the gap between the row's release and the enqueue. The second
      // caller is what a store event or another replica does in exactly that gap.
      let delayed = true;
      const delayedStore = new Proxy(firstStore, {
        get(target, prop) {
          const value = Reflect.get(target, prop);
          if (prop !== "enqueueJob" || typeof value !== "function") return value;
          return async (...args: unknown[]) => {
            if (delayed) {
              delayed = false;
              await sleep(60);
            }
            return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          };
        },
      });

      const first = releaseHeldMessages(depsFor(delayedStore), userId);
      const until = Date.now() + 5_000;
      for (;;) {
        if ((await firstStore.getHeldMessage(userId, clientId))?.state === "released") break;
        if (Date.now() > until) throw new Error("the first trigger did not release the row");
        await sleep(2);
      }
      const second = releaseHeldMessages(depsFor(secondStore), userId);
      await Promise.all([first, second]);

      expect(await firstStore.getJob(userId, clientId)).not.toBeNull();
      expect((await firstStore.getHeldMessage(userId, clientId))?.state).toBe("released");
    });

    it("a loser that found the row already released leaves it to the job that won", async () => {
      const [firstStore, secondStore] = await openPair();
      stores.add(firstStore).add(secondStore);
      const { userId } = await firstStore.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
      const clientId = crypto.randomUUID();
      expect(await firstStore.holdMessage(userId, {
        clientId, text: "rice with chicken", focusMealId: null, focusMealNote: false,
        capturedAt: null, timezone: "Europe/Berlin", maxActive: 2,
      })).not.toBe("cap");
      expect(await firstStore.putEntitlement(userId, {
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: new Date().toISOString(),
      })).toBe(true);
      // The row is already released and jobless, as a restart or the gap between two triggers
      // leaves it. Both callers below find it in that state rather than releasing it themselves.
      expect(await firstStore.releaseNextHeldMessage(userId)).not.toBe("busy");

      let entered!: () => void;
      let openGate!: () => void;
      const enteredEnqueue = new Promise<void>((resolve) => { entered = resolve; });
      const gate = new Promise<void>((resolve) => { openGate = resolve; });
      let delayed = true;
      const delayedStore = new Proxy(firstStore, {
        get(target, prop) {
          const value = Reflect.get(target, prop);
          if (prop !== "enqueueJob" || typeof value !== "function") return value;
          return async (...args: unknown[]) => {
            if (delayed) {
              delayed = false;
              entered();
              await gate;
            }
            return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          };
        },
      });

      const slow = releaseHeldMessages(depsFor(delayedStore), userId);
      await enteredEnqueue;
      const fast = releaseHeldMessages(depsFor(secondStore), userId);
      await fast;
      openGate();
      await slow;

      expect(await firstStore.getJob(userId, clientId)).not.toBeNull();
      expect((await firstStore.getHeldMessage(userId, clientId))?.state).toBe("released");
    });

  });
}

race("memory", async () => {
  const shared = memoryStore();
  return [shared, shared];
});

if (PG_URL !== undefined) {
  race("postgres", async () => {
    // Boot one migrated pool before the other; the race under test is the two release callers,
    // not two migrations of the same database.
    const first = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
    const second = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
    return [first, second];
  });
} else {
  describe("held release race — postgres", () => {
    it.skip("SKIPPED: run `./dev test` to run against real Postgres", () => {});
  });
}
