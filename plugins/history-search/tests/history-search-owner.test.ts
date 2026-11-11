import { afterEach, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ToolRegistry } from "@yomni/tool-runtime";
import { AgentPluginRuntime } from "@yomni/agent-host";
import { readPluginManifest } from "@yomni/plugin-host/testing";
import { conversationRecordsClient } from "@yomni/plugin-sdk/conversation-records";
import {
  AgentSupportClient,
  AGENT_SUPPORT_CLEANUPS_CONTRACT,
} from "@yomni/plugin-sdk/agent-support";
import {
  HistorySearchClient,
  HISTORY_SEARCH_CONTRACT,
} from "@yomni/plugin-sdk/history-search";
import {
  CONVERSATION_RECORDS_QUERY,
  CONVERSATION_RECORDS_WRITE,
} from "@yomni/contracts/conversation-records";

const require = createRequire(import.meta.url);
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function fixture(root?: string) {
  const sources = ["conversations", "history-search", "agent-support"].map(
    (name) => {
      const directory = (process.env.YOMNI_PLUGINS_DIR ?? process.env.PAL_PLUGINS_DIR)
        ? resolve((process.env.YOMNI_PLUGINS_DIR ?? process.env.PAL_PLUGINS_DIR), name)
        : fileURLToPath(new URL(`../../${name}/`, import.meta.url));
      return {
        manifest: readPluginManifest(directory),
        output: join(directory, "dist", "index.cjs"),
      };
    },
  );
  root ??= await mkdtemp(join(tmpdir(), "pal-history-owner-"));
  const directory = root;
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => true,
    async (id) => join(directory, id),
  );
  cleanup.push(async () => {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  });
  for (const source of sources)
    runtime.add({
      manifest: source.manifest,
      load: async () => {
        delete require.cache[require.resolve(source.output!)];
        return require(source.output!);
      },
    });
  runtime.add({
    manifest: {
      id: "example.history-reader",
      name: "History reader",
      version: "1.0.0",
      apiVersion: 1,
      main: "consumer.js",
      permissions: [
        "pal.conversations.read",
        "pal.conversations.write",
        "pal.history.read",
        "pal.agent-support.manage",
      ],
      declarations: {},
      consumes: {
        records: { ...CONVERSATION_RECORDS_QUERY, autoBind: true },
        write: { ...CONVERSATION_RECORDS_WRITE, autoBind: true },
        search: { ...HISTORY_SEARCH_CONTRACT, autoBind: true },
        cleanups: { ...AGENT_SUPPORT_CLEANUPS_CONTRACT, autoBind: true },
      },
    },
    load: async () => ({ activate: async () => ({}) }),
  });
  await runtime.reconcile(
    new Set([...sources.map((s) => s.manifest.id), "example.history-reader"]),
  );
  expect(
    runtime
      .list()
      .filter((entry) => entry.error)
      .map((entry) => entry.error),
  ).toEqual([]);
  const handles = (alias: string) =>
    runtime.serviceHandle("example.history-reader", alias);
  return {
    runtime,
    root,
    records: conversationRecordsClient({
      query: handles("records"),
      write: handles("write"),
    }),
    search: new HistorySearchClient(handles("search")),
    support: new AgentSupportClient({ cleanups: handles("cleanups") }),
  };
}
const message = (id: string, content: string) => ({
  id,
  content,
  role: "user" as const,
  createdAt: new Date().toISOString(),
});

it("indexes public record commits, isolates unbound/project records and exposes current page generations", async () => {
  const f = await fixture();
  const record = await f.records.create({ title: "Independent conversation" });
  const first = await f.records.commit({
    id: record.id,
    expectedRevision: record.revision,
    appendMessages: Array.from({ length: 20 }, (_, n) =>
      message(String(n), `配置 needle ${n}`),
    ),
  });
  const page = await f.search.search(undefined, "needle");
  expect(page?.hits).toHaveLength(12);
  expect(page?.hits[0]).toEqual({ sessionId: record.id, messageId: "19" });
  expect(
    (await f.search.search(undefined, "needle", page!.nextOffset!))?.hits,
  ).toHaveLength(8);
  expect((await f.search.search("another-project", "needle"))?.hits).toEqual(
    [],
  );
  const before = page!.generation;
  await f.records.commit({
    id: record.id,
    expectedRevision: first.revision,
    messages: [message("changed", "新的内容")],
  });
  const changed = await f.search.search(undefined, "needle");
  expect(changed?.hits).toEqual([]);
  expect(changed?.generation).not.toBe(before);
  await expect(
    f.search.search("another-project", "needle", 0, {
      projectId: "bound-project",
    }),
  ).rejects.toThrow("scope");
});

it("erases the actual derived bytes through normal cleanup and does not restore deleted records after restart", async () => {
  const f = await fixture();
  const record = await f.records.create({ title: "Private" });
  const saved = await f.records.commit({
    id: record.id,
    expectedRevision: record.revision,
    appendMessages: [message("secret", "UNIQUE_PRIVATE_SEARCH_BODY_81723")],
  });
  expect(
    (await f.search.search(undefined, "UNIQUE_PRIVATE"))?.hits,
  ).toHaveLength(1);
  await f.records.remove({ id: record.id, expectedRevision: saved.revision });
  expect(
    await f.support
      .withScope({ sessionId: record.id, signal: new AbortController().signal })
      .deliverCleanup("pal.history-search", {
        sessionId: record.id,
        forgetDerivedData: true,
      }),
  ).toBe(true);
  // Read before searching: search synchronizes records and could hide a missed cleanup.
  expect(
    (
      await readFile(join(f.root, "pal.history-search", "search.sqlite"))
    ).includes(Buffer.from("unique_private_search_body_81723")),
  ).toBe(false);
  expect((await f.search.search(undefined, "UNIQUE_PRIVATE"))?.hits).toEqual(
    [],
  );
  await f.runtime.close();
  const next = await fixture(f.root);
  expect((await next.search.search(undefined, "UNIQUE_PRIVATE"))?.hits).toEqual(
    [],
  );
});

it("revokes old search handles on stop and rebuilds current record truth on reactivation", async () => {
  const f = await fixture();
  await f.runtime.reconcile(
    new Set([
      "pal.conversations",
      "pal.agent-support",
      "example.history-reader",
    ]),
  );
  await expect(f.search.search(undefined, "needle")).rejects.toThrow();
  await f.runtime.reconcile(
    new Set([
      "pal.conversations",
      "pal.history-search",
      "pal.agent-support",
      "example.history-reader",
    ]),
  );
  const current = new HistorySearchClient(
    f.runtime.serviceHandle("example.history-reader", "search"),
  );
  expect(await current.search(undefined, "needle")).toMatchObject({ hits: [] });
  await expect(f.search.search(undefined, "needle")).rejects.toThrow();
});
