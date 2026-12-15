import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelRequest, AgentConnection } from "@yomni/contracts";
import { createAdapters } from "../src/adapters/registry";
import type { ThreadBinding } from "../src/adapter";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "acp-vendor-"));
  vi.stubEnv("KIMI_CODE_NO_AUTO_UPDATE", "caller");
  vi.stubEnv("KILO_ENABLE_QUESTION_TOOL", "caller");
  vi.stubEnv("KIRO_HOME", join(root, "local Kiro"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const v3 = ["acp", "--agent-engine", "v3", "--auth-method", "cli"];
const list = ["chat", "--list-models", "--format", "json"];
async function agent(adapterId: string, version: string, listing?: unknown) {
  const executable = join(root, "fixture.cjs");
  const log = join(root, "launches");
  await writeFile(executable, `
    const argv = process.argv.slice(2);
    const append = data => require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(data)+"\\n");
    const send = data => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...data})+"\\n");
    append({argv, kimi:process.env.KIMI_CODE_NO_AUTO_UPDATE, kilo:process.env.KILO_ENABLE_QUESTION_TOOL, home:process.env.KIRO_HOME});
    if (argv[0] === "--version") { console.log(${JSON.stringify(version)}); process.exit(0); }
    if (argv[0] === "chat") { console.log(${JSON.stringify(JSON.stringify(listing ?? {}))}); process.exit(0); }
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      const {id,method,params} = JSON.parse(line);
      append({method,session:params?.sessionId});
      if (method==="initialize") return send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
      if (method==="session/new") return send({id,result:{sessionId:"sess_local",
        models:{currentModelId:"auto",availableModels:[{modelId:"auto",name:"Auto"}]}}});
      if (method==="session/load") return send({id,result:{}});
      if (method==="session/prompt") {
        send({method:"session/update",params:{sessionId:"sess_local",update:{
          sessionUpdate:"agent_message_chunk",content:{type:"text",text:"answer"}
        }}});
        return send({id,result:{stopReason:"end_turn"}});
      }
      send({id,result:{}});
    });
  `);
  const adapter = createAdapters(root, async () => {}).find(a => a.descriptor.id === adapterId)!;
  const connection: AgentConnection = {
    adapterId, name: "local", id: "test", executable, authentication: "cli", updatedAt: "",
    enabled: true, models: ["auto"],
  };
  const sessionId = "session" as ModelRequest["sessionId"];
  let binding: ThreadBinding | undefined;
  const run = async (followup = false) => {
    const runtime = adapter.runtime(connection, {
      sessionId, projectId: "test", content: "sample", selection: { profileId: "test", model: "auto", reasoningEffort: "none" },
    }, {
      load: async () => binding, save: async (_id, value) => { binding = value; }, approve: async () => false,
    });
    const events = [];
    for await (const e of runtime.run({
      sessionId, runId: "run" as ModelRequest["runId"], workspacePath: root,
      tools: [], signal: AbortSignal.timeout(5_000),
      messages: (followup ? ["one", "two"] : ["one"]).map(id => ({ id, createdAt: "", role: "user", content: id })),
    })) events.push(e);
    expect(events.at(-1)?.type).toBe("completed");
  };
  return {
    run, inspect: (purpose?: "model-options") => adapter.inspect(connection, undefined, purpose),
    rows: async () => (await readFile(log, "utf8")).trim().split("\n").map(row => JSON.parse(row)),
  };
}

it.each([
  ["kiro-cli 3.1.0", v3], ["kiro-cli 3.11.2 (stable)", v3], ["kiro-cli 4.0.0", v3],
  ["kiro-cli 2.31.0", ["acp"]], ["kiro-cli 3.0.9", ["acp"]], ["unknown", ["acp"]],
] as const)("uses the compatible Kiro engine for %s at first prompt and load", async (version, expected) => {
  const test = await agent("kiro", version);
  await test.run();
  await test.run(true);
  const rows = await test.rows();
  const starts = rows.filter(r => r.argv?.[0] === "acp");
  expect(starts.map(r => r.argv)).toEqual([expected, expected]);
  expect(starts.every(r => r.home === process.env.KIRO_HOME)).toBe(true);
  expect(rows.filter(r => r.method === "session/new")).toHaveLength(1);
  expect(rows.filter(r => r.method === "session/load")).toEqual([{ method: "session/load", session: "sess_local" }]);
  expect(rows.filter(r => r.method === "session/prompt")).toHaveLength(2);
});

it("lists Kiro V3 models without creating a disposable ACP chat or guessing efforts", async () => {
  const test = await agent("kiro", "kiro-cli 3.1.0", {
    models: [{ model_id: "auto" }, { model_id: "claude-sonnet-4-5", model_name: "claude-sonnet-4-5" }],
    default_model: "auto",
  });
  const result = await test.inspect();
  expect(result.models.map(m => [m.id, m.name, m.reasoningEfforts])).toEqual([
    ["auto", "Auto", []], ["claude-sonnet-4-5", "Claude Sonnet 4.5", []],
  ]);
  expect((await test.rows()).map(r => r.argv)).toEqual([["--version"], list]);
});

it("falls back to the V3 handshake for an invalid listing, never loading a partial catalog", async () => {
  const test = await agent("kiro", "kiro-cli 3.2.0", { models: [{ model_id: "partial" }, { id: "bad" }] });
  expect((await test.inspect()).models.map(m => m.id)).toEqual(["auto"]);
  expect((await test.rows()).flatMap(r => r.argv ? [r.argv] : [])).toEqual([["--version"], list, v3]);
});

it("uses the live Kiro model options on demand even when listing is available", async () => {
  const test = await agent("kiro", "kiro-cli 3.2.0", { models: [{ model_id: "catalog-only" }] });
  expect((await test.inspect("model-options")).models.map(m => m.id)).toEqual(["auto"]);
  expect((await test.rows()).flatMap(r => r.argv ? [r.argv] : [])).toEqual([["--version"], v3]);
});

it.each([["kimi", "1", "caller"], ["kilo", "caller", "false"], ["opencode", "caller", "caller"]])(
  "scopes %s startup flags to its own inspection and prompt processes", async (id, kimi, kilo) => {
    const test = await agent(id!, "");
    await test.inspect();
    await test.run();
    const starts = (await test.rows()).filter(r => r.argv);
    expect(starts.map(r => [r.argv, r.kimi, r.kilo])).toEqual([[["acp"], kimi, kilo], [["acp"], kimi, kilo]]);
    expect(process.env.KIMI_CODE_NO_AUTO_UPDATE).toBe("caller");
    expect(process.env.KILO_ENABLE_QUESTION_TOOL).toBe("caller");
  });
