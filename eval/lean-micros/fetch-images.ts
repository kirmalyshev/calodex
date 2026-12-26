// `fetch-images.ts` — pull each dish's `rgb.png` from its pinned `image_url` (Nutrition5k,
// CC BY 4.0). Images are not in git; every JSON beside the runner carries the sha256 the file
// must hash to, and a mismatch is refused rather than written.
//
//   bun eval/lean-micros/fetch-images.ts [--dir eval/lean-micros]

import { flag } from "./helpers.ts";
import { resolve } from "node:path";

const dir = flag("dir", "eval/lean-micros")!;
const { dishes } = JSON.parse(await Bun.file(resolve(dir, "micros-dishes.json")).text()) as { dishes: { dish: string; image: string }[] };

let fetched = 0, skipped = 0;
for (const d of dishes) {
  const meta = JSON.parse(await Bun.file(resolve(dir, "dishes", `${d.dish}.json`)).text()) as {
    image_url: string; image_sha256: string;
  };
  const out = resolve(d.image);
  if (await Bun.file(out).exists()) {
    const have = new Bun.CryptoHasher("sha256").update(await Bun.file(out).arrayBuffer()).digest("hex");
    if (have === meta.image_sha256) { skipped++; continue; }
    throw new Error(`${d.dish}: existing ${out} hashes to ${have}, expected ${meta.image_sha256} — refusing to overwrite`);
  }
  const res = await fetch(meta.image_url);
  if (!res.ok) throw new Error(`${d.dish}: ${meta.image_url} answered ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const have = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (have !== meta.image_sha256) throw new Error(`${d.dish}: fetched image hashes to ${have}, expected ${meta.image_sha256}`);
  await Bun.write(out, bytes);
  fetched++;
  console.log(`[fetch] ${d.dish}.png  ${(bytes.length / 1024).toFixed(0)}K`);
}
console.log(`[fetch] ${fetched} fetched, ${skipped} already present`);
