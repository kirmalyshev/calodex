// Small worker pool for share-card rasterisation (#3876). Two workers are enough to keep one
// render from queueing behind another without letting a burst of share cards take every core;
// the API thread itself only queues meal data and receives PNG bytes.

import type { MealCardFormat } from "@eait/shared";
import type { MealCardInput } from "./meal-card.ts";
import type { MealCardWorkerResponse } from "./meal-card-worker.ts";

interface PendingRender {
  id: number;
  input: MealCardInput;
  format: MealCardFormat;
  extraFonts: string[] | undefined;
  resolve: (png: Uint8Array) => void;
  reject: (error: Error) => void;
}

interface RenderSlot {
  worker: Worker;
  current: PendingRender | undefined;
  failed: boolean;
}

const MAX_RENDER_WORKERS = 2;
const slots: RenderSlot[] = [];
const waiting: PendingRender[] = [];
let nextRenderId = 1;

const failSlot = (slot: RenderSlot, error: Error): void => {
  if (slot.failed) return;
  slot.failed = true;
  const index = slots.indexOf(slot);
  if (index >= 0) slots.splice(index, 1);
  const current = slot.current;
  slot.current = undefined;
  try { slot.worker.terminate(); } catch { /* already gone */ }
  current?.reject(error);
  pump();
};

const assign = (slot: RenderSlot, job: PendingRender): void => {
  slot.current = job;
  slot.worker.postMessage({ id: job.id, input: job.input, format: job.format, extraFonts: job.extraFonts });
};

const newSlot = (): RenderSlot => {
  const worker = new Worker(new URL("./meal-card-worker.ts", import.meta.url).href, {
    name: "meal-card-render",
    ref: false,
  });
  const slot: RenderSlot = { worker, current: undefined, failed: false };
  worker.onmessage = (event: MessageEvent) => {
    const message = event.data as MealCardWorkerResponse;
    const job = slot.current;
    slot.current = undefined;
    if (job) {
      if (message.id !== job.id) job.reject(new Error("meal card worker answered out of order"));
      else if ("error" in message) job.reject(new Error(message.error));
      else job.resolve(message.png);
    }
    pump();
  };
  worker.addEventListener("error", (event) => {
    failSlot(slot, new Error(event instanceof ErrorEvent ? event.message : "meal card worker failed"));
  });
  worker.addEventListener("close", () => {
    if (!slot.failed && (slot.current || slots.includes(slot))) failSlot(slot, new Error("meal card worker closed"));
  });
  slots.push(slot);
  return slot;
};

function pump(): void {
  while (waiting.length > 0) {
    let slot = slots.find((s) => s.current === undefined);
    if (!slot && slots.length < MAX_RENDER_WORKERS) slot = newSlot();
    if (!slot) return;
    assign(slot, waiting.shift()!);
  }
}

/** Rasterise one meal card off the API event loop. */
export function renderMealCardOffThread(input: MealCardInput, format: MealCardFormat, extraFonts?: string[]): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    waiting.push({ id: nextRenderId++, input, format, extraFonts, resolve, reject });
    pump();
  });
}
