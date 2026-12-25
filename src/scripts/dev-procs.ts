// Machine-wide process occupancy for worktree retirement. `dev clean` and one-tree retire ask
// the same question here: what runs out of this directory, apart from the services its own
// `./dev` started and can therefore stop?

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sh, type Row } from "./dev-ls.ts";

export interface ProcessScan {
  ps: Map<number, { ppid: number; command: string }>;
  /** Every process's working directory, machine-wide; null when `lsof` cannot answer. */
  dirs: Array<{ pid: number; dir: string }> | null;
}

/** Every process's working directory, machine-wide; null when `lsof` cannot answer. */
function cwds(): Array<{ pid: number; dir: string }> | null {
  // Not `sh`: `lsof` exits 1 whenever one process may not be inspected, with the rest answered.
  // An EMPTY answer is the failure — this very process always has a cwd.
  const text = Bun.spawnSync({ cmd: ["lsof", "-a", "-d", "cwd", "-Fpn"], stdout: "pipe", stderr: "ignore" }).stdout.toString();
  const out: Array<{ pid: number; dir: string }> = [];
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) out.push({ pid, dir: line.slice(1) });
  }
  return out.length > 0 ? out : null;
}

function processTable(): Map<number, { ppid: number; command: string }> {
  const out = new Map<number, { ppid: number; command: string }>();
  for (const line of (sh(["ps", "-eo", "pid=,ppid=,command="]) ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), { ppid: Number(m[2]), command: m[3]! });
  }
  return out;
}

/** One machine-wide scan. Read once per command, not once per worktree. */
export function readProcessScan(): ProcessScan {
  return { ps: processTable(), dirs: cwds() };
}

/** The row's live `./dev` services and everything under them: `./dev down` stops those. */
function ownServicePids(r: Row, ps: Map<number, { ppid: number; command: string }>): Set<number> {
  const own = new Set<number>();
  for (const s of ["backend", "web"] as const) {
    if (r.states[s] !== "up" && r.states[s] !== "starting") continue;
    const pid = Number(readFileSync(join(r.path, ".dev", `${s}.pid`), "utf8").trim());
    if (pid > 0) own.add(pid);
  }
  // Descendants, to a fixed point: the launching `sh -c` and the `bun` under it.
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, p] of ps) if (own.has(p.ppid) && !own.has(pid)) { own.add(pid); grew = true; }
  }
  return own;
}

const inside = (dir: string, root: string) => dir === root || dir.startsWith(root + "/");

/**
 * Processes rooted in the row that are not its own `./dev` services, as short names for a refusal.
 * null means the scan itself could not answer, which is a refusal rather than a pass.
 */
export function foreignProcesses(r: Row, scan: ProcessScan, excludePid = process.pid): string[] | null {
  if (scan.dirs === null) return null;
  const own = ownServicePids(r, scan.ps);
  return scan.dirs
    .filter((d) => inside(d.dir, r.path) && d.pid !== excludePid && !own.has(d.pid))
    .map((d) => `pid ${d.pid} ${(scan.ps.get(d.pid)?.command ?? "?").split(" ")[0]!.split("/").pop()}`);
}
