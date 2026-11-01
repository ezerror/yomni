import { expect, it, vi } from "vitest";
import { PluginRuntime } from "@anypal/plugin-host";
import { WORKSPACE_MODE_SLOT } from "@anypal/contracts";
import type {
  PluginContext,
  ServiceCallContext,
  SessionId,
} from "@anypal/contracts";
import { conversationDataSource } from "../src/main/plugins/embedded/conversation-data";
import { toolPresentationSource } from "../src/main/plugins/embedded/tool-presentation";
import {
  workspaceShellSource,
  WORKSPACE_SHELL_OWNER,
} from "../src/main/plugins/embedded/workspace-modes";
import type { ConversationService } from "../src/main/services/conversation-service";
import { validateDeclarations } from "../../../packages/plugin-host/src/declarations";

it("starts workspace composition with no business provider registered", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  runtime.add(workspaceShellSource);
  try {
    await runtime.reconcile(new Set([WORKSPACE_SHELL_OWNER]));
    expect(
      runtime.available(WORKSPACE_SHELL_OWNER),
      JSON.stringify(runtime.list()),
    ).toBe(true);
    expect(runtime.slots.owner(WORKSPACE_MODE_SLOT)).toBe(
      WORKSPACE_SHELL_OWNER,
    );
  } finally {
    await runtime.close();
  }
});

it("releases conversation observers and discards queued events from a stopped activation", async () => {
  let listeners = 0;
  let finish: ((value: unknown) => void) | undefined;
  const get = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const provider = conversationDataSource({
    onCreated() {
      ++listeners;
      return () => {
        --listeners;
      };
    },
    get,
  } as unknown as ConversationService);
  const event = {
    type: "run.started" as const,
    sessionId: "session" as SessionId,
    runId: "run" as never,
  };
  provider.publishRunEvent(event);
  expect(get).not.toHaveBeenCalled();
  expect(listeners).toBe(0);
  const module = await provider.source.load();
  const first = new AbortController();
  await module.activate({ signal: first.signal } as PluginContext);
  expect(listeners).toBe(1);
  provider.publishRunEvent(event);
  await Promise.resolve();
  expect(get).toHaveBeenCalledOnce();
  first.abort();
  expect(listeners).toBe(0);
  provider.publishRunEvent(event);
  const second = new AbortController();
  const contributions = await module.activate({
    signal: second.signal,
  } as PluginContext);
  expect(listeners).toBe(1);
  finish?.({ id: "session", projectId: "project" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const context: ServiceCallContext = {
    caller: "example.reader",
    depth: 1,
    projectId: "project",
    signal: second.signal,
  };
  const page = await contributions!.services![
    "pal.app-conversations.events"
  ]!.methods.since!.call({ cursor: 0 }, context);
  expect(page).toMatchObject({ reset: true, events: [] });
  expect(() =>
    validateDeclarations(provider.source.manifest, contributions),
  ).not.toThrow();
  second.abort();
  expect(listeners).toBe(0);
});

it("registers and removes tool presentation slots through ordinary provider activation", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  const id = toolPresentationSource.manifest.id;
  const slot = "pal.app-tools.ui.tool.result";
  runtime.add(toolPresentationSource);
  try {
    expect(runtime.slots.owner(slot)).toBeUndefined();
    await runtime.reconcile(new Set([id]));
    expect(runtime.available(id), JSON.stringify(runtime.list())).toBe(true);
    expect(runtime.slots.owner(slot)).toBe(id);
    expect(
      runtime.slots.resolve(id, slot, { tool: {}, locale: "en" }, "project")
        .mode,
    ).toBe("ui");
    await runtime.reconcile(new Set());
    expect(runtime.slots.owner(slot)).toBeUndefined();
    expect(() => runtime.slots.resolve(id, slot, {}, "project")).toThrow(
      "Slot unavailable",
    );
  } finally {
    await runtime.close();
  }
});

it("rejects access metadata that advertises a nonexistent service event", async () => {
  const source = conversationDataSource({
    onCreated: () => () => {},
  } as unknown as ConversationService).source;
  const controller = new AbortController();
  try {
    const contributions = await (
      await source.load()
    ).activate({ signal: controller.signal } as PluginContext);
    const manifest = structuredClone(source.manifest);
    const access = manifest.declarations!.provides!.access!.find(
      (item) => item.target.kind === "service-event",
    )!;
    Object.assign(access.target, { operation: "missing" });
    expect(() => validateDeclarations(manifest, contributions)).toThrow(
      "Access target operation is not provided",
    );
  } finally {
    controller.abort();
  }
});
