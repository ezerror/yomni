import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import { readPluginManifest } from "../../../packages/plugin-host/src/testing";
const manifest = readPluginManifest(new URL("..", import.meta.url));
import * as files from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginContext } from "@yomni/plugin-sdk";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { activate } from "../src";

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof files>();
  return {
    ...actual,
    writeFile: vi.fn(actual.writeFile),
    rm: vi.fn(actual.rm),
  };
});
const actual = await vi.importActual<typeof files>("node:fs/promises");
const roots: string[] = [];
afterEach(async () => {
  vi.mocked(files.writeFile).mockImplementation(actual.writeFile);
  vi.mocked(files.rm).mockImplementation(actual.rm);
  for (const root of roots.splice(0))
    await actual.rm(root, { recursive: true, force: true });
});
const pathFor = (root: string, id: string) =>
  join(root, `${createHash("sha256").update(id).digest("hex")}.json`);
async function fixture(root?: string) {
  root ??= await files.mkdtemp(join(tmpdir(), "yomni-todo-cleanup-"));
  if (!roots.includes(root)) roots.push(root);
  let registered: Awaited<ReturnType<typeof activate>>;
  const host = {
    pluginId: "yomni.todo",
    storagePath: root,
    signal: new AbortController().signal,
    invalidateUi: vi.fn(),
    grantedPermissions: new Set([
      "yomni.storage.read",
      "yomni.storage.write",
      "yomni.runs.observe",
    ]),
    command: (context: ToolContext) => ({
      execute: (id: string, input: unknown) =>
        registered!.commands!.find((command) => command.id === id)!.run!(
          input,
          {
            context,
            request: { id: "test", sessionId: context.sessionId, locale: "en" },
          } as never,
        ),
    }),
  } as unknown as PluginContext;
  const provider = await toolProviderFixture(activate, host, manifest);
  registered = provider.contributions;
  const execute = (sessionId: string, input: unknown) =>
    provider.invoke("todo_manage", input, {
      sessionId,
      runId: "run",
      projectId: "p",
      signal: new AbortController().signal,
    } as ToolContext);
  const cleanup = (sessionId: string, forgetDerivedData = false) =>
    provider.serviceCall(
      "yomni.agent-support.cleanup-provider",
      "deliver",
      { sessionId, projectId: "p", forgetDerivedData },
      {
        sessionId,
        projectId: "p",
        runId: "",
        signal: new AbortController().signal,
      },
    );
  return { root, execute, cleanup };
}

it.each([false, true])(
  "removes only the deleted conversation's tasks and temporary write, including replay and restart (forget=%s)",
  async (forget) => {
    const f = await fixture();
    await f.execute("deleted", { action: "add", content: "Remove this" });
    await f.execute("retained", { action: "add", content: "Keep this" });
    await files.writeFile(`${pathFor(f.root, "deleted")}.tmp`, "unfinished");
    await f.cleanup("deleted", forget);
    await f.cleanup("deleted", forget);
    await expect(files.stat(pathFor(f.root, "deleted"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      files.stat(`${pathFor(f.root, "deleted")}.tmp`),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      f.execute("deleted", { action: "add", content: "Late write" }),
    ).rejects.toThrow("deleted");
    const restarted = await fixture(f.root);
    expect(await restarted.execute("deleted", { action: "get" })).toEqual({
      todos: [],
    });
    expect(
      await restarted.execute("retained", { action: "get" }),
    ).toMatchObject({ todos: [{ content: "Keep this" }] });
  },
);

it("waits for an in-flight write and prevents pending writes from recreating a deleted list", async () => {
  const f = await fixture();
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const started = new Promise<void>((done) => {
    entered = done;
  });
  vi.mocked(files.writeFile).mockImplementationOnce(async (...args) => {
    await actual.writeFile(...args);
    entered();
    await gate;
  });
  const writing = f.execute("deleted", { action: "add", content: "In flight" });
  const rejectedWrite = expect(writing).rejects.toThrow("deleted");
  await started;
  const queued = f.execute("deleted", { action: "add", content: "Queued" });
  const rejectedQueued = expect(queued).rejects.toThrow("deleted");
  const cleanup = f.cleanup("deleted");
  release();
  await Promise.all([rejectedWrite, rejectedQueued, cleanup]);
  expect(await files.readdir(f.root)).toEqual([]);
});

it("propagates a storage failure so the host can replay cleanup after reactivation", async () => {
  const f = await fixture();
  await f.execute("deleted", { action: "add", content: "Retry cleanup" });
  vi.mocked(files.rm).mockRejectedValueOnce(new Error("file locked"));
  await expect(f.cleanup("deleted")).rejects.toThrow("file locked");
  const reactivated = await fixture(f.root);
  await reactivated.cleanup("deleted");
  expect(await files.readdir(f.root)).toEqual([]);
});
