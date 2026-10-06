import { expect, it } from "vitest";
import { ComposerRegistry } from "../packages/plugin-host/src/composer-registry";
import type { ComposerContribution } from "@modera/contracts";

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

it("resolved coverage is bounded, unique, pinned and limited to the resolving provider", async () => {
  const consumed = { providerId: "demo.nodes", resourceId: "ancestor", revision: "body" };
  let values = [consumed];
  const registry = new ComposerRegistry(() => true);
  registry.register("demo", [{ id: "demo.nodes", title: "Nodes", kind: "mentionProvider", requiredPermissions: [], search: async () => ({ items: [] }), resolve: async () => ({ text: "graph body", revision: "graph", truncated: false, consumedReferences: values }) }], [], new AbortController().signal);
  expect(await registry.call("demo.nodes", "resolve", request, context())).toMatchObject({ consumedReferences: [consumed] });
  for (const invalid of [[{ ...consumed, providerId: "demo.other" }], [{ ...consumed, providerId: "foreign.nodes" }], [consumed, consumed], [{ ...consumed, revision: "" }], Array.from({ length: 1001 }, (_, i) => ({ ...consumed, resourceId: `a-${i}` }))]) {
    values = invalid;
    await expect(registry.call("demo.nodes", "resolve", request, context())).rejects.toThrow();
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
      [command({ requiredPermissions: ["workspace.read"] })],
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
