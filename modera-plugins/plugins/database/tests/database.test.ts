import { afterEach, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { databasePath, runQuery, validateQuery } from "../src/index";

const directories: string[] = [];
afterEach(async () => { for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }); });
test("queries in a worker with bounded results, parameter binding, transactions and read-only enforcement", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-db-test-")); directories.push(root);
  const path = join(root, "test.sqlite");
  const db = new Database(path); db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT UNIQUE); INSERT INTO items(name) VALUES ('one'), ('two')"); db.close();
  const signal = new AbortController().signal;
  const worker = resolve("plugins/database/dist/query.worker.cjs");
  const query = (sql: string, write = false, params: (string | number | null)[] = [], limit = 100) => runQuery(worker, { path, ...validateQuery({ path, sql, params, limit }, write) }, signal) as Promise<any>;
  expect((await query("SELECT * FROM items", false, [], 1)).truncated).toBe(true);
  expect((await query("SELECT name FROM items WHERE id = ?", false, [2])).rows).toEqual([{ name: "two" }]);
  expect((await query("INSERT INTO items(name) VALUES (?)", true, ["three"])).changes).toBe(1);
  await expect(query("INSERT INTO items(name) VALUES ('four'), ('one')", true)).rejects.toThrow();
  expect((await query("SELECT count(*) AS count FROM items")).rows).toEqual([{ count: "3" }]);
  await expect(runQuery(worker, { path, sql: "DELETE FROM items", params: [], limit: 10, write: false }, signal)).rejects.toThrow();
  await expect(query("SELECT 1; DELETE FROM items")).rejects.toThrow();
  const context = { workspacePath: root, sessionId: "s", runId: "r", signal };
  expect(await databasePath("test.sqlite", context)).toBe(path);
  await expect(databasePath("../outside.sqlite", context)).rejects.toThrow();
});
test("blocks connection-changing SQL and invalid bounds", () => {
  for (const sql of ["ATTACH 'other' AS other", "PRAGMA query_only=off", "BEGIN", "VACUUM INTO 'other'"]) expect(() => validateQuery({ path: "test", sql }, true)).toThrow();
  expect(() => validateQuery({ path: "test", sql: "SELECT 1", limit: 5000 }, false)).toThrow();
});
