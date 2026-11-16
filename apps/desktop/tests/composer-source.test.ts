import { expect, it } from "vitest";
import type { ComposerContribution } from "@yomni/contracts/composer";
import { composerSourceFixture } from "../../../tools/test-fixtures/composer-source";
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
const request = { locale: "en", query: "" };
it("routes explicitly selected new-conversation submissions through their declared local handler", async () => {
  const permissions = ["yomni.runs.schedule", "yomni.runs.delegate"],
    receipt = {
      sessionId: "11111111-1111-4111-8111-111111111111",
      runId: "22222222-2222-4222-8222-222222222222",
    };
  const source = composerSourceFixture(
    "demo",
    [
      command({
        handlesSubmit: true,
        requiredPermissions: permissions,
        submit: async () => receipt,
      }),
    ],
    permissions,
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
    source.call("demo.command", "submit", input, { sessionId: "session" }),
  ).rejects.toThrow("new-conversation");
  await expect(
    source.call("demo.command", "submit", request),
  ).rejects.toThrow();
  await expect(source.call("demo.command", "submit", input)).resolves.toEqual(
    receipt,
  );
  expect(() =>
    composerSourceFixture("other", [
      command({
        id: "other.command",
        handlesSubmit: true,
        submit: async () => receipt,
      }),
    ]),
  ).toThrow("permissions");
  await source.close();
});
it("keeps configuration commands within their declared configuration UI", async () => {
  const source = composerSourceFixture("demo", [
    command({
      configurationUiId: "demo.config",
      execute: async () => [{ type: "configure", uiId: "foreign.config" }],
    }),
  ]);
  await expect(source.call("demo.command", "execute", request)).rejects.toThrow(
    "Configuration UI",
  );
  await source.close();
});
it("admits visible command messages only with the producer conversation-write permission", async () => {
  const invalid = composerSourceFixture("demo", [
    command({ execute: async () => [{ type: "appendMessage", text: "Done" }] }),
  ]);
  await expect(
    invalid.call("demo.command", "execute", request),
  ).rejects.toThrow("yomni.history.write");
  await invalid.close();
  const source = composerSourceFixture(
    "demo",
    [
      command({
        requiredPermissions: ["yomni.history.write"],
        execute: async () => [{ type: "appendMessage", text: "Done" }],
      }),
    ],
    ["yomni.history.write"],
  );
  await expect(
    source.call("demo.command", "execute", request),
  ).resolves.toEqual([{ type: "appendMessage", text: "Done" }]);
  await source.close();
});
it("keeps complete resolved coverage unique, pinned and within its resolving provider", async () => {
  const consumed = {
    providerId: "demo.nodes",
    resourceId: "ancestor",
    revision: "body",
  };
  let values = [consumed];
  const source = composerSourceFixture("demo", [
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
  ]);
  expect(await source.call("demo.nodes", "resolve", request)).toMatchObject({
    consumedReferences: [consumed],
  });
  for (const invalid of [
    [{ ...consumed, providerId: "demo.other" }],
    [{ ...consumed, providerId: "foreign.nodes" }],
    [consumed, consumed],
    [{ ...consumed, revision: "" }],
  ]) {
    values = invalid;
    await expect(
      source.call("demo.nodes", "resolve", request),
    ).rejects.toThrow();
  }
  values = Array.from({ length: 1001 }, (_, i) => ({
    ...consumed,
    resourceId: `a-${i}`,
  }));
  expect(await source.call("demo.nodes", "resolve", request)).toMatchObject({
    consumedReferences: values,
  });
  await source.close();
});
it("rejects invalid ownership, permissions and duplicate entries while preserving complete edits", async () => {
  expect(() =>
    composerSourceFixture("demo", [command({ id: "other.command" })]),
  ).toThrow("ownership");
  expect(() =>
    composerSourceFixture("demo", [
      command({ requiredPermissions: ["yomni.fs.read"] }),
    ]),
  ).toThrow("permission");
  expect(() => composerSourceFixture("demo", [command(), command()])).toThrow(
    "duplicate",
  );
  const source = composerSourceFixture("demo", [
    command({
      execute: async () => [{ type: "insertText", text: "x".repeat(20001) }],
    }),
  ]);
  await expect(
    source.call("demo.command", "execute", request),
  ).resolves.toEqual([{ type: "insertText", text: "x".repeat(20001) }]);
  await source.close();
});
