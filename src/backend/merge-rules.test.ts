// A sign-in merges the anonymous account into the real one and deletes its row: whatever no rule
// names is lost (calodex_app#4899). These fail on a table or a column somebody added and forgot.
import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MERGE_COLUMNS, MERGE_TABLES, RLS_TABLES } from "./store.pg.ts";

const src = readFileSync(join(import.meta.dir, "store.pg.ts"), "utf8");
const merge = src.slice(src.indexOf("    async mergeUsers("), src.indexOf("    async getProfile("));
const paid = src.slice(src.indexOf("async function writeEntitlement("), src.indexOf("async function writeEntitlement(") + 1500);
const free = merge.includes("writeFreeDays")
  ? src.slice(src.indexOf("async function writeFreeDays("), src.indexOf("async function writeFreeDays(") + 1000)
  : "";

it("has a merge rule for every user-scoped table, and a statement for every rule of its own", () => {
  expect(Object.keys(MERGE_TABLES).sort()).toEqual(Object.keys(RLS_TABLES).sort());
  for (const [table, rule] of Object.entries(MERGE_TABLES)) {
    if (rule === "own") expect([table, new RegExp(`(update|insert into|delete from) ${table}\\b`).test(merge)]).toEqual([table, true]);
    if (rule === "moves") expect([table, RLS_TABLES[table]]).toEqual([table, "user_id"]);
  }
});

it("has a merge rule for every column of users the schema adds, and writes the ones it says it moves", () => {
  const created = src.slice(src.indexOf("create table if not exists users ("), src.indexOf(");", src.indexOf("create table if not exists users (")));
  const columns = new Set([
    ...[...created.matchAll(/^ {2}([a-z_]+) +[a-z]/gm)].map((m) => m[1]!),
    ...[...src.matchAll(/alter table users add column (?:if not exists )?([a-z_]+)/g)].map((m) => m[1]!),
  ]);
  expect(Object.keys(MERGE_COLUMNS).sort()).toEqual([...columns].sort());
  for (const [column, rule] of Object.entries(MERGE_COLUMNS)) {
    if (rule === "own") expect([column, (merge + paid + free).includes(column)]).toEqual([column, true]);
  }
});
