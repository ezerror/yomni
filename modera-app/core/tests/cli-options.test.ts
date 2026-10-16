import { expect, it } from "vitest";
import {
  acpModels,
  acpReasoningOptions,
  selectAcpModel,
  selectAcpReasoning,
  type AcpSession,
} from "../apps/desktop/src/main/connections/protocols/acp-session";
import type { AgentRpc } from "../apps/desktop/src/main/connections/transport/stdio-rpc";
import { imageInput } from "../apps/desktop/src/main/connections/protocols/image-input";
import { fileInput } from "../apps/desktop/src/main/connections/protocols/file-input";
import type { ModelRequest, RunEvent, ChatMessage } from "@modera/contracts";
import { CliToolProjection } from "../apps/desktop/src/main/connections/tool-projection";
import { acpTool } from "../apps/desktop/src/main/connections/protocols/tool-events";
import { toolTarget } from "../apps/desktop/src/renderer/src/features/chat/toolPresentation";
import {
  claudeUsage,
  codexUsage,
} from "../apps/desktop/src/main/connections/protocols/usage";
it("uses model-dependent ACP thought options verbatim, including nonstandard IDs", async () => {
  const session: AcpSession = {
    sessionId: "remote",
    configOptions: [
      {
        id: "model-picker",
        category: "model",
        type: "select",
        options: [{ group: "all", options: [{ value: "model-a", name: "A" }] }],
      },
    ],
  };
  const calls: unknown[] = [];
  const rpc = {
    request: async (_: string, params: unknown) => {
      calls.push(params);
      return {
        configOptions: [
          {
            id: "thought-picker",
            category: "thought_level",
            type: "select",
            options: [{ value: "deep-mode", name: "Deep mode" }],
          },
        ],
      };
    },
  } as unknown as AgentRpc;
  expect(acpModels(session)[0]?.id).toBe("model-a");
  const updated = await selectAcpModel(rpc, session, "model-a");
  expect(acpReasoningOptions(updated)).toEqual([
    { id: "deep-mode", label: "Deep mode" },
  ]);
  await selectAcpReasoning(rpc, updated, "deep-mode");
  expect(calls[1]).toEqual({
    sessionId: "remote",
    configId: "thought-picker",
    value: "deep-mode",
  });
  await expect(selectAcpReasoning(rpc, updated, "invented")).rejects.toThrow(
    "not supported",
  );
});
it("forwards only new-turn image IDs and rejects other file formats", async () => {
  const image = { id: "image", name: "a.png", mimeType: "image/png", size: 1 };
  const request = {
    messages: [
      { id: "old", role: "user", content: "old", attachments: [image] },
      {
        id: "new",
        role: "user",
        content: "new",
        attachments: [{ ...image, id: "new-image" }],
      },
    ],
  } as unknown as ModelRequest;
  const seen: string[] = [];
  const ports = {
    load: async () => undefined,
    save: async () => {},
    approve: async () => false,
    image: async (id: string) => {
      seen.push(id);
      return { path: "trusted", mimeType: "image/png", data: "AA==" };
    },
  };
  await imageInput(request, ports, {
    threadId: "remote",
    lastMessageId: "old",
  });
  expect(seen).toEqual(["new-image"]);
  await expect(
    fileInput(
      {
        ...request,
        messages: [
          {
            id: "p",
            role: "user",
            content: "",
            createdAt: "",
            attachments: [{ ...image, mimeType: "application/pdf" }],
          },
        ],
      },
      ports,
    ),
  ).rejects.toThrow("forwarding is unavailable");
});
it("persists CLI tool evidence without asking Modera to execute it or clearing the draft", async () => {
  const messages: ChatMessage[] = [];
  const events: RunEvent[] = [];
  const projection = new CliToolProjection(
    "session" as ModelRequest["sessionId"],
    "run" as ModelRequest["runId"],
    async (items) => {
      messages.push(...items);
    },
    async (event) => {
      events.push(event);
    },
  );
  await projection.accept({
    type: "external-tool",
    id: "1",
    name: "Bash",
    status: "running",
  });
  await projection.accept({
    type: "external-tool",
    id: "1",
    name: "Bash",
    input: { command: "echo fixture" },
    status: "running",
  });
  await projection.accept({
    type: "external-tool",
    id: "1",
    name: "Bash",
    status: "completed",
    output: "fixture",
  });
  await projection.accept({
    type: "external-tool",
    id: "1",
    name: "Bash",
    status: "completed",
    output: "duplicate",
  });
  expect(messages).toHaveLength(2);
  expect(messages[1]?.content).toBe("fixture");
  expect(messages[0]?.toolCalls?.[0]?.input).toEqual({
    command: "echo fixture",
  });
  expect(events.at(-1)).toMatchObject({
    type: "run.step.saved",
    preserveDraft: true,
  });
});
it("keeps ACP tool kind separate from its per-call title", async () => {
  const event = acpTool({
    sessionUpdate: "tool_call",
    toolCallId: "terminal-1",
    kind: "terminal",
    title: "测试 terminal_execute 基础命令执行",
    status: "completed",
  });
  expect(event).toMatchObject({
    name: "terminal",
    title: "测试 terminal_execute 基础命令执行",
  });
  const messages: ChatMessage[] = [];
  const projection = new CliToolProjection(
    "session" as ModelRequest["sessionId"],
    "run" as ModelRequest["runId"],
    async (items) => {
      messages.push(...items);
    },
    async () => {},
  );
  await projection.accept(event!);
  expect(messages[0]?.toolCalls?.[0]).toMatchObject({
    name: "cli.terminal",
    title: "测试 terminal_execute 基础命令执行",
  });
  expect(toolTarget(messages[0]!.toolCalls![0]!)).toBe(
    "测试 terminal_execute 基础命令执行",
  );
});
it("counts Claude cache tokens once and preserves Codex subset counters", () => {
  expect(
    claudeUsage({
      input_tokens: 10,
      output_tokens: 3,
      cache_read_input_tokens: 20,
      cache_creation_input_tokens: 5,
    }),
  ).toMatchObject({ inputTokens: 35, outputTokens: 3 });
  expect(
    codexUsage({ inputTokens: 35, outputTokens: 3, cachedInputTokens: 20 }),
  ).toMatchObject({ inputTokens: 35, cacheReadTokens: 20 });
  expect(claudeUsage({})).toBeUndefined();
});
