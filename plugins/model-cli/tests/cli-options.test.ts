import { expect, it } from "vitest";
import {
  acpModels,
  acpReasoningOptions,
  selectAcpModel,
  selectAcpReasoning,
  type AcpSession,
} from "../src/protocols/acp-session";
import type { AgentRpc } from "../src/transport/stdio-rpc";
import { imageInput } from "../src/protocols/image-input";
import { fileInput, harnessAttachments } from "../src/protocols/file-input";
import type { ModelRequest } from "@yomni/contracts";
import { claudeUsage, codexUsage } from "../src/protocols/usage";
it("accepts an id-only model selector and picks the fuller effort menu over the thinking toggle", async () => {
  const session: AcpSession = {
    sessionId: "current",
    configOptions: [
      { id: "model", type: "select", options: [{ value: "live", name: "Live" }] },
      { id: "thinking", type: "select", category: "thought_level",
        options: [{ value: "on", name: "On" }, { value: "off", name: "Off" }] },
      { id: "effort", type: "select", category: "thought_level", currentValue: "medium",
        options: [{ group: "model", options: ["low", "medium", "high"].map(value => ({ value, name: value })) }] },
    ],
  };
  expect(acpModels(session).map(m => m.id)).toEqual(["live"]);
  expect(acpReasoningOptions(session).map(o => o.id)).toEqual(["low", "medium", "high"]);
  const calls: unknown[] = [];
  const rpc = { request: async (_: string, params: unknown) => { calls.push(params); return {}; } } as unknown as AgentRpc;
  await selectAcpReasoning(rpc, session, "high");
  expect(calls).toEqual([{ sessionId: "current", configId: "effort", value: "high" }]);
});
it("prioritizes current images and keeps a CLI switch usable when old attachments are unsupported", async () => {
  const attachment = (id: string, mimeType = "image/png") => ({
    id,
    name: id,
    size: 1,
    mimeType,
  });
  const current = {
    id: "now",
    role: "user" as const,
    createdAt: "",
    content: "next",
    attachments: [attachment("latest")],
  };
  const req = {
    messages: [
      {
        ...current,
        id: "old",
        attachments: [
          attachment("archive.zip", "application/zip"),
          ...Array.from({ length: 9 }, (_, i) => attachment(String(i))),
        ],
      },
      current,
    ],
    tools: [],
    sessionId: "session" as ModelRequest["sessionId"],
    runId: "run" as ModelRequest["runId"],
    signal: new AbortController().signal,
  } satisfies ModelRequest;
  const ports = {
    image: async (id: string) => ({
      data: id,
      mimeType: "image/png",
      path: id,
    }),
    save: async () => {},
    load: async () => undefined,
    approve: async () => false,
  };
  const result = await harnessAttachments(req, req.messages, ports, 8);
  expect(result.images.map((image) => image.path)).toEqual([
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "latest",
  ]);
  expect(result.references).toContain("older attachments");
  const wrong = {
    ...req,
    messages: [
      { ...current, attachments: [attachment("new.zip", "application/zip")] },
    ],
  };
  await expect(
    harnessAttachments(wrong, wrong.messages, ports, 8),
  ).rejects.toThrow();
});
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
