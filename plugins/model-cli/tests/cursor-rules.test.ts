import {
  mkdtemp,
  readFile,
  readdir,
  writeFile,
  rm,
  mkdir,
  utimes,
  copyFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { withCursorOpeningRule } from "../src/protocols/cursor-opening-rule";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, afterEach, it, expect } from "vitest";
import type { AgentConnection, ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import { createAdapters } from "../src/adapters/registry";

let root: string,
  workspace: string,
  rules: string,
  executable: string,
  log: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cursor-open-"));
  workspace = join(root, "本地 project");
  await mkdir(workspace);
  rules = join(workspace, ".cursor", "rules");
  executable = join(root, "fixture.cjs");
  log = join(root, "events");
  await writeFile(
    executable,
    `
    const fs=require("node:fs"),path=require("node:path");
    const rules=path.join(process.cwd(),".cursor","rules");
    const send=m=>console.log(JSON.stringify({jsonrpc:"2.0",...m}));
    require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
      const {id,method,params}=JSON.parse(line);
      if(method==="initialize")return send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
      const list=fs.existsSync(rules)?fs.readdirSync(rules):[];
      const rows=list.map(file=>fs.readFileSync(path.join(rules,file),"utf8"));
      fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({method,rows,cwd:process.cwd()})+"\\n");
      if(method==="session/prompt")return send({id,result:{stopReason:"end_turn"}});
      const own=list.find(name=>name.startsWith("yomni-"));
      if(own&&fs.existsSync("edit"))fs.writeFileSync(path.join(rules,own),"manual edit");
      if(fs.existsSync("fail"))return send({id,error:{code:-32000,message:"closed while starting"}});
      setTimeout(()=>send({id,result:{sessionId:"native",models:{currentModelId:"default",availableModels:[{modelId:"default",name:"Default"}]}}}),60);
    });`,
  );
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});
function chat() {
  const adapter = createAdapters(root, async () => {}).find(
    (a) => a.descriptor.id === "cursor",
  )!;
  const connection: AgentConnection = {
    id: "cursor",
    adapterId: "cursor",
    executable,
    authentication: "cli",
    name: "Cursor",
    enabled: true,
    models: ["auto"],
    updatedAt: "",
  };
  const sessionId = "chat" as ModelRequest["sessionId"];
  let binding: ThreadBinding | undefined;
  const messages: ModelRequest["messages"][number][] = [];
  return async (executionMode: "goal" | "default" = "goal") => {
    const runner = adapter.runtime(
      connection,
      {
        projectId: "p",
        sessionId,
        executionMode,
        content: "sample",
        selection: { profileId: "p", model: "auto", reasoningEffort: "none" },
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
      content: "private input",
      role: "user",
      createdAt: "",
    });
    for await (const _ of runner.run({
      sessionId,
      runId: "run" as ModelRequest["runId"],
      workspacePath: workspace,
      messages,
      tools: [],
      signal: AbortSignal.timeout(5000),
    })) {
    }
  };
}
async function rows(): Promise<
  { method: string; rows: string[]; cwd: string }[]
> {
  return (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
}
it("starts ordinary local CLI processes from the requested folder", async () => {
  await chat()("default");
  expect((await rows())[0]?.cwd).toBe(workspace);
});
it("starts model probes in the isolated probe folder", async () => {
  const adapter = createAdapters(root, async () => {}).find(
    (a) => a.descriptor.id === "kimi",
  )!;
  await adapter.inspect(
    {
      id: "probe",
      adapterId: "kimi",
      executable,
      authentication: "cli",
      name: "Kimi",
      enabled: true,
      models: [],
      updatedAt: "",
    },
    workspace,
  );
  expect((await rows())[0]?.cwd).toBe(join(root, "probes", "probe"));
});
it("installs goal instructions only around Cursor new and load, never persisting user messages", async () => {
  const run = chat();
  await run();
  await run();
  await run("default");
  const seen = await rows();
  expect(seen.map((x) => x.method)).toEqual([
    "session/new",
    "session/prompt",
    "session/load",
    "session/prompt",
    "session/load",
    "session/prompt",
  ]);
  expect(seen.map((x) => x.rows.length)).toEqual([1, 0, 1, 0, 0, 0]);
  for (const index of [0, 2]) {
    const body = seen[index]!.rows[0]!;
    expect(body).toContain("alwaysApply: true");
    expect(body).toContain("[[YOMNI_GOAL_COMPLETE]]");
    expect(body).not.toContain("private input");
  }
  expect(await readdir(workspace)).toEqual([]);
});
it("keeps existing rules and manual edits during open", async () => {
  await mkdir(rules, { recursive: true });
  await writeFile(join(rules, "mine.mdc"), "mine");
  await writeFile(join(workspace, "edit"), "");
  await chat()();
  const names = await readdir(rules);
  expect(
    (
      await Promise.all(names.map((n) => readFile(join(rules, n), "utf8")))
    ).sort(),
  ).toEqual(["manual edit", "mine"]);
});
it("removes its rule on failure and leaves the preexisting folder", async () => {
  await mkdir(join(workspace, ".cursor"));
  await writeFile(join(workspace, "fail"), "");
  await expect(chat()()).rejects.toThrow("closed while starting");
  expect((await rows())[0]?.rows).toHaveLength(1);
  expect(await readdir(join(workspace, ".cursor"))).toEqual([]);
});
it("serializes overlapping opens in the same project", async () => {
  await Promise.all([chat()(), chat()(), chat()("default")]);
  expect(
    (await rows())
      .filter((e) => e.method === "session/new")
      .map((e) => e.rows.length)
      .sort(),
  ).toEqual([0, 1, 1]);
  expect(await readdir(workspace)).toEqual([]);
});
it("sweeps only unchanged, old rules from a prior interrupted launch", async () => {
  const scope = {
    cwd: workspace,
    instructions: "goal",
    signal: new AbortController().signal,
    cleanupFailed() {
      throw new Error("cleanup failed");
    },
  };
  let edited = "",
    fresh = "",
    stale = "";
  await withCursorOpeningRule(scope, async () => {
    const file = (await readdir(rules))[0]!;
    const sibling = () => file.slice(0, -40) + randomUUID() + ".mdc";
    edited = sibling();
    fresh = sibling();
    stale = sibling();
    for (const name of [fresh, stale])
      await copyFile(join(rules, file), join(rules, name));
    await writeFile(join(rules, edited), "user changed");
    for (const name of [edited, stale])
      await utimes(join(rules, name), new Date(0), new Date(0));
    return { sessionId: "s" };
  });
  await withCursorOpeningRule(
    { ...scope, instructions: undefined },
    async () => {
      expect((await readdir(rules)).sort()).toEqual([fresh, edited].sort());
      return { sessionId: "s" };
    },
  );
});
it("does not call a queued open after cancellation or leak rules to the following open", async () => {
  const controller = new AbortController();
  const scope = {
    cwd: workspace,
    instructions: "goal",
    signal: controller.signal,
    cleanupFailed() {},
  };
  let waiting!: Promise<unknown>;
  await withCursorOpeningRule(scope, async () => {
    waiting = withCursorOpeningRule(scope, async () => {
      throw new Error("must not run");
    });
    controller.abort();
    return { sessionId: "a" };
  });
  await expect(waiting).rejects.toThrow(/aborted/);
  await withCursorOpeningRule(
    { ...scope, instructions: undefined, signal: new AbortController().signal },
    async () => {
      expect(await readdir(workspace)).toEqual([]);
      return { sessionId: "b" };
    },
  );
});
