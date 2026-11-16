import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import manifest from "../yomni-manifest.json";
import { definePlugin } from "@yomni/plugin-sdk";
import { declaredTool } from "@yomni/plugin-sdk/agent";
import { randomUUID, createHash } from "node:crypto";
import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { PluginModule } from "@yomni/plugin-sdk";
import type { ToolContribution } from "@yomni/plugin-sdk/agent";
import { todoUi } from "./ui";

const definition = declaredTool(manifest, "todo_manage");
type Todo = { id: string; content: string; status: string };
const activateContributions: PluginModule["activate"] = async (host) => {
  const queues = new Map<string, Promise<unknown>>();
  const deleted = new Set<string>();
  const sessionKey = (sessionId: string) =>
    createHash("sha256").update(sessionId).digest("hex");
  const enqueue = <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const operation = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(run);
    queues.set(key, operation);
    void operation
      .finally(() => {
        if (queues.get(key) === operation) queues.delete(key);
      })
      .catch(() => {});
    return operation;
  };
  const execute: ToolContribution["execute"] = async (input, context) => {
    const { action, todoId, content, status } = input as {
      action: string;
      todoId?: string | string[];
      content?: string | string[];
      status?: string;
    };
    if (!["get", "add", "update", "delete"].includes(action))
      throw new Error("Invalid TODO action");
    const contents =
      content === undefined ? [] : Array.isArray(content) ? content : [content];
    if (
      (content !== undefined && !contents.length) ||
      contents.some((value) => typeof value !== "string" || !value.trim()) ||
      (action !== "add" && Array.isArray(content))
    )
      throw new Error("Invalid TODO content");
    if (
      status !== undefined &&
      !["pending", "inProgress", "completed", "cancelled"].includes(status)
    )
      throw new Error("Invalid TODO status");
    if (!context.sessionId)
      throw new Error("TODO requires a bound conversation");
    const key = sessionKey(context.sessionId);
    const assertAvailable = () => {
      context.signal.throwIfAborted();
      if (deleted.has(key))
        throw new Error(
          "This conversation was deleted. Start a new conversation.",
        );
    };
    return enqueue(key, async () => {
      assertAvailable();
      const path = join(host.storagePath, `${key}.json`);
      let todos: Todo[];
      try {
        todos = JSON.parse(await readFile(path, "utf8")) as Todo[];
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
        todos = [];
      }
      if (action === "get") return { todos };
      if (action === "add") {
        if (!contents.length) throw new Error("Content required");
        todos.push(
          ...contents.map((value) => ({
            id: randomUUID(),
            content: value.trim(),
            status: "pending",
          })),
        );
      } else {
        const ids = Array.isArray(todoId) ? todoId : [todoId];
        if (
          !ids.length ||
          new Set(ids).size !== ids.length ||
          ids.some(
            (id) =>
              typeof id !== "string" || !todos.some((todo) => todo.id === id),
          )
        )
          throw new Error("Unknown TODO ID or invalid batch");
        if (action === "delete")
          todos = todos.filter((todo) => !ids.includes(todo.id));
        else {
          for (const item of todos.filter((todo) => ids.includes(todo.id))) {
            if (typeof content === "string") item.content = content;
            if (status) item.status = status;
          }
        }
      }
      assertAvailable();
      const temporary = `${path}.tmp`;
      await writeFile(temporary, JSON.stringify(todos));
      assertAvailable();
      await rename(temporary, path);
      host.invalidateUi?.(context.sessionId);
      return { todos };
    });
  };
  const registered = await definePlugin((yomni) => {
    const declaration = manifest.declarations.provides.commands[0]!;
    yomni.command.register({
      ...declaration,
      visibility: "public",
      run: (input, execution) => execute(input, execution.context),
    });
    for (const slot of manifest.declarations.consumes.slots)
      yomni.slots.contribute(slot);
    for (const ui of todoUi((input, context) => {
      if (!host.command) throw new Error("Host command dispatcher unavailable");
      return host.command(context).execute("yomni.todo.manage", input);
    }))
      yomni.ui.register(ui);
  }).activate(host);
  return {
    ...registered,
    async sessionDeleted(event, signal) {
      const key = sessionKey(event.sessionId);
      deleted.add(key);
      await enqueue(key, async () => {
        signal.throwIfAborted();
        const path = join(host.storagePath, `${key}.json`);
        await rm(path, { force: true });
        await rm(`${path}.tmp`, { force: true });
        host.invalidateUi?.(event.sessionId);
      });
    },
    tools: [
      {
        definition,
        execute: (input, context) => {
          if (!host.command)
            throw new Error("Host command dispatcher unavailable");
          return host.command(context).execute("yomni.todo.manage", input);
        },
      },
    ],
  };
};

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
