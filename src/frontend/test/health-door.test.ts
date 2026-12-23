// What the empty Workouts card offers to reach the iPhone app (calodex_app#5101).
import { describe, expect, test } from "bun:test";
import { healthDoor } from "../health-door.ts";
import { HEALTH_LINK, healthQrSvg } from "../health-qr.ts";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

describe("healthDoor", () => {
  test("a button on an iPhone, a code on a computer", () => {
    expect(healthDoor(IPHONE, 5)).toBe("button");
    for (const ua of [MAC, WINDOWS, LINUX]) expect(healthDoor(ua, 0)).toBe("qr");
  });
  test("Android, iPad (also as a Mac) and the rest get neither", () => {
    expect(healthDoor(ANDROID, 5)).toBeNull();
    expect(healthDoor(IPAD, 5)).toBeNull();
    expect(healthDoor(MAC, 5)).toBeNull();
    expect(healthDoor(LINUX, 5)).toBeNull(); // an Android tablet asking for the desktop site
    expect(healthDoor("", 0)).toBeNull();
  });
});

describe("the code", () => {
  test("holds the bare address, no account and no token", () => {
    expect(HEALTH_LINK).toBe("https://calodex.app/health");
  });
  test("is drawn inline with a name, three finders and a quiet zone, and fetches nothing", () => {
    const svg = healthQrSvg('Connect "Health"');
    expect(svg).toContain('role="img" aria-label="Connect &quot;Health&quot;"');
    expect(svg).toContain('viewBox="0 0 33 33"');
    expect(svg).not.toMatch(/href|url\(|<image/);
    for (const finder of ["M4 4h7v1h-7z", "M22 4h7v1h-7z", "M4 22h7v1h-7z"]) expect(svg).toContain(finder);
  });
});
