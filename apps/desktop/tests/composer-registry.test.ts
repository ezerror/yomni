import { expect, it } from "vitest";
import { ComposerRegistry } from "../../../packages/plugin-host/src/composer-registry";
import type { ComposerContribution } from "@anypal/contracts";

const command = (
  extra: Partial<ComposerContribution> = {},
): ComposerContribution => ({
  id: "demo.command",
  title: "Example",
  kind: "command",
  requiredPermissions: [],
  execute: async () => [{ type: "insertText", text: "hello" }],
  ...extra,
});
const context = () => ({
  projectId: "allowed",
  sessionId: "session",
  runId: "composer",
  signal: new AbortController().signal,
});
const request = { locale: "en", query: "" };

it("selects one enabled workspace provider and validates its progress and binding", async () => {
  const registry = new ComposerRegistry(() => true);
  const updates: { label: string; detail?: string }[] = [];
  registry.register(
    "demo",
    [
      command({
        workspacePreparation: {
          plan: async () => ({ title: "Preparing", completedTitle: "Ready" }),
          prepare: async (_context, report) => {
            await report({ label: "Checking out", detail: "git worktree add" });
            return { resourceId: "resource", path: "C:/repo/tree" };
          },
        },
      }),
    ],
    [],
    new AbortController().signal,
  );
  const plan = await registry.workspacePlan(context());
  expect(plan).toEqual({
    id: "demo.command",
    title: "Preparing",
    completedTitle: "Ready",
  });
  await expect(
    registry.prepareWorkspace(plan!.id, context(), async (update) => {
      updates.push(update);
    }),
  ).resolves.toEqual({ resourceId: "resource", path: "C:/repo/tree" });
  expect(updates).toEqual([
    { label: "Checking out", detail: "git worktree add" },
  ]);
  registry.register(
    "second",
    [
      command({
        id: "second.command",
        workspacePreparation: {
          plan: async () => ({ title: "Second", completedTitle: "Done" }),
          prepare: async () => ({ resourceId: "second", path: "C:/other" }),
        },
      }),
    ],
    [],
    new AbortController().signal,
  );
  await expect(registry.workspacePlan(context())).rejects.toThrow(
    "Multiple workspace preparations",
  );
});

it("routes only fresh, explicitly selected submissions through permissioned handlers", async () => {
  const registry = new ComposerRegistry(() => true);
  const permissions = ["pal.runs.schedule", "pal.runs.delegate"] as const;
  const receipt = {
    sessionId: "11111111-1111-4111-8111-111111111111",
    runId: "22222222-2222-4222-8222-222222222222",
  };
  registry.register(
    "demo",
    [
      command({
        handlesSubmit: true,
        requiredPermissions: permissions,
        submit: async () => receipt,
      }),
    ],
    permissions,
    new AbortController().signal,
  );
  const input = {
    ...request,
    selection: {
      profileId: "model",
      model: "test",
      reasoningEffort: "medium" as const,
    },
  };
  await expect(
    registry.call("demo.command", "submit", input, context()),
  ).rejects.toThrow("new-conversation");
  await expect(
    registry.call("demo.command", "submit", request, {
      ...context(),
      sessionId: "",
    }),
  ).rejects.toThrow();
  await expect(
    registry.call("demo.command", "submit", input, {
      ...context(),
      sessionId: "",
    }),
  ).resolves.toEqual(receipt);
  expect(() =>
    registry.register(
      "other",
      [
        command({
          id: "other.command",
          handlesSubmit: true,
          submit: async () => receipt,
        }),
      ],
      [],
      new AbortController().signal,
    ),
  ).toThrow("permissions");
});

it("configuration commands cannot open another contribution's configuration", async () => {
  const registry = new ComposerRegistry(() => true);
  registry.register(
    "demo",
    [
      command({
        configurationUiId: "demo.config",
        execute: async () => [{ type: "configure", uiId: "foreign.config" }],
      }),
    ],
    [],
    new AbortController().signal,
  );
  await expect(
    registry.call("demo.command", "execute", request, context()),
  ).rejects.toThrow("Configuration UI");
});

