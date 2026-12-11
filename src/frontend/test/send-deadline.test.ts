import { describe, expect, it } from "bun:test";
import { sendDeadlineMs } from "../outbox.ts";

describe("a send's deadline grows with the bytes it uploads (#4309)", () => {
  const photo = (size: number) => ({ kind: "photo" as const, photos: [new File([new Uint8Array(size)], "a.jpg")] });
  const wait = (size: number) => sendDeadlineMs(photo(size) as never);

  it("allows an upload at 100 KB/s on top of the model call", () => {
    expect(wait(3_000_000) - wait(0)).toBe(30_000);
  });

  it("leaves a text turn as it was", () => {
    expect(sendDeadlineMs({ kind: "text" } as never)).toBeGreaterThan(0);
  });
});
