import { expect, it, vi } from "vitest";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import { AcpRuntime } from "../src/protocols/acp-runtime";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const image = (data = png, mimeType = "IMAGE/PNG") => ({
  type: "content", content: { type: "image", data, mimeType },
});
const start = (toolCallId: string, extra = {}) => ({
  sessionUpdate: "tool_call", toolCallId, status: "in_progress", ...extra,
});
const finish = (toolCallId: string, extra = {}) => ({
  sessionUpdate: "tool_call_update", toolCallId, status: "completed", ...extra,
});

async function run(updates: object[], inspectImage = vi.fn(async (_bytes: Buffer) => true)) {
  let emit: (message: RpcMessage) => void;
  const rpc: AgentRpc = {
    subscribe(listener) { emit = listener; return () => {}; },
    async request<T>(method: string) {
      if (method === "initialize") return { protocolVersion: 1 } as T;
      if (method === "session/new") return { sessionId: "local" } as T;
      if (method === "session/prompt") {
        for (const update of updates)
          emit({ method: "session/update", params: { sessionId: "local", update } });
        return { stopReason: "end_turn" } as T;
      }
      throw new Error(method);
    },
    reply() {}, reject() {}, notify() {}, close() {},
  };
  const runtime = new AcpRuntime(() => rpc, {
    load: async () => undefined, save: async () => {}, approve: async () => false, inspectImage,
  }, { profileId: "test", model: "default", reasoningEffort: "none" });
  const tools: Extract<AgentEvent, { type: "external-tool" }>[] = [];
  const events: AgentEvent[] = [];
  for await (const event of runtime.run({
    sessionId: "chat" as ModelRequest["sessionId"], runId: "run" as ModelRequest["runId"],
    signal: AbortSignal.timeout(3000), tools: [],
    messages: [{ id: "m", role: "user", content: "inspect", createdAt: "" }],
  })) {
    events.push(event);
    if (event.type === "external-tool") tools.push(event);
  }
  expect(events.at(-1)?.type).toBe("completed");
  return { tools, inspectImage };
}

it("retains one pathless image across repeated notifications and a text-only completion", async () => {
  const { tools, inspectImage } = await run([
    start("shot", { title: "Screenshot", content: [image()] }),
    start("other"),
    { sessionUpdate: "tool_call_update", toolCallId: "shot", content: [image()] },
    finish("other"),
    finish("shot", { content: [{ type: "content", content: { type: "text", text: "done" } }] }),
  ]);
  expect(JSON.stringify(tools.slice(0, -1))).not.toContain(png);
  expect(tools.at(-1)).toMatchObject({
    id: "shot", output: "done", images: [{ mimeType: "image/png", data: png }],
  });
  expect(inspectImage).toHaveBeenCalledExactlyOnceWith(Buffer.from(png, "base64"));
});

it("uses one decoded image for padded and unpadded copies, even after a wrong MIME hint", async () => {
  const { tools, inspectImage } = await run([
    start("shot", { content: [image(png, "image/jpeg")] }),
    { sessionUpdate: "tool_call_update", toolCallId: "shot", content: [image(png.slice(0, -1))] },
    finish("shot", { content: [image()] }),
  ]);
  expect(tools.at(-1)?.images).toEqual([{ data: png, mimeType: "image/png" }]);
  expect(inspectImage).toHaveBeenCalledExactlyOnceWith(Buffer.from(png, "base64"));
});

it("merges padding-only differences across incremental image previews", async () => {
  const { tools, inspectImage } = await run([
    start("shot", { content: [image(png.slice(0, -1))] }),
    finish("shot", { content: [image()] }),
  ]);
  expect(tools.at(-1)?.images).toEqual([{ data: png, mimeType: "image/png" }]);
  expect(inspectImage).toHaveBeenCalledTimes(1);
});

it.each(["filePath", "file_path", "path"])("uses the existing read path for %s without embedding the same image", async key => {
  const { tools, inspectImage } = await run([
    start("read", { kind: "read", rawInput: { [key]: "/images/diagram.png" } }),
    finish("read", { content: [image()] }),
  ]);
  expect(tools.at(-1)?.cliActivity).toEqual({ kind: "image-view", paths: ["/images/diagram.png"] });
  expect(JSON.stringify(tools)).not.toContain(png);
  expect(inspectImage).not.toHaveBeenCalled();
});

it("does not claim a screenshot was read from a shell command, a relative path or SVG text", async () => {
  const { tools } = await run([
    finish("command", { kind: "read", rawInput: { filePath: "/a.png", command: "cat /a.png" } }),
    finish("relative", { kind: "read", rawInput: { path: "sub/file.png" } }),
    finish("vector", { kind: "read", rawInput: { path: "/drawing.svg" } }),
    finish("error", { kind: "read", rawInput: { path: "/missing.png" }, status: "failed" }),
  ]);
  expect(tools).toHaveLength(4);
  expect(tools.every(tool => !tool.cliActivity)).toBe(true);
});

it("never interchanges concurrent reads or lets a late path create a duplicate thumbnail", async () => {
  const { tools, inspectImage } = await run([
    start("left", { kind: "read", content: [image()] }),
    start("right", { rawInput: { filePath: "/right.png" } }),
    finish("right", { kind: "read" }),
    finish("left", { rawInput: { path: "/left.jpg" } }),
  ]);
  expect(tools.slice(-2).map(tool => tool.cliActivity)).toEqual([
    { kind: "image-view", paths: ["/right.png"] },
    { kind: "image-view", paths: ["/left.jpg"] },
  ]);
  expect(inspectImage).not.toHaveBeenCalled();
  expect(JSON.stringify(tools)).not.toContain(png);
});

it("does not persist failed, mismatched or undecodable images or lose the text answer", async () => {
  const { tools, inspectImage } = await run([
    start("failed", { content: [image()] }),
    finish("failed", { status: "failed" }),
    finish("invalid", { content: [image("bad!"), image(png, "image/jpeg")] }),
    finish("unavailable", { content: [image(), { type: "content", content: { type: "text", text: "kept" } }] }),
  ], vi.fn(async (_bytes: Buffer): Promise<boolean> => { throw new Error("decoder unavailable"); }));
  expect(inspectImage).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(tools)).not.toContain(png);
  expect(tools.at(-1)).toMatchObject({ status: "completed", output: "kept" });
});
