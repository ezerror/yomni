import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import { readPluginManifest } from "../../../packages/plugin-host/src/testing";
const manifest = readPluginManifest(new URL("..", import.meta.url));
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { activate as todo } from "../src";

it("TODO persists scoped lists, serializes writes and rejects unknown IDs", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-todo-test-"));
  try {
    let registered: Awaited<ReturnType<typeof todo>>;
    const host = {
      command: (context: any) => ({
        execute: async (id: string, input: unknown) => {
          const command = registered!.commands!.find((item) => item.id === id)!;
          return command.run!(input, {
            context,
            request: { id: "test", sessionId: context.sessionId, locale: "en" },
          } as any);
        },
      }),
      pluginId: "yomni.todo",
      storagePath: root,
      grantedPermissions: new Set<"yomni.storage.read" | "yomni.storage.write">(
        ["yomni.storage.read", "yomni.storage.write"],
      ),
      signal: new AbortController().signal,
      invalidateUi: vi.fn(),
    };
    const provider = await toolProviderFixture(todo, host, manifest);
    const contributions = (registered = provider.contributions);
    expect(
      contributions!.renderers!.find((item) => item.id === "yomni.todo.panel"),
    ).toMatchObject({ hostRenderer: "todo-panel" });
    expect(
      manifest.declarations?.consumes?.slots?.find(
        (item) => item.content.renderer === "yomni.todo.panel",
      )?.target,
    ).toEqual({ slot: "yomni.composer.before-input", version: 1 });
    const execute = (
      input: unknown,
      context: import("@yomni/contracts").ToolContext,
    ) => provider.invoke("todo_manage", input, context);
    const context = {
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    };
    const view = () => {
      const panel = registered!.renderers!.find((item) => item.id === "yomni.todo.panel")!;
      return panel.render({ id: panel.id, sessionId: context.sessionId, locale: "en" }, context);
    };
    expect(await view()).toMatchObject({ hidden: true, data: { todos: [] } });
    await Promise.all([
      execute({ action: "add", content: "first" }, context),
      execute({ action: "add", content: "second" }, context),
    ]);
    const result = (await execute({ action: "get" }, context)) as {
      todos: { id: string; status: string }[];
    };
    expect(result.todos).toHaveLength(2);
    expect(await view()).toMatchObject({ hidden: false, data: result });
    expect(host.invalidateUi).toHaveBeenCalledWith("s");
    await expect(
      execute({ action: "add", content: ["valid", " "] }, context),
    ).rejects.toThrow("content");
    const batch = (await execute(
      { action: "add", content: ["third", "fourth", "fifth"] },
      context,
    )) as { todos: { id: string }[] };
    expect(batch.todos).toHaveLength(5);
    const ids = batch.todos.slice(2).map((item) => item.id);
    await expect(
      execute(
        { action: "update", todoId: [ids[0], "unknown"], status: "completed" },
        context,
      ),
    ).rejects.toThrow("Unknown");
    expect(await execute({ action: "get" }, context)).toMatchObject({
      todos: Array.from({ length: 5 }, () => ({ status: "pending" })),
    });
    expect(
      await execute(
        { action: "update", todoId: ids, status: "completed" },
        context,
      ),
    ).toMatchObject({
      todos: [
        { status: "pending" },
        { status: "pending" },
        { status: "completed" },
        { status: "completed" },
        { status: "completed" },
      ],
    });
    await execute({ action: "delete", todoId: ids }, context);
    expect(
      await execute({ action: "get" }, { ...context, sessionId: "other" }),
    ).toEqual({ todos: [] });
    await expect(
      execute({ action: "delete", todoId: "invented" }, context),
    ).rejects.toThrow("Unknown");
    await execute(
      { action: "update", todoId: result.todos[0]!.id, status: "completed" },
      context,
    );
    const reopened = await toolProviderFixture(todo, host, manifest);
    registered = reopened.contributions;
    expect(
      await reopened.invoke("todo_manage", { action: "get" }, context),
    ).toMatchObject({
      todos: [{ status: "completed" }, { status: "pending" }],
    });
    const longContent = "Large task body ".repeat(400);
    const largeBatch = (await reopened.invoke(
      "todo_manage",
      {
        action: "add",
        content: Array.from({ length: 600 }, (_, index) =>
          index === 0 ? longContent : `Batch task ${index}`,
        ),
      },
      context,
    )) as { todos: { id: string; content: string; status: string }[] };
    expect(largeBatch.todos).toHaveLength(602);
    expect(largeBatch.todos[2]!.content).toBe(longContent.trim());
    const largeIds = largeBatch.todos.slice(2).map((item) => item.id);
    const changed = (await reopened.invoke(
      "todo_manage",
      { action: "update", todoId: largeIds, status: "completed" },
      context,
    )) as typeof largeBatch;
    expect(
      changed.todos.slice(2).every((item) => item.status === "completed"),
    ).toBe(true);
    const restarted = await toolProviderFixture(todo, host, manifest);
    registered = restarted.contributions;
    expect(
      await restarted.invoke("todo_manage", { action: "get" }, context),
    ).toEqual(changed);
    await restarted.invoke(
      "todo_manage",
      { action: "delete", todoId: largeIds },
      context,
    );
    expect(
      await restarted.invoke("todo_manage", { action: "get" }, context),
    ).toMatchObject({
      todos: [{ status: "completed" }, { status: "pending" }],
    });
    await restarted.invoke(
      "todo_manage",
      { action: "delete", todoId: result.todos.map((item) => item.id) },
      context,
    );
    expect(await view()).toMatchObject({ hidden: true, data: { todos: [] } });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
