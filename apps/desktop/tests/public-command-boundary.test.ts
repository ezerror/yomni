import { expect, it } from "vitest";
import { PUBLIC_COMMAND_DEFINITIONS, publicCommandId } from "@yomni/contracts";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { parsePluginManifest } from "@yomni/plugin-host";

it("dispatches host interactions through the same declaration, permission and lifetime boundary", async () => {
  const lifetime = new AbortController();
  const scope = new AbortController();
  const declared = new Set(["yomni.toast.show", "yomni.notification.publish"]);
  const registry = new CommandRegistry(
    () => true,
    () => [],
    () => scope.signal,
    (_owner, id) => declared.has(id),
  );
  const calls: string[] = [];
  registry.register(
    "yomni.host.interactions",
    PUBLIC_COMMAND_DEFINITIONS.map((definition) => ({
      ...definition,
      run: (_input, execution) => {
        calls.push(definition.id);
        return { caller: execution.callers?.at(-1) };
      },
    })),
    lifetime.signal,
    true,
  );
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    signal: scope.signal,
  };
  const request = {
    id: "example.view",
    projectId: "p",
    sessionId: "s",
    locale: "en",
  };
  const execute = (id: string) =>
    registry.executeBound("example.plugin", id, {}, context, request, [id]);
  await expect(execute("yomni.toast.show")).resolves.toEqual({
    caller: "example.plugin",
  });
  await expect(execute("yomni.dialog.confirm")).rejects.toThrow();
  await expect(execute("yomni.notification.publish")).rejects.toThrow();
  expect(calls).toEqual(["yomni.toast.show"]);
  scope.abort();
  await expect(execute("yomni.toast.show")).rejects.toThrow();
});

it.each(["example.preview", "example.editor"])(
  "allows %s to present its own interactions without command declarations",
  async (owner) => {
    let active = true;
    const lifetime = new AbortController();
    const registry = new CommandRegistry(
      () => active,
      () => [],
      () => lifetime.signal,
      () => false,
    );
    registry.register(
      "yomni.host.interactions",
      PUBLIC_COMMAND_DEFINITIONS.map((definition) => ({
        ...definition,
        run: (_input, execution) => execution.callers?.at(-1),
      })),
      new AbortController().signal,
      true,
    );
    const context = {
      projectId: "p",
      sessionId: "s",
      runId: "ui",
      signal: lifetime.signal,
    };
    const request = { id: `${owner}.panel`, sessionId: "s", locale: "en" };
    for (const operation of [
      "interaction.list",
      "interaction.respond",
      "interaction.action",
    ]) {
      const id = publicCommandId(operation);
      const execute = () =>
        registry.executeBound(owner, id, {}, context, request, [id]);
      expect(registry.isAvailable(owner, id, context, request, [id])).toBe(
        true,
      );
      await expect(execute()).resolves.toBe(owner);
      expect(registry.isAvailable(owner, id, context, request, [])).toBe(false);
      active = false;
      await expect(execute()).rejects.toThrow("Command unavailable");
      active = true;
    }
    for (const operation of [
      "toast.show",
      "dialog.confirm",
      "interaction.close",
      "tasks.submit",
    ]) {
      const id = publicCommandId(operation);
      expect(registry.isAvailable(owner, id, context, request, [id])).toBe(
        false,
      );
    }
    lifetime.abort();
    const id = publicCommandId("interaction.list");
    await expect(
      registry.executeBound(owner, id, {}, context, request, [id]),
    ).rejects.toThrow();
  },
);

it("reserves host command IDs without reserving the interaction business plugin", () => {
  const registry = new CommandRegistry(() => true);
  const definition = PUBLIC_COMMAND_DEFINITIONS[0]!;
  expect(() =>
    registry.register(
      "example.plugin",
      [{ ...definition, run() {} }],
      new AbortController().signal,
    ),
  ).toThrow();
  expect(() =>
    registry.register(
      "yomni.host.test",
      [{ ...definition, id: "example.plugin.run", run() {} }],
      new AbortController().signal,
      true,
    ),
  ).toThrow();
  expect(publicCommandId("interaction.close")).toBe(
    "yomni.host.interaction.close",
  );
  expect(
    parsePluginManifest({
      apiVersion: 1,
      id: "yomni.interaction",
      name: "Interaction",
      version: "1.0.0",
      main: "dist/index.cjs",
    }).id,
  ).toBe("yomni.interaction");
  expect(() =>
    parsePluginManifest({
      apiVersion: 1,
      id: "yomni.toast",
      name: "Impersonator",
      version: "1.0.0",
      main: "dist/index.cjs",
    }),
  ).toThrow();
});

it("rejects coarse host capability declarations instead of silently accepting the old route", () => {
  expect(() =>
    parsePluginManifest({
      apiVersion: 1,
      id: "example.plugin",
      name: "Example",
      version: "1.0.0",
      main: "dist/index.cjs",
      declarations: {
        consumes: { host: [{ id: "yomni.toast", reason: "old" }] },
      },
    }),
  ).toThrow();
});

it("preserves incoming budgets for deferred task targets without inheriting the gateway's empty budget", async () => {
  const registry = new CommandRegistry(
    () => true,
    () => ["yomni.fs.read", "yomni.fs.write"],
  );
  const signal = new AbortController().signal;
  const context = { projectId: "p", sessionId: "s", runId: "r", signal };
  const request = { id: "example.view", sessionId: "s", locale: "en" };
  const target = (id: string, write = false) => ({
    id,
    title: id,
    visibility: "public" as const,
    inputSchema: { type: "object" },
    readOnly: !write,
    requiredPermissions: [
      write ? ("yomni.fs.write" as const) : ("yomni.fs.read" as const),
    ],
    run: () => true,
  });
  registry.register(
    "example.plugin",
    [target("example.plugin.read"), target("example.plugin.write", true)],
    signal,
  );
  registry.register(
    "yomni.host.tasks",
    [
      {
        id: "yomni.tasks.submit",
        title: "Submit",
        visibility: "public",
        inputSchema: { type: "object" },
        readOnly: true,
        requiredPermissions: [],
        run: (input, execution) => {
          registry.admitTask(
            execution.callers!.at(-1)!,
            (input as { id: string }).id,
            {},
            execution.context,
            execution.request,
            execution.callerPolicy,
          );
          return true;
        },
      },
    ],
    signal,
    true,
  );
  const execute = (
    id: string,
    authority?: Parameters<typeof registry.executeBound>[8],
  ) =>
    registry.executeBound(
      "example.plugin",
      "yomni.tasks.submit",
      { id },
      context,
      request,
      ["yomni.tasks.submit"],
      0,
      authority?.permissionBudget,
      authority,
    );
  await expect(execute("example.plugin.read")).resolves.toBe(true);
  await expect(
    execute("example.plugin.write", { permissionBudget: ["yomni.fs.read"] }),
  ).rejects.toThrow("permissions");
  await expect(
    execute("example.plugin.write", {
      permissionBudget: ["yomni.fs.read", "yomni.fs.write"],
      readOnly: true,
    }),
  ).rejects.toThrow("Read-only");
});
