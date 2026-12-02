import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { PluginSource } from "@yomni/plugin-host";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { createToolProvider } from "@yomni/plugin-sdk/tool-provider";
import { conversationOwner } from "../../../tools/test-fixtures/conversation-owner";
import { builtSource } from "../../../tools/test-fixtures/run-owner";

it("composes real approvals, previews, live execution and persisted results without a project owner", async () => {
  let client!: AgentToolsClient;
  let entered!: () => void, finish!: () => void;
  const running = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const definition = {
    id: "render",
    title: "Render",
    description: "Render a result",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
    requiredPermissions: [],
  };
  const provider: PluginSource = {
    manifest: {
      id: "example.render",
      name: "Render",
      version: "1",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: [],
      tools: [definition],
      provides: {
        "example.render.tools": {
          contract: "yomni.tools.provider",
          apiVersion: 1,
          transport: "reference",
        },
      },
      consumes: {
        toolAuthorizations: {
          contract: "yomni.tools.authorizations",
          apiVersion: 1,
          transport: "reference",
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    },
    load: async () => ({
      activate: async (host) => ({
        services: {
          "example.render.tools": createToolProvider(host, [
            {
              definition,
              observeInputDelta: (delta) =>
                delta === "file"
                  ? { path: "input", text: "partial", added: 1, removed: 0 }
                  : { data: { node: "a" } },
              execute: async () => {
                entered();
                await gate;
                return { output: "REAL RESULT" };
              },
            },
          ]),
        },
      }),
    }),
  };
  const consumer: PluginSource = {
    manifest: {
      id: "test.view",
      name: "Tool view",
      version: "1",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: [
        "yomni.agent-tools.read",
        "yomni.agent-tools.execute",
        "yomni.agent-tools.manage",
      ],
      consumes: {
        catalog: {
          contract: "yomni.agent-tools.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        execution: {
          contract: "yomni.agent-tools.execution",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
        management: {
          contract: "yomni.agent-tools.management",
          apiVersion: 1,
          autoBind: true,
        },
        approvals: {
          contract: "yomni.agent-tools.approvals",
          apiVersion: 1,
          autoBind: true,
        },
      },
    },
    load: async () => ({
      activate: async (host) => {
        client = new AgentToolsClient(host.services!);
      },
    }),
  };
  const h = await conversationOwner({
    sources: [await builtSource("agent-tools"), provider, consumer],
  });
  const conversation = await h.conversations.create(undefined);
  await h.conversations.appendMessage(
    conversation.id,
    {
      id: "input",
      role: "user",
      content: "Render",
      createdAt: new Date().toISOString(),
    },
    undefined,
  );
  await h.conversations.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: randomUUID(),
    path: "/real-bound-workspace",
  });
  const signal = new AbortController(),
    scope = { sessionId: conversation.id, signal: signal.signal };
  const context = {
    ...scope,
    runId: randomUUID(),
    workspacePath: "/real-bound-workspace",
  };
  client = client.withScope(scope);
  const view = (callId: string, phase: "approval" | "result" = "result") =>
    client.view({ sessionId: conversation.id, callId, phase, locale: "en" });
  const largeResult = "PERSISTED RESULT\n".repeat(34000);
  expect(h.runtime.slots.owner("yomni.agent-tools.ui.tool.result")).toBe(
    "yomni.agent-tools",
  );
  const approvalCall = {
    id: "external",
    name: "external_action",
    input: { command: "echo real" },
    approvalPreview: { command: "echo real", cwd: "/real-bound-workspace" },
  };
  const approval = client.requestApproval(approvalCall, context);
  try {
    await expect
      .poll(async () => (await client.approvals()).pending.length)
      .toBe(1);
    const pending = (await client.approvals()).pending[0]!;
    const approvedView = await view(pending.id, "approval");
    expect(approvedView.request.tool).toEqual({
      name: approvalCall.name,
      input: approvalCall.input,
      result: JSON.stringify(approvalCall.approvalPreview),
    });
    expect(approvedView.context.projectId).toBeUndefined();
    expect(approvedView.context.workspacePath).toBe("/real-bound-workspace");
    expect(approvedView.readOnly).toBe(true);
    await client.resolveApproval(pending.id, true);
    expect(await approval).toBe(true);
    await expect(view(pending.id, "approval")).rejects.toMatchObject({
      code: "NOT_FOUND",
      source: "tool-presentation",
      retryable: false,
    });
    await client.setApprovalMode("full");
    const executor = await client.openExecutor(context);
    try {
      await executor.observeToolInput(
        { id: "preview", name: "render", delta: '{"path":"input"}' },
        context,
      );
      expect(await view("preview")).toMatchObject({
        readOnly: true,
        invokeError: "Tool preview is read only",
        request: {
          tool: { input: { __streamingPreview: { data: { node: "a" } } } },
        },
      });
      await executor.observeToolInput(
        { id: "file-preview", name: "render", delta: "file" },
        context,
      );
      expect(await view("file-preview")).toMatchObject({
        readOnly: true,
        invokeError: "Tool preview is read only",
        request: {
          tool: {
            input: {
              __streamingPreview: { path: "input", text: "partial", added: 1 },
            },
          },
        },
      });
      const call = {
        id: "call-live",
        name: "render",
        input: { path: "input" },
      };
      const at = new Date().toISOString();
      const assistant = {
        id: "assistant",
        role: "assistant" as const,
        content: "",
        toolCalls: [call],
        createdAt: at,
      };
      await h.conversations.beginRun(
        conversation.id,
        undefined,
        { id: "run-input", role: "user", content: "Render", createdAt: at },
        {
          version: 1,
          runId: context.runId,
          status: "running",
          phase: "model",
          startedAt: at,
          updatedAt: at,
        },
      );
      await h.conversations.saveToolExecution(conversation.id, context.runId, {
        type: "prepared",
        assistant,
      });
      expect(await view(call.id)).toMatchObject({
        readOnly: true,
        invokeError: "Tool preview is read only",
        request: { tool: { name: "render", input: { path: "input" } } },
      });
      const execution = executor.execute(call, context);
      await running;
      expect(await view(call.id)).toMatchObject({
        readOnly: false,
        provider: "example.render",
        request: { tool: { name: "render", input: { path: "input" } } },
      });
      finish();
      await execution;
      expect((await view(call.id)).request.tool?.result).toContain(
        "REAL RESULT",
      );
      const result = {
        id: "result",
        role: "tool" as const,
        toolCallId: call.id,
        content: largeResult,
        toolProvenance: {
          tool: call.name,
          owner: "example.render",
          version: "1",
        },
        createdAt: at,
      };
      await h.conversations.saveToolExecution(conversation.id, context.runId, {
        type: "dispatched",
        callId: call.id,
      });
      await h.conversations.saveToolExecution(conversation.id, context.runId, {
        type: "result",
        message: result,
      });
      await h.conversations.appendToolTurn(conversation.id, [
        assistant,
        result,
      ]);
    } finally {
      finish();
      await executor.close();
    }
    expect((await view("call-live")).request.tool?.result).toBe(
      largeResult,
    );
    expect((await view("call-live")).provider).toBe("example.render");
    const createdAt = new Date().toISOString();
    await h.conversations.appendToolTurn(conversation.id, [
      { id: "native", role: "assistant", content: "", createdAt,
        toolCalls: [{ id: "command", name: "cli.commandExecution", input: {}, executionOrigin: "codex-native" }] },
      { id: "native-result", role: "tool", toolCallId: "command", content: largeResult, createdAt },
    ]);
    const nativeView = await view("command");
    expect(nativeView.provider).toBeUndefined();
    expect(nativeView.request.tool?.result).toBe(largeResult.slice(0, 4096));
    await expect(view("file-preview")).rejects.toMatchObject({
      code: "NOT_FOUND",
      source: "tool-presentation",
      retryable: false,
    });
    await h.conversations.delete(conversation.id);
    await expect(view("call-live")).rejects.toThrow(/Conversation unavailable/);
  } finally {
    finish();
    signal.abort();
    await approval;
  }
  const selected = new Set(
    h.runtime
      .list()
      .filter(
        (entry) =>
          entry.state === "active" && entry.manifest.id !== "yomni.agent-tools",
      )
      .map((entry) => entry.manifest.id),
  );
  await h.runtime.reconcile(selected);
  expect(
    h.runtime.slots.owner("yomni.agent-tools.ui.tool.result"),
  ).toBeUndefined();
});
