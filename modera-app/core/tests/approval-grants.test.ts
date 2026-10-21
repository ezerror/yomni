import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolRegistry } from "@modera/agent-host";
import type { ToolContext, ToolContribution } from "@modera/contracts";
import { ApprovalGrants } from "../apps/desktop/src/main/tools/approval-grants";
import { ApprovalService } from "../apps/desktop/src/main/tools/approval-service";
import { ApprovalModeStore } from "../apps/desktop/src/main/tools/approval-mode";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "df-approval-"));
  roots.push(root);
  const path = join(root, "grants.json");
  const registry = new ToolRegistry();
  const tool: ToolContribution = {
    definition: {
      id: "search",
      title: "Search",
      description: "Search the web",
      inputSchema: { type: "object" },
      requiredPermissions: ["pal.network.fetch"],
    },
    execute: async () => ({}),
  };
  const unregister = registry.register("web", tool);
  const grants = new ApprovalGrants(path, registry);
  await grants.initialize();
  const service = new ApprovalService(grants);
  const controller = new AbortController();
  const context: ToolContext = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    signal: controller.signal,
  };
  const call = { id: "call", name: "search", input: {} };
  return {
    path,
    registry,
    tool,
    unregister,
    grants,
    service,
    context,
    call,
    controller,
  };
}
it("persists exact project tool approvals across restart, isolates scopes and supports revocation", async () => {
  const f = await fixture();
  const pending = f.service.request(f.call, f.context);
  await f.service.resolve(f.service.list()[0]!.id, true, true);
  expect(await pending).toBe(true);
  const reloaded = new ApprovalGrants(f.path, f.registry);
  await reloaded.initialize();
  expect(
    reloaded.has(
      reloaded.key("search", { ...f.context, sessionId: "another" })!,
    ),
  ).toBe(true);
  expect(
    reloaded.has(reloaded.key("search", { ...f.context, projectId: "other" })!),
  ).toBe(false);
  const fresh = new ApprovalService(reloaded);
  expect(
    await fresh.request(
      { ...f.call, input: { query: "different" } },
      f.context,
    ),
  ).toBe(true);
  expect(fresh.list()).toEqual([]);
  await fresh.revoke(fresh.remembered()[0]!.id);
  const again = fresh.request(f.call, f.context);
  expect(fresh.list()).toHaveLength(1);
  fresh.close();
  expect(await again).toBe(false);
  const disk = new ApprovalGrants(f.path, f.registry);
  await disk.initialize();
  expect(disk.list()).toEqual([]);
});
it("ask mode prompts even when a tool has a remembered approval", async () => {
  const f = await fixture();
  const first = f.service.request(f.call, f.context);
  await f.service.resolve(f.service.list()[0]!.id, true, true);
  await first;
  const store = new ApprovalModeStore(join(f.path, "..", "mode.json"));
  await store.initialize();
  const service = new ApprovalService(f.grants, store);
  const pending = service.request(f.call, f.context);
  expect(service.list()).toHaveLength(1);
  expect(service.list()[0]?.rememberScope).toBeUndefined();
  await service.resolve(service.list()[0]!.id, false);
  await expect(pending).resolves.toBe(false);
});
it("one-time approval does not persist; projectless approval stays in the current session", async () => {
  const f = await fixture();
  const pending = f.service.request(f.call, f.context);
  await f.service.resolve(f.service.list()[0]!.id, true);
  await pending;
  expect(f.grants.list()).toEqual([]);
  const { projectId: _project, ...context } = f.context;
  const next = f.service.request(f.call, context);
  await f.service.resolve(f.service.list()[0]!.id, true, true);
  await next;
  expect(f.grants.has(f.grants.key("search", context)!)).toBe(true);
  expect(
    f.grants.has(f.grants.key("search", { ...context, sessionId: "other" })!),
  ).toBe(false);
  expect(JSON.parse(await readFile(f.path, "utf8"))).toEqual([]);
});
it("does not reuse grants for a changed definition, owner or disabled tool", async () => {
  const f = await fixture();
  const pending = f.service.request(f.call, f.context);
  await f.service.resolve(f.service.list()[0]!.id, true, true);
  await pending;
  f.registry.setEnabled("search", false);
  expect(f.grants.key("search", f.context)).toBeUndefined();
  f.registry.setEnabled("search", true);
  f.unregister();
  let remove = f.registry.register("other", f.tool);
  expect(f.grants.has(f.grants.key("search", f.context)!)).toBe(false);
  remove();
  f.registry.register("web", {
    ...f.tool,
    definition: { ...f.tool.definition, description: "Changed" },
  });
  expect(f.grants.has(f.grants.key("search", f.context)!)).toBe(false);
});
it("rejects unknown or cancelled decisions and never remembers refusal", async () => {
  const f = await fixture();
  await expect(f.service.resolve("unknown", true, true)).rejects.toThrow();
  const pending = f.service.request(f.call, f.context);
  const id = f.service.list()[0]!.id;
  await expect(f.service.resolve(id, false, true)).rejects.toThrow();
  f.controller.abort();
  expect(await pending).toBe(false);
  await expect(f.service.resolve(id, true, true)).rejects.toThrow();
  expect(f.grants.list()).toEqual([]);
});
it("cancellation before a queued save prevents lasting authorization", async () => {
  const f = await fixture();
  const pending = f.service.request(f.call, f.context);
  const id = f.service.list()[0]!.id;
  const saved = f.service.resolve(id, true, true);
  f.controller.abort();
  await saved;
  expect(await pending).toBe(false);
  expect(f.grants.list()).toEqual([]);
});
