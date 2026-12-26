// What the billed eval scripts share: reading a flag, reading a key into the process, and
// counting what the provider reported.
//
// The rule about credentials lives once: a value from an env file goes into `process.env` and
// nowhere else — never returned to a caller that might log it, never printed, never in argv.

/** `--name value`, or the fallback. */
export function flag(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

/**
 * Minimal dotenv reader. Values go straight into `process.env` and are never returned; only the
 * KEY NAMES found are reported, so a caller can say what it read without saying what it was.
 */
export async function loadEnv(path: string): Promise<string[]> {
  const file = Bun.file(path);
  if (!(await file.exists())) return [];
  const names: string[] = [];
  for (const line of (await file.text()).split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, name, raw] = m as unknown as [string, string, string];
    const value = raw.trim().replace(/^["'](.*)["']$/, "$1");
    if (!value) continue;
    process.env[name] ||= value;
    names.push(name);
  }
  return names;
}

// The port reports a call's cost and drops its `usage`, so the tokens are read where they
// cross the wire: a wrapped `fetch` clones each response and sums `prompt_tokens` and
// `completion_tokens` from the JSON body or the closing SSE chunk. The product is not touched.

export interface TokenTap {
  fetchImpl: typeof fetch;
  /** Settles every body read still in flight, then the run's totals. */
  totals(): Promise<{ calls: number; prompt: number; completion: number }>;
  /** Live totals, for a caller that has already awaited `totals()`. */
  sum: { calls: number; prompt: number; completion: number };
  /** Start a new count — one per model in a multi-model run. */
  reset(): void;
}

export function tapUsage(base: typeof fetch = fetch): TokenTap {
  const reads: Promise<void>[] = [];
  const sum = { calls: 0, prompt: 0, completion: 0 };
  const take = (u: unknown) => {
    const x = u as { prompt_tokens?: unknown; completion_tokens?: unknown } | null | undefined;
    if (typeof x?.prompt_tokens !== "number") return false;
    sum.calls++;
    sum.prompt += x.prompt_tokens;
    sum.completion += typeof x.completion_tokens === "number" ? x.completion_tokens : 0;
    return true;
  };
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const res = await base(input, init);
    const copy = res.clone();
    reads.push(copy.text().then((body) => {
      try { if (take((JSON.parse(body) as { usage?: unknown }).usage)) return; } catch { /* SSE: fall through */ }
      for (const line of body.split("\n")) {
        if (!line.startsWith("data:") || !line.includes('"usage"')) continue;
        try { take((JSON.parse(line.slice(5)) as { usage?: unknown }).usage); } catch { /* partial chunk */ }
      }
    }).catch(() => {}));
    return res;
  }) as typeof fetch;
  return {
    fetchImpl, sum,
    totals: async () => { await Promise.all(reads); return sum; },
    reset: () => { sum.calls = 0; sum.prompt = 0; sum.completion = 0; },
  };
}

/** The p-th percentile (nearest rank) of the defined values, or null when there are none. */
export function percentile(xs: (number | undefined)[], p: number): number | null {
  const v = xs.filter((x): x is number => x !== undefined).sort((a, b) => a - b);
  return v.length === 0 ? null : v[Math.min(v.length - 1, Math.ceil(p * v.length) - 1)]!;
}
