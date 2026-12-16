import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import { randomUUID } from "node:crypto";
import type { PluginContext, ServiceCallContext } from "@yomni/contracts/plugin";
import { ModelCliOwner } from "../src/owner";
import type { ConnectionAdapter, RuntimePorts } from "../src/adapter";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";

let root: string;
beforeEach(async()=>{root = await mkdtemp(join(tmpdir(),"native-checkpoint-"));});
afterEach(async()=>rm(root,{recursive:true,force:true,maxRetries:3}));

async function setup(adapterId:string) {
  const store = new ConnectionStore(root);
  const {id} = await store.save({adapterId,authentication:"cli",models:["m"],name:"Local",
    enabled:true,executable:"fixture"});
  const open = async (projectId:string) => {
    let captured:RuntimePorts | undefined;
    const adapter = {
      descriptor:{id:adapterId,protocol:adapterId==="claude"?"claude":"acp"},
      runtime:(_connection:unknown,_input:unknown,ports:RuntimePorts)=>{
        captured=ports;
        return {async *run(){}};
      },
    } as unknown as ConnectionAdapter;
    const connections = new ConnectionService(new ConnectionStore(root),async()=>{},[adapter]);
    await connections.runtime(id,{projectId,sessionId:session,content:"new",
      selection:{model:"m",profileId:id,reasoningEffort:"none"}});
    return captured!;
  };
  return {store,id,open};
}

const session = "chat" as ModelRequest["sessionId"];
const original = {threadId:"imported",lastMessageId:"old",requireSameThread:true as const};
const pending = {...original,pending:true,lastMessageId:"new",runId:"run"};

it.each(["codex", "claude", "grok"])(
  "checks the original %s checkpoint only for its connection, chat and project",
  async (adapterId) => {
    const { store, id } = await setup(adapterId);
    const sessionId = randomUUID();
    const signal = new AbortController().signal;
    const owner = new ModelCliOwner({
      storagePath: root, pluginId: "yomni.model-cli", signal,
    } as unknown as PluginContext);
    const context = { signal, sessionId, projectId: "p", caller: "example.workflow" };
    const check = (retainedMessageIds: string[], overrides = {}, profileId = id) =>
      owner.catalog("canReplaceInput", { profileId, retainedMessageIds },
        { ...context, ...overrides } as ServiceCallContext);
    try {
      expect(await check([])).toBe(true);
      await store.saveConversationBinding(id, sessionId, "p", original);
      expect(await check(["other"])).toBe(false);
      expect(await check(["old"])).toBe(true);
      expect(await check([], { sessionId: randomUUID() })).toBe(true);
      expect(await check([], { projectId: "other" })).toBe(true);
      expect(await check([], {}, randomUUID())).toBe(true);
      await expect(check([], { sessionId: undefined })).rejects.toThrow();
      await store.saveConversationBinding(id, sessionId, "p", pending);
      expect(await check(["old", "new"])).toBe(false);
      expect(await store.loadConversationBinding(id, sessionId, "p")).toEqual(pending);
      await store.saveConversationBinding(id, sessionId, "p", {
        threadId: "editable", lastMessageId: "new",
      });
      expect(await check([])).toBe(true);
    } finally {
      await owner.close();
    }
  },
);

it("does not pick a legacy Codex binding by directory order when two roots share a thread id",async()=>{
  const {store,id}=await setup("codex");
  for(const name of ["one","two"])
    await store.saveBinding(id,name,{...original,nativeRoot:join(root,name)});
  await expect(store.findLegacyConversationBinding(id,new Set(["old"]))).rejects.toThrow(/Several Codex sessions/);
});

it.each([pending,{...original,threadId:"other"},{...original,lastMessageId:"later"}])(
  "never replays a legacy delivery from an older import boundary (%j)",async legacy=>{
    const {store,id,open} = await setup("grok");
    await store.saveConversationBinding(id,session,"p",original);
    await store.saveBinding(id,session,legacy);
    await expect((await open("p")).load(session)).rejects.toThrow(/conflicting CLI history/);
    expect(await store.loadBinding(id,session)).toEqual(legacy);
  });

it.each(["claude","cursor","grok","antigravity","opencode","kimi","kiro","custom-acp","droid","copilot","qwen-code"])(
  "uses the imported %s session across service restarts, projects and unsent rollback", async agent=>{
    const {store,id,open} = await setup(agent);
    await store.saveConversationBinding(id,session,"p",original);
    const ports = await open("p");
    expect(await ports.load(session)).toEqual(original);
    await ports.save(session,pending);
    expect(await (await open("p")).load(session)).toEqual(pending);
    expect(await (await open("another")).load(session)).toBeUndefined();
    await ports.restoreUnsent!(session,pending,original);
    expect(await (await open("p")).load(session)).toEqual(original);
    expect(await store.loadBinding(id,session)).toBeUndefined();
  });

it("migrates legacy local checkpoints on the next save without masking newer project state",async()=>{
  const {store,id,open} = await setup("claude");
  await store.saveBinding(id,session,original);
  const ports = await open("p");
  expect(await ports.load(session)).toEqual(original);
  await ports.save(session,pending);
  expect(await store.loadBinding(id,session)).toEqual(original);
  expect(await store.loadConversationBinding(id,session,"p")).toEqual(pending);
  expect(await (await open("p")).load(session)).toEqual(pending);
});

it.each(["codex", "claude", "kimi"])("blocks %s fallback when a project checkpoint exists but is invalid", async adapter => {
  const { store, id, open } = await setup(adapter);
  await store.saveBinding(id, session, original);
  await store.saveConversationBinding(id, session, "p", pending);
  const dir = join(root, "conversation-threads", id);
  const path = join(dir, (await readdir(dir))[0]!);
  await writeFile(path, "null");
  await expect((await open("p")).load(session)).rejects.toThrow(/checkpoint/);
  expect(await store.loadBinding(id, session)).toEqual(original);
  await writeFile(path, JSON.stringify(pending));
  expect(await (await open("p")).load(session)).toEqual(pending);
});
