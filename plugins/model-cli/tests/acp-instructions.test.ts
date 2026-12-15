import { afterEach, beforeEach, it, expect, vi } from "vitest";
import {
  mkdtemp,
  writeFile,
  readFile,
  rm,
  access,
  mkdir,
  symlink,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelRequest, AgentConnection } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import { createAdapters } from "../src/adapters/registry";
import { executionModeInstructions } from "../src/execution-instructions";

let root: string, log: string, executable: string;
const goal = executionModeInstructions("goal")!;
it.each([
  ["kimi", ".kimi-code/AGENTS.md"],
  ["qwen-code", "QWEN.md"],
  ["hermes", ".hermes.md"],
  ["cline", ".cline/rules/yomni.md"],
])(
  "keeps %s project rules available for the entire native run and restores the exact previous bytes",
  async (id, path) => {
    const file = join(root, path!);
    if (id === "kimi") await mkdir(join(root, ".kimi-code"));
    if (id === "cline") await mkdir(join(root, ".cline", "rules"),{recursive:true});
    const own =
      "\uFEFFmy rules  \r\n<!-- orca:begin -->\r\nkeep other tools\r\n<!-- orca:end -->\r\n\r\n";
    await writeFile(file, own);
    await writeFile(join(root, "rules-path"), file);
    const run = chat(id!);
    await run();
    await run();
    expect(await readFile(file, "utf8")).toBe(own);
    await run("default");
    const seen = await rows();
    expect(seen.map((r) => r.method)).toEqual([
      "session/new",
      "session/prompt",
      "session/load",
      "session/prompt",
      "session/load",
      "session/prompt",
    ]);
    for (const e of seen.slice(0, 4)) {
      expect(e.rule).toContain(goal);
      expect(e.rule.startsWith(own)).toBe(true);
      expect(e.rule).not.toContain("private input");
    }
    expect(seen.slice(4).map((r) => r.rule)).toEqual([own, own]);
  },
);
it("cleans a Kimi project rule after a refused open", async () => {
  const path = join(root, ".kimi-code", "AGENTS.md");
  await writeFile(join(root, "rules-path"), path);
  await writeFile(join(root, "fail"), "");
  await expect(chat("kimi")()).rejects.toThrow();
  expect((await rows())[0].rule).toContain(goal);
  await expect(access(join(root, ".kimi-code"))).rejects.toThrow();
});
it("keeps edits around a temporary Qwen block", async () => {
  const path = join(root, "QWEN.md");
  await writeFile(path, "prior instructions\n");
  await writeFile(join(root, "rules-path"), path);
  await writeFile(join(root, "edit"), "");
  await chat("qwen-code")();
  expect((await rows())[0].rule).toContain(goal);
  expect(await readFile(path, "utf8")).toEqual(
    "prior instructions\nmanual edit\n",
  );
});
it("does not write through a linked project rule directory", async () => {
  const target = join(root, "elsewhere");
  const folder = join(root, ".kimi-code");
  await mkdir(target);
  await writeFile(join(target, "AGENTS.md"), "original");
  await symlink(
    target,
    folder,
    process.platform === "win32" ? "junction" : "dir",
  );
  try {
    await expect(chat("kimi")()).rejects.toThrow(/rule/i);
    expect(await readFile(join(target, "AGENTS.md"), "utf8")).toEqual(
      "original",
    );
    expect(await rows()).toEqual([]);
  } finally {
    await unlink(folder);
  }
});
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cli-instructions-"));
  log = join(root, "log");
  executable = join(root, "agent.cjs");
  vi.stubEnv("COPILOT_CUSTOM_INSTRUCTIONS_DIRS", "kept");
  vi.stubEnv("HERMES_HOME",join(root,"hermes"));
  vi.stubEnv("CLINE_DIR",join(root,"cline"));
  vi.stubEnv(
    "KILO_CONFIG_CONTENT",
    JSON.stringify({ instructions: ["kept"], model: "unchanged" }),
  );
  await writeFile(
    executable,
    `
    const fs=require("node:fs"),path=require("node:path");
    const args=process.argv.slice(2);
    if(args.includes("--version")){console.log("kiro-cli 3.1.0");process.exit(0)}
    const append=data=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(data)+"\\n");
    const send=m=>console.log(JSON.stringify({jsonrpc:"2.0",...m}));
    const mode={category:"mode",type:"select",id:"permission",options:["normal","ask","default"].map(value=>({value,name:value}))};
    const session={sessionId:"native",configOptions:[mode]};
    const read=file=>file&&fs.existsSync(file)?fs.readFileSync(file,"utf8"):null;
    const workspaceRule=()=>read("rules-path")&&read(read("rules-path"));
    require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
      const {id,method,params}=JSON.parse(line);
      if(method==="initialize")return send({id,result:{protocolVersion:1,agentCapabilities:{
        loadSession:true,...(!fs.existsSync("unsupported")&&{_meta:{antigravity:{systemPrompt:{append:true}}}})
      }}});
      if(["session/new","session/load","session/resume"].includes(method)){
        const dirs=process.env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS.split(",");
        const config=process.env.KILO_CONFIG_CONTENT;
        let parsed;try{parsed=JSON.parse(config)}catch{}
        const arg=args.indexOf("--append-system-prompt-file");
        const file=arg>=0?args[arg+1]:dirs.length>1?path.join(dirs.at(-1),".github","instructions","yomni.instructions.md"):
          Array.isArray(parsed?.instructions)&&parsed.instructions.length>1?parsed.instructions.at(-1):null;
        append({method,meta:params._meta,args,dirs,config,file,body:read(file),rule:workspaceRule()});
        if(fs.existsSync("fail"))return send({id,error:{code:-32000,message:"start failed"}});
        return send({id,result:session});
      }
      if(method==="session/set_config_option")return send({id,result:{configOptions:[{...mode,currentValue:params.value}]}});
      if(method==="session/prompt"){
        append({method,content:params.prompt[0].text,rule:workspaceRule()});
        if(fs.existsSync("edit"))fs.appendFileSync(read("rules-path"),"manual edit\\n");
        return send({id,result:{stopReason:"end_turn"}});
      }
      return send({id,result:{}});
    });`,
  );
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function rows() {
  return (await readFile(log, "utf8").catch(() => ""))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((s) => JSON.parse(s));
}
function chat(id: string) {
  const adapter = createAdapters(root, async () => {}).find(
    (a) => a.descriptor.id === id,
  )!;
  const connection: AgentConnection = {
    id,
    adapterId: id,
    enabled: true,
    models: ["auto"],
    authentication: "cli",
    executable,
    name: id,
    updatedAt: "",
  };
  const sessionId = "chat" as ModelRequest["sessionId"];
  let binding: ThreadBinding | undefined;
  const messages: ModelRequest["messages"][number][] = [];
  return async (executionMode: "default" | "goal" = "goal") => {
    const runner = adapter.runtime(
      connection,
      {
        sessionId,
        projectId: "project",
        executionMode,
        content: "test",
        selection: {
          profileId: "p",
          model: "auto",
          reasoningEffort: "none",
        },
      },
      {
        load: async () => binding,
        save: async (_, b) => {
          binding = b;
        },
        approve: async () => false,
      },
    );
    messages.push({
      id: String(messages.length),
      role: "user",
      content: "private input " + messages.length,
      createdAt: "",
    });
    const events = [];
    for await (const e of runner.run({
      sessionId,
      runId: "run" as ModelRequest["runId"],
      workspacePath: root,
      messages,
      tools: [],
      signal: AbortSignal.timeout(4500),
    }))
      events.push(e);
    expect(events.at(-1)?.type).toBe("completed");
  };
}
it.each(["kiro", "grok", "antigravity"])(
  "delivers %s goal metadata at the correct session boundary",
  async (id) => {
    const run = chat(id);
    await run();
    await run();
    await run("default");
    const events = await rows();
    const opened = events.filter((r) => r.method !== "session/prompt");
    const expected =
      id === "kiro"
        ? {
            kiro: {
              steering: [{ name: "yomni", inclusion: "always", content: goal }],
            },
          }
        : id === "grok"
          ? { rules: goal }
          : { antigravity: { systemPrompt: { append: goal } } };
    expect(opened.map((r) => r.method)).toEqual([
      "session/new",
      "session/load",
      "session/load",
    ]);
    expect(opened.map((r) => r.meta)).toEqual([
      expected,
      id === "antigravity" ? expected : undefined,
      undefined,
    ]);
    expect(
      events.filter((r) => r.method === "session/prompt").map((r) => r.content),
    ).toEqual(["user: private input 0", "private input 1", "private input 2"]);
  },
);
it("does not open or send if Antigravity did not advertise system prompt support", async () => {
  await writeFile(join(root, "unsupported"), "");
  await expect(chat("antigravity")()).rejects.toThrow(/goal mode/i);
  expect(await rows()).toEqual([]);
  await chat("antigravity")("default");
});
it.each(["copilot", "droid", "kilo"])(
  "uses an isolated %s instructions file per goal launch",
  async (id) => {
    const run = chat(id);
    await run();
    await run();
    await run("default");
    const opened = (await rows()).filter((r) => r.method !== "session/prompt");
    expect(opened).toHaveLength(3);
    for (const item of opened.slice(0, 2)) {
      expect(item.body?.trim()).toEqual(
        id === "copilot" ? '---\napplyTo: "**"\n---\n' + goal : goal,
      );
      expect(item.args.join(" ")).not.toContain(goal);
      if (id === "copilot") expect(item.dirs[0]).toBe("kept");
      if (id === "kilo")
        expect(JSON.parse(item.config)).toEqual({
          model: "unchanged",
          instructions: ["kept", item.file],
        });
      await expect(access(item.file)).rejects.toMatchObject({ code: "ENOENT" });
    }
    expect(opened[0].file).not.toBe(opened[1].file);
    expect(opened[2].file).toBeNull();
  },
);
it("releases per-launch files when the CLI refuses the open", async () => {
  await writeFile(join(root, "fail"), "");
  await expect(chat("droid")()).rejects.toThrow();
  const item = (await rows())[0];
  expect(item.body?.trim()).toBe(goal);
  await expect(access(item.file)).rejects.toMatchObject({ code: "ENOENT" });
});
it.each(["{bad", "[]", '{"instructions":"saved"}'])(
  "does not overwrite unsupported Kilo config %s",
  async (config) => {
    vi.stubEnv("KILO_CONFIG_CONTENT", config);
    await expect(chat("kilo")()).rejects.toThrow(/config/i);
    expect(await rows()).toEqual([]);
    await chat("kilo")("default");
    expect((await rows())[0].config).toBe(config);
  },
);
