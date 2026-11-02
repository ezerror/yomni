import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Conversation, SessionId } from "@anypal/contracts";
import { HistoryIndexRepository } from "../src/history-index-repository";
import { HistoryIndexClient } from "../src/history-index-client";
const id = "11111111-1111-4111-8111-111111111111" as SessionId;
const other = "22222222-2222-4222-8222-222222222222" as SessionId;
const context = {
  projectId: "p",
  sessionId: "current",
  runId: "r",
  signal: new AbortController().signal,
};
const value = (
  sessionId = id,
  projectId = "p",
  content = "配置路径 config/runtime.toml",
): Conversation => ({
  id: sessionId,
  projectId,
  title: "title",
  createdAt: "now",
  updatedAt: "now",
  messages: [
    {
      id: "u",
      role: "user",
      content,
      createdAt: "now",
      thinking: "private reasoning",
    },
  ],
});
async function worker(root: string) {
  // Keep the bundle under the repo so external native dependency resolution matches production.
  const directory = await mkdtemp(
    resolve("../../apps/desktop/artifacts/history-index-worker-"),
  );
  const path = join(directory, "history-index.worker.cjs");
  await build({
    entryPoints: [
      fileURLToPath(new URL("../src/history-index.worker.ts", import.meta.url)),
    ],
    outfile: path,
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
  });
  return new HistoryIndexClient(path, join(root, "history.sqlite"));
}

it("indexes literal Chinese and path substrings, persists revisions and prunes deleted sources", async () => {
  const root = await mkdtemp(join(tmpdir(), "history-index-"));
  const path = join(root, "index.sqlite");
  let index = new HistoryIndexRepository(path);
  try {
    index.update(value());
    index.update(value(other, "other"));
    for (const query of ["配置路径", "config/runtime", "TIME.TOML"])
      expect(index.search("p", query).hits).toEqual([
        { sessionId: id, messageId: "u" },
      ]);
    expect(index.search("p", "配置")).toMatchObject({
      indexed: false,
      hits: [{ sessionId: id }],
    });
    expect(index.search("p", '" OR *')).toMatchObject({ hits: [] });
    const generation = index.search("p", "配置").generation;
    index.close();
    index = new HistoryIndexRepository(path);
    index.update(value());
    expect(index.search("p", "配置").generation).toBe(generation);
    index.update(value(id, "p", "secret sk-" + "x".repeat(24)));
    expect(index.search("p", "配置").hits).toEqual([]);
    expect(index.search("p", "x".repeat(24)).hits).toEqual([]);
    expect(index.search("p", "REDACTED").hits).toHaveLength(1);
    index.prune([]);
    expect(index.search("other", "配置").hits).toEqual([]);
    expect(
      (await readFile(path)).includes(Buffer.from("private reasoning")),
    ).toBe(false);
  } finally {
    index.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("discards a corrupt derived index and falls back to authoritative scanning", async () => {
  const root = await mkdtemp(join(tmpdir(), "history-index-fallback-"));
  await writeFile(join(root, "history.sqlite"), "broken index");
  const index = await worker(root);
  try {
    await index.update(value());
    await index.remove(id); // Wait for removal of the failed derived copy.
    await expect(readFile(join(root, "history.sqlite"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await index.search("p", "配置", 0)).toBeNull();
  } finally {
    await index.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("appends one searchable message without deleting or reindexing 500 historical messages", async () => {
  const root = await mkdtemp(join(tmpdir(), "history-index-incremental-"));
  const path = join(root, "index.sqlite");
  const index = new HistoryIndexRepository(path);
  const inspect = new Database(path);
  try {
    const history = {
      ...value(),
      messages: Array.from({ length: 500 }, (_, position) => ({
        id: `m-${position}`,
        role: "user" as const,
        content: `Historical text ${position}`,
        createdAt: "now",
      })),
    };
    index.update(history);
    inspect.exec(
      "CREATE TABLE audit(kind TEXT); CREATE TRIGGER audit_insert AFTER INSERT ON messages BEGIN INSERT INTO audit VALUES('insert'); END; CREATE TRIGGER audit_delete AFTER DELETE ON messages BEGIN INSERT INTO audit VALUES('delete'); END;",
    );
    const start = performance.now();
    index.update({
      ...history,
      updatedAt: "later",
      messages: [
        ...history.messages,
        {
          id: "new",
          role: "assistant",
          content: "Unique appended text",
          createdAt: "later",
        },
      ],
    });
    const appendMs = performance.now() - start;
    expect(inspect.prepare("SELECT kind FROM audit").all()).toEqual([
      { kind: "insert" },
    ]);
    inspect.exec("DELETE FROM audit");
    index.update({ ...history, updatedAt: "metadata-only" });
    expect(inspect.prepare("SELECT kind FROM audit").all()).toEqual([
      { kind: "delete" },
    ]);
    expect(index.search("p", "Historical text 499").hits).toHaveLength(1);
    console.log(
      JSON.stringify({
        historyMessages: 500,
        indexAppendMs: appendMs,
        historicalRowsReindexed: 0,
      }),
    );
  } finally {
    inspect.close();
    index.close();
    await rm(root, { recursive: true, force: true });
  }
});
it("orders unchanged messages by conversation activity after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "history-index-migration-"));
  const path = join(root, "index.sqlite");
  let index = new HistoryIndexRepository(path);
  try {
    index.update({ ...value(), updatedAt: "2026-01-01" });
    index.update({ ...value(other), updatedAt: "2026-02-01" });
    index.close();
    index = new HistoryIndexRepository(path);
    expect(
      index.search("p", "配置路径").hits.map((hit) => hit.sessionId),
    ).toEqual([other, id]);
    index.update({ ...value(), updatedAt: "2026-03-01" });
    expect(
      index.search("p", "配置路径").hits.map((hit) => hit.sessionId),
    ).toEqual([id, other]);
  } finally {
    index.close();
    await rm(root, { recursive: true, force: true });
  }
});
