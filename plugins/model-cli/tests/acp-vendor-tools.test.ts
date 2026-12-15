import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import { createAdapters } from "../src/adapters/registry";

const result = "first\r\nsecond\r\nCommand failed with exit code: -2.";
const block = (text: string) => ({ type: "content", content: { type: "text", text } });
const path = join(tmpdir(), "示例 file#1.ts");
const uri = pathToFileURL(path).href;
const updates = [
  { toolCallId: "shell", kind: "execute", title: "Bash", status: "in_progress", content: [block("streamed argument")] },
  { toolCallId: "file", status: "completed", content: [{ type: "diff", path: uri, newText: "new" }] },
  { toolCallId: "shell", status: "failed", rawOutput: result, content: [block(result), block("note")] },
  { toolCallId: "quiet", status: "completed", rawOutput: "Command executed successfully." },
  { toolCallId: "plain", status: "completed", rawOutput: "Command failed with exit code: 7." },
  { toolCallId: "bad", status: "completed", content: [{ type: "diff", path: "file:///%ZZ", newText: "raw" }] },
  { toolCallId: "echo", status: "failed", rawOutput: "Process exited with code 8\nCommand failed with exit code: 8." },
  { toolCallId: "other", status: "failed", rawOutput: "missing receipt" },
  { toolCallId: "nested", kind: "execute", status: "completed", rawOutput: { metadata: { output: "nested output", exit: 3 } } },
  { toolCallId: "flat", status: "completed", content: [block("one")], rawOutput: {
    stdout: "one", stderr: "two", exit_code: 0, metadata: { output: "stale", exit: 3 },
  } },
  { toolCallId: "null", status: "completed", rawOutput: { output: "top", metadata: { output: "fallback", exit: null } } },
];
async function run(adapterId: string) {
  const root = await mkdtemp(join(tmpdir(), "yomni-acp-vendor-"));
  const executable = join(root, "peer.cjs");
  try {
    await writeFile(executable, `
      const send = frame => process.stdout.write(JSON.stringify({jsonrpc:"2.0", ...frame})+"\\n");
      require("node:readline").createInterface({input:process.stdin}).on("line", line => {
        const {id, method} = JSON.parse(line);
        if (method === "initialize") return send({id,result:{protocolVersion:1}});
        if (method === "session/new") return send({id,result:{sessionId:"current"}});
        if (method === "session/prompt") {
          for (const update of ${JSON.stringify(updates)}) {
            send({method:"session/update",params:{sessionId:"current",update:{sessionUpdate:"tool_call_update",...update}}});
          }
          return send({id,result:{stopReason:"end_turn"}});
        }
        send({id,result:{}});
      });
    `);
    const adapter = createAdapters(root, async () => {}).find((a) => a.descriptor.id === adapterId)!;
    const sessionId = "test" as ModelRequest["sessionId"];
    const runtime = adapter.runtime({
      id: "test", adapterId, name: "test", executable, models: ["test"],
      enabled: true, authentication: "cli", updatedAt: "",
    }, {
      sessionId, projectId: "test", content: "sample", selection: { profileId: "test", model: "test", reasoningEffort: "none" },
    }, {
      load: async () => undefined, save: async () => {}, approve: async () => false,
    });
    const tools = [];
    const events: AgentEvent[] = [];
    for await (const event of runtime.run({
      sessionId, runId: "run" as ModelRequest["runId"], workspacePath: root,
      tools: [], signal: AbortSignal.timeout(5_000),
      messages: [{ id: "one", createdAt: "", role: "user", content: "sample" }],
    })) {
      events.push(event);
      if (event.type === "external-tool") tools.push(event);
    }
    expect(events.at(-1)?.type).toBe("completed");
    expect(tools.map(({ id }) => id)).toEqual(updates.map(({ toolCallId }) => toolCallId));
    return tools;
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

it("separates Kimi arguments, output and exit codes without duplicating a result", async () => {
  const tools = await run("kimi");
  expect(tools[0]?.output).toBe("");
  expect(tools[2]).toMatchObject({ status: "failed", output: "first\r\nsecond\nnote", commandOutcome: { exitCode: -2 } });
  expect(tools[3]).toMatchObject({ output: "", commandOutcome: { exitCode: 0 } });
  expect(tools[4]?.commandOutcome).toBeUndefined();
  expect(tools[4]?.output).toBe("Command failed with exit code: 7.");
  expect(tools[6]).toMatchObject({ output: "", commandOutcome: { exitCode: 8 } });
  expect(tools[7]?.output).toBe("missing receipt");
  expect(tools[1]?.output).toBe(uri + "\nnew");
});

it("turns Kiro diff URIs into readable file paths and preserves malformed URIs", async () => {
  const tools = await run("kiro");
  expect(tools[1]?.output).toBe(path + "\nnew");
  expect(tools[5]?.output).toBe("file:///%ZZ\nraw");
  expect(tools[2]?.commandOutcome).toBeUndefined();
});

it.each(["opencode", "kilo"])("preserves command results and rejects a false success for %s", async (id) => {
  const tools = await run(id);
  expect(tools[2]?.commandOutcome).toBeUndefined();
  expect(tools[8]).toMatchObject({ status: "failed", output: "nested output", commandOutcome: { exitCode: 3 } });
  expect(tools[9]).toMatchObject({ status: "completed", output: "one\ntwo", commandOutcome: { exitCode: 0 } });
  expect(tools[10]?.output).toBe("top");
  expect(tools[10]?.commandOutcome).toBeUndefined();
});

it.each(["custom-acp", "trae-cli", "reasonix", "vibe"])(
  "keeps vendor rules out of %s", async (id) => {
    const tools = await run(id);
    expect(tools[0]?.output).toBe("streamed argument");
    expect(tools[1]?.output).toBe(uri + "\nnew");
    expect(tools[2]?.output).toBe(result + "\nnote");
    expect(tools[2]?.commandOutcome).toBeUndefined();
    expect(tools[8]?.commandOutcome).toBeUndefined();
  },
);
