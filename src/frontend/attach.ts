// What of a pick, a drop or a paste the composer takes (#1511): by type here, by count against the
// room left. Weight is judged after shrinking, at the send.

const KINDS = new Set(["image/jpeg", "image/png", "image/webp"]);

export type Refusal = "kind" | "count";

/** Every file is taken or refused with its reason; `room` is how many more photos fit. */
export function sortPicked<F extends { type: string }>(files: readonly F[], room: number): { take: F[]; refused: { file: F; why: Refusal }[] } {
  const take: F[] = [];
  const refused: { file: F; why: Refusal }[] = [];
  for (const file of files) {
    if (!KINDS.has(file.type)) refused.push({ file, why: "kind" });
    else if (take.length < room) take.push(file);
    else refused.push({ file, why: "count" });
  }
  return { take, refused };
}
