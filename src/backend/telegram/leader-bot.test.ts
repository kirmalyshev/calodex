import { expect, it } from "bun:test";
import { leaderBot } from "./leader-bot.ts";

it("starts again when leadership comes back while the old bot is still stopping", async () => {
  const log: string[] = [];
  let release = () => {};
  const bot = leaderBot(() => {
    log.push("start");
    return { stop: () => new Promise<void>((r) => { release = () => { log.push("stop"); r(); }; }) };
  });
  bot.on();
  bot.on();
  const off = bot.off();
  bot.on();
  expect(log).toEqual(["start"]);
  release();
  await off;
  expect(log).toEqual(["start", "stop", "start"]);
  const last = bot.off();
  release();
  await last;
  await bot.off();
  expect(log).toEqual(["start", "stop", "start", "stop"]);
});