it("admits a visible command message only with conversation write permission", async () => {
  const registry = new ComposerRegistry(() => true);
  registry.register(
    "demo",
    [
      command({
        execute: async () => [{ type: "appendMessage", text: "Done" }],
      }),
    ],
    [],
    new AbortController().signal,
  );
  await expect(
    registry.call("demo.command", "execute", request, context()),
  ).rejects.toThrow("pal.history.write");
  const permitted = new ComposerRegistry(() => true);
  permitted.register(
    "demo",
    [
      command({
        requiredPermissions: ["pal.history.write"],
        execute: async () => [{ type: "appendMessage", text: "Done" }],
      }),
    ],
    ["pal.history.write"],
    new AbortController().signal,
  );
  await expect(
    permitted.call("demo.command", "execute", request, context()),
  ).resolves.toEqual([{ type: "appendMessage", text: "Done" }]);
});

it("resolved coverage is bounded, unique, pinned and limited to the resolving provider", async () => {
  const consumed = {
    providerId: "demo.nodes",
    resourceId: "ancestor",
    revision: "body",
  };
  let values = [consumed];
  const registry = new ComposerRegistry(() => true);
  registry.register(
    "demo",
    [
      {
        id: "demo.nodes",
        title: "Nodes",
        kind: "mentionProvider",
        requiredPermissions: [],
        search: async () => ({ items: [] }),
        resolve: async () => ({
          text: "graph body",
          revision: "graph",
          truncated: false,
          consumedReferences: values,
        }),
      },
    ],
    [],
    new AbortController().signal,
  );
  expect(
    await registry.call("demo.nodes", "resolve", request, context()),
  ).toMatchObject({ consumedReferences: [consumed] });
  for (const invalid of [
    [{ ...consumed, providerId: "demo.other" }],
    [{ ...consumed, providerId: "foreign.nodes" }],
    [consumed, consumed],
    [{ ...consumed, revision: "" }],
    Array.from({ length: 1001 }, (_, i) => ({
      ...consumed,
      resourceId: `a-${i}`,
    })),
  ]) {
    values = invalid;
    await expect(
      registry.call("demo.nodes", "resolve", request, context()),
    ).rejects.toThrow();
  }
});

it("scopes discovery and invocation to the enabled project and removes contributions", async () => {
  const registry = new ComposerRegistry((_, project) => project === "allowed");
  const dispose = registry.register(
    "demo",
    [command()],
    [],
    new AbortController().signal,
  );
  expect(registry.list("other")).toEqual([]);
  expect(registry.list("allowed")[0]).toMatchObject({
    id: "demo.command",
    owner: "demo",
  });
  await expect(
    registry.call("demo.command", "execute", request, {
      ...context(),
      projectId: "other",
    }),
  ).rejects.toThrow("unavailable");
  await expect(
    registry.call("demo.command", "execute", request, context()),
  ).resolves.toEqual([{ type: "insertText", text: "hello" }]);
  dispose();
  expect(registry.list("allowed")).toEqual([]);
});

it("rejects ownership, undeclared permissions, and duplicate registrations atomically", () => {
  const registry = new ComposerRegistry(() => true);
  const signal = new AbortController().signal;
  expect(() =>
    registry.register("demo", [command({ id: "other.command" })], [], signal),
  ).toThrow("ownership");
  expect(() =>
    registry.register(
      "demo",
      [command({ requiredPermissions: ["pal.fs.read"] })],
      [],
      signal,
    ),
  ).toThrow("permission");
  expect(() =>
    registry.register("demo", [command(), command()], [], signal),
  ).toThrow("duplicate");
  expect(registry.list("allowed")).toEqual([]);
});

it("rejects oversized results and cancels uncooperative asynchronous handlers", async () => {
  const registry = new ComposerRegistry(() => true);
  const controller = new AbortController();
  registry.register(
    "demo",
    [
      command({
        execute: async () => [{ type: "insertText", text: "x".repeat(20001) }],
      }),
    ],
    [],
    controller.signal,
  );
  await expect(
    registry.call("demo.command", "execute", request, context()),
  ).rejects.toThrow();
  const hanging = new ComposerRegistry(() => true);
  hanging.register(
    "demo",
    [command({ execute: () => new Promise(() => {}) })],
    [],
    controller.signal,
  );
  const pending = hanging.call("demo.command", "execute", request, context());
  controller.abort(new Error("plugin stopped"));
  await expect(pending).rejects.toThrow("plugin stopped");
});
