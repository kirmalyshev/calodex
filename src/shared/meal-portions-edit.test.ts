import { describe, expect, test } from "bun:test";
import { MAX_MEAL_PORTIONS } from "./contract.ts";
import {
  MEAL_PORTIONS_EDIT_IDLE,
  mealPortionsEditReduce,
  type MealPortionsEdit,
} from "./meal-portions-edit.ts";

const editing = (count: number): MealPortionsEdit => ({ kind: "editing", count });
const submitting = (count: number): MealPortionsEdit => ({ kind: "submitting", count });

describe("the meal portions edit session (#4531)", () => {
  test("a rapid burst edits locally and submits only the final count once", () => {
    let state = MEAL_PORTIONS_EDIT_IDLE;
    let writes: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const out = mealPortionsEditReduce(state, { type: "step", stored: 1, delta: 1 });
      state = out.state;
      writes.push(...(out.write === null ? [] : [out.write]));
    }
    expect(state).toEqual(editing(5));
    expect(writes).toEqual([]);

    const first = mealPortionsEditReduce(state, { type: "submit" });
    expect(first.state).toEqual(submitting(5));
    expect(first.write).toBe(5);
    const again = mealPortionsEditReduce(first.state, { type: "submit" });
    expect(again.state).toEqual(submitting(5));
    expect(again.write).toBeNull();
  });

  test("stepping back to the stored count cancels the session, so leaving writes nothing", () => {
    let out = mealPortionsEditReduce(MEAL_PORTIONS_EDIT_IDLE, { type: "step", stored: 2, delta: 1 });
    expect(out.state).toEqual(editing(3));
    out = mealPortionsEditReduce(out.state, { type: "step", stored: 2, delta: -1 });
    expect(out.state).toEqual(MEAL_PORTIONS_EDIT_IDLE);
    out = mealPortionsEditReduce(out.state, { type: "submit" });
    expect(out.state).toEqual(MEAL_PORTIONS_EDIT_IDLE);
    expect(out.write).toBeNull();
  });

  test("the stepper is bounded at one and the maximum without writing either bound twice", () => {
    let state = mealPortionsEditReduce(MEAL_PORTIONS_EDIT_IDLE, { type: "step", stored: 1, delta: -1 }).state;
    expect(state).toEqual(MEAL_PORTIONS_EDIT_IDLE);
    state = mealPortionsEditReduce(MEAL_PORTIONS_EDIT_IDLE, { type: "step", stored: MAX_MEAL_PORTIONS, delta: 1 }).state;
    expect(state).toEqual(MEAL_PORTIONS_EDIT_IDLE);
    state = mealPortionsEditReduce(editing(MAX_MEAL_PORTIONS - 1), { type: "step", stored: 1, delta: 5 }).state;
    expect(state).toEqual(editing(MAX_MEAL_PORTIONS));
  });

  test("a submitted session is inert until the meal lands its count", () => {
    const submitted = mealPortionsEditReduce(editing(4), { type: "submit" }).state;
    expect(submitted).toEqual(submitting(4));
    expect(mealPortionsEditReduce(submitted, { type: "step", stored: 1, delta: 1 }).state).toEqual(submitting(4));
    expect(mealPortionsEditReduce(submitted, { type: "landed", count: 2 }).state).toEqual(submitting(4));
    expect(mealPortionsEditReduce(submitted, { type: "landed", count: 4 }).state).toEqual(MEAL_PORTIONS_EDIT_IDLE);
  });

  test("a portions write already in the queue is observed as submitting, never as a fresh edit", () => {
    const out = mealPortionsEditReduce(MEAL_PORTIONS_EDIT_IDLE, { type: "observed", count: 6 });
    expect(out.state).toEqual(submitting(6));
    expect(out.write).toBeNull();
    expect(mealPortionsEditReduce(out.state, { type: "step", stored: 1, delta: 1 }).state).toEqual(submitting(6));
  });

  test("a refused or failed write leaves the session idle, with no second write", () => {
    const submitted = mealPortionsEditReduce(editing(3), { type: "submit" });
    expect(submitted.write).toBe(3);
    for (const event of [{ type: "queue-refused" }, { type: "failed" }] as const) {
      const out = mealPortionsEditReduce(submitted.state, event);
      expect(out.state).toEqual(MEAL_PORTIONS_EDIT_IDLE);
      expect(out.write).toBeNull();
      expect(mealPortionsEditReduce(out.state, { type: "submit" }).write).toBeNull();
    }
  });
});
