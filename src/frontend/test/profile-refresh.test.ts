// A profile read is as old as its start: when two overlap, the earlier answer must not put its
// profile back over the later one every screen reads.
import { afterAll, beforeAll, beforeEach, expect, it } from "bun:test";

const [{ cachedProfile, forgetProfile, refreshProfile }, { signIn }] = await Promise.all(["shell", "api"].map((name) => import(`../${name}.ts`)));

const realFetch = globalThis.fetch;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const profileFor = (userId: string) => ({
  profile: { user_id: userId },
  entitlement: { active: false },
  limits: { maxPhotosPerMeal: 4, maxUploadBytes: 1_000_000, freeAnalysesLeft: 0 },
});

let answer: () => Response | Promise<Response> = () => json(profileFor("account"));

beforeAll(async () => {
  globalThis.fetch = (async (url: unknown) => {
    if (url === "/start/session/token") return json({ token: "t" });
    if (String(url).endsWith("/profile")) return await answer();
    throw new Error(`unexpected request: ${String(url)}`);
  }) as typeof fetch;
  await signIn();
});
beforeEach(() => { forgetProfile(); });
afterAll(() => { globalThis.fetch = realFetch; });

it("an older overlapping profile answer does not replace a newer one in the cache", async () => {
  const release = new Map<number, () => void>();
  let reads = 0;
  answer = () => {
    reads += 1;
    const mine = reads;
    return new Promise<Response>((resolve) => {
      release.set(mine, () => resolve(json(profileFor(mine === 1 ? "older" : "newer"))));
    });
  };

  const older = refreshProfile();
  const newer = refreshProfile();
  release.get(2)!();
  await newer;
  expect(cachedProfile()?.profile.user_id).toBe("newer");

  release.get(1)!();
  await older;
  expect(cachedProfile()?.profile.user_id).toBe("newer");
});

it("a newer failed read does not erase an older answer from the cache", async () => {
  const release = new Map<number, () => void>();
  let reads = 0;
  answer = () => {
    reads += 1;
    const mine = reads;
    return new Promise<Response>((resolve, reject) => {
      release.set(mine, () => {
        if (mine === 1) resolve(json(profileFor("older-success")));
        else reject(new Error("down"));
      });
    });
  };

  const older = refreshProfile();
  const newer = refreshProfile();
  release.get(2)!();
  await expect(newer).rejects.toThrow();
  release.get(1)!();
  await older;

  expect(cachedProfile()?.profile.user_id).toBe("older-success");
});

it("a read started before the profile is forgotten does not fill the cache after it", async () => {
  let release: (() => void) | null = null;
  answer = () => new Promise<Response>((resolve) => {
    release = () => resolve(json(profileFor("before-forget")));
  });

  const pending = refreshProfile();
  forgetProfile();
  release!();
  await pending;

  expect(cachedProfile()).toBeNull();
});
