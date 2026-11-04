import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preferenceScopeKey } from "@anypal/contracts/preference-scope";
import type { ToolDefinition } from "@anypal/contracts";
import { ToolPreferences } from "../src/preferences";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "tool-preferences-"));
  roots.push(root);
  const path = join(root, "tools.json"),
    store = new ToolPreferences(path);
  await store.initialize();
  const definitions: ToolDefinition[] = Array.from(
    { length: 160 },
    (_, index) => ({
      id: `tool_${index}`,
      title: `Tool ${index}`,
      description: "Test",
      inputSchema: { type: "object" },
      requiredPermissions: [],
    }),
  );
  return { path, store, definitions };
}
it("uses the provider's resident default and preserves a saved user override after restart", async () => {
  const f = await fixture(),
    definition = { ...f.definitions[0]!, loadingMode: "resident" as const };
  expect(
    f.store.loading(definition.id, definition, preferenceScopeKey({})),
  ).toBe("resident");
  await f.store.setLoading(preferenceScopeKey({}), definition.id, "off");
  const reopened = new ToolPreferences(f.path);
  await reopened.initialize();
  expect(
    reopened.loading(definition.id, definition, preferenceScopeKey({})),
  ).toBe("off");
});
it("inherits global and project modes into isolated sessions and clears explicit overrides", async () => {
  const f = await fixture(),
    tool = f.definitions[0]!,
    global = preferenceScopeKey({}),
    project = { projectId: "p" },
    session = { projectId: "p", sessionId: "a" },
    other = { projectId: "p", sessionId: "b" };
  await f.store.setLoading(global, tool.id, "off");
  await f.store.setLoading(preferenceScopeKey(project), tool.id, "resident");
  expect(
    f.store.loading(tool.id, tool, preferenceScopeKey(session), session),
  ).toBe("resident");
  await f.store.setLoading(preferenceScopeKey(session), tool.id, "on-demand");
  expect(
    f.store.loading(tool.id, tool, preferenceScopeKey(session), session),
  ).toBe("on-demand");
  expect(f.store.loading(tool.id, tool, preferenceScopeKey(other), other)).toBe(
    "resident",
  );
  await f.store.setLoading(preferenceScopeKey(session), tool.id, null);
  expect(
    f.store.loading(tool.id, tool, preferenceScopeKey(session), session),
  ).toBe("resident");
  expect(
    f.store.loading(
      tool.id,
      tool,
      preferenceScopeKey({ sessionId: "projectless" }),
      { sessionId: "projectless" },
    ),
  ).toBe("off");
});
it("persists all selected residents across restart and preserves explicit modes", async () => {
  const f = await fixture(),
    key = preferenceScopeKey({});
  await f.store.setLoading(
    key,
    f.definitions.map((tool) => tool.id),
    "resident",
  );
  await f.store.setLoading(key, "tool_0", "on-demand");
  const reopened = new ToolPreferences(f.path);
  await reopened.initialize();
  expect(reopened.loading("tool_0", f.definitions[0]!, key)).toBe("on-demand");
  expect(
    f.definitions
      .slice(1)
      .every((tool) => reopened.loading(tool.id, tool, key) === "resident"),
  ).toBe(true);
});
it("inherits unrestricted resident batches while serializing project overrides", async () => {
  const f = await fixture(),
    project = { projectId: "p" },
    key = preferenceScopeKey(project),
    global = preferenceScopeKey({});
  await f.store.setLoading(
    global,
    f.definitions.slice(0, 159).map((tool) => tool.id),
    "resident",
  );
  await f.store.setLoading(key, "tool_159", "resident");
  await f.store.setLoading(global, "tool_159", "resident");
  const results = await Promise.allSettled([
    f.store.setLoading(key, "tool_0", "off"),
    f.store.setLoading(key, "tool_159", "resident"),
  ]);
  expect(results.every((result) => result.status === "fulfilled")).toBe(true);
  const reopened = new ToolPreferences(f.path);
  await reopened.initialize();
  expect(reopened.loading("tool_0", f.definitions[0]!, key, project)).toBe(
    "off",
  );
  expect(
    f.definitions
      .slice(1)
      .every(
        (tool) => reopened.loading(tool.id, tool, key, project) === "resident",
      ),
  ).toBe(true);
});
it("uses the same persisted scope switches and owner reset for directory and execution", async () => {
  const f = await fixture(),
    project = { projectId: "p" },
    session = { projectId: "p", sessionId: "a" };
  await f.store.setEnabled(["tool_0"], false, {});
  await f.store.setEnabled(["tool_0"], true, project);
  expect(f.store.enabledState("tool_0", session)).toMatchObject({
    scopeEnabled: true,
    scopeSource: "project",
    scopeOverride: null,
  });
  await f.store.setEnabled(["tool_0"], false, session);
  expect(f.store.enabledState("tool_0", session)).toMatchObject({
    scopeEnabled: false,
    scopeSource: "overlay",
    scopeOverride: false,
  });
  await f.store.setEnabled(["tool_0"], null, session);
  expect(f.store.enabled("tool_0", session)).toBe(true);
  const key = preferenceScopeKey(project);
  await f.store.setOwner(key, "provider", false);
  expect(f.store.ownerEnabled("provider", key, project)).toBe(false);
  await f.store.setOwner(key, "provider", null);
  expect(f.store.ownerEnabled("provider", key, project)).toBe(true);
});
it("keeps a settings projection consistent across preference writes and resolves its scope once", async () => {
  const f = await fixture(),
    tool = f.definitions[0]!,
    session = { projectId: "p", sessionId: "s" },
    key = "opaque-settings-scope";
  await f.store.setLoading("", tool.id, "resident");
  await f.store.setLoading(
    preferenceScopeKey({ projectId: "p" }),
    tool.id,
    "off",
  );
  await f.store.setLoading(key, tool.id, "on-demand");
  await f.store.setEnabled([tool.id], false, { projectId: "p" });
  await f.store.setEnabled([tool.id], true, session);
  let scopeReads = 0;
  const projection = f.store.projection(key, {
    get projectId() {
      scopeReads++;
      return session.projectId;
    },
    get sessionId() {
      scopeReads++;
      return session.sessionId;
    },
  });
  const preparedReads = scopeReads;
  expect(projection.tool(tool)).toEqual({
    scopeEnabled: true,
    scopeSource: "overlay",
    scopeOverride: true,
    loadingMode: "on-demand",
    loadingOverride: "on-demand",
    source: "overlay",
  });
  for (const definition of f.definitions) {
    projection.tool(definition);
    projection.ownerEnabled("provider");
  }
  expect(scopeReads).toBe(preparedReads);
  await f.store.setLoading(key, tool.id, "off");
  await f.store.setEnabled([tool.id], false, session);
  await f.store.setOwner(key, "provider", false);
  expect(projection.tool(tool).loadingMode).toBe("on-demand");
  expect(projection.tool(tool).scopeEnabled).toBe(true);
  expect(projection.ownerEnabled("provider")).toBe(true);
  const current = f.store.projection(key, session);
  expect(current.tool(tool)).toMatchObject({
    loadingMode: "off",
    scopeEnabled: false,
    scopeOverride: false,
  });
  expect(current.ownerEnabled("provider")).toBe(false);
  await f.store.setLoading(key, tool.id, null);
  await f.store.setEnabled([tool.id], null, session);
  await f.store.setOwner(key, "provider", null);
  const inherited = f.store.projection(key, session);
  expect(inherited.tool(tool)).toMatchObject({
    loadingMode: "off",
    loadingOverride: null,
    scopeEnabled: false,
    scopeSource: "project",
    scopeOverride: null,
    source: "global",
  });
  expect(inherited.ownerEnabled("provider")).toBe(true);
});
