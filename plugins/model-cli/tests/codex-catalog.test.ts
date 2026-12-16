import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexAdapter } from "../src/adapters/codex-adapter";
import type { AgentLaunchCatalog } from "@yomni/contracts";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";

let root: string, path: string, adapter: CodexAdapter;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "model catalog 测试 "));
  path = join(root, "目录 rené.cjs");
  adapter = new CodexAdapter(root, async () => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

function program(mode: string, model = "默认 🌳") {
  return `
    const fs = require("node:fs");
    const mode = ${JSON.stringify(mode)};
    fs.appendFileSync(__filename+".log", process.pid+"\\n");
    let n = 0;
    const send = value => process.stdout.write(JSON.stringify(value)+"\\n");
    require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
      const { id, method } = JSON.parse(line);
      if (id === undefined) return;
      if (method === "initialize") {
        if (mode !== "hang-init") send({ id, result: {} });
        return;
      }
      if (method !== "model/list") return send({ id, result: {} });
      if (mode === "hang-list") return;
      if (++n > 5) return send({ id, error: { message:"repeated cursor" } });
      const model = ${JSON.stringify(model)};
      const data = [{ model, displayName: "目录/rené 钩子🐾" }];
      if (mode === "empty") return send({ id, result: { data: [] } });
      if (mode === "refusal" || mode === "in-flight") {
        const result = fs.existsSync(__filename+".fixed")
          ? { id, result: { data } } : { id, error: { code:-32000, message:"not ready" } };
        if (mode === "refusal" || fs.existsSync(__filename+".release")) return send(result);
        fs.writeFileSync(__filename+".ready", "ready");
        const tick = setInterval(() => {
          if (!fs.existsSync(__filename+".release")) return;
          clearInterval(tick);
          send(result);
        }, 10);
        return;
      }
      if (mode === "loop" || mode === "cycle") {
        const nextCursor = mode === "loop" || n % 2 ? "one" : "two";
        return send({ id, result: { data: n === 1 ? data : [], nextCursor } });
      }
      if (mode === "page") return send({ id, result: {
        data: n === 1 ? data : [...data, { model: "second", displayName:"Two" }],
        nextCursor: n === 1 ? "next" : null,
      } });
      if (mode === "delayed") {
        fs.writeFileSync(__filename+".ready", "ready");
        const poll = setInterval(() => {
          if (!fs.existsSync(__filename+".release")) return;
          clearInterval(poll);
          send({ id, result:{ data } });
        }, 10);
        return;
      }
      const bytes = Buffer.from(JSON.stringify({ id, result: { data } }) + "\\n");
      const split = bytes.indexOf(0xc3) + 1;
      process.stdout.write(bytes.subarray(0,split), () => setTimeout(() => process.stdout.write(bytes.subarray(split)),20));
    });
  `;
}
const starts = async () => (await readFile(path + ".log", "utf8")).trim().split("\n").map(Number);

it.each(["hang-init", "hang-list"])("reaps the dedicated Codex model probe at its session deadline (%s)", async mode => {
  await writeFile(path, program(mode));
  const pending = adapter.harnessModels(path);
  expect(await Promise.all([pending, adapter.harnessModels(path)])).toEqual([[], []]);
  const runs = await starts();
  expect(runs).toHaveLength(1);
  expect(() => process.kill(runs[0]!, 0)).toThrow();
  expect(await adapter.harnessModels(path)).toEqual([]);
  expect(await starts()).toEqual(runs);
}, 12_000);

function codexLaunch(executable: string): AgentLaunchCatalog {
  return {
    preferences: { overrides: {}, defaultAgentId: "codex" },
    agents: [{ id: "codex", adapterId: "codex", name: "Codex", enabled: true, executable }],
  } as unknown as AgentLaunchCatalog;
}

it("reports a direct Codex listing refusal without leaking its path, and rechecks a repaired command", async () => {
  const store = new ConnectionStore(root);
  const service = new ConnectionService(store, async () => {}, [adapter]);
  const wrapper = join(root, "codex.cmd");
  const item = await store.save({ name: "Local", enabled: true, executable: wrapper, adapterId: "codex",
    authentication: "cli", models: ["saved"] });
  const inspect = () => service.inspect(item.id);
  await writeFile(wrapper, "@echo unsupported");
  await expect(inspect()).rejects.toMatchObject({
    code: "CLI_COMMAND_NOT_RUNNABLE", message: expect.stringMatching(/not runnable/i),
  });
  await rm(wrapper);
  await expect(inspect()).rejects.toMatchObject({
    code: "CLI_EXECUTABLE_MISSING", message: expect.not.stringContaining(root),
  });
  expect((await store.get(item.id)).models).toEqual(["saved"]);
  await writeFile(path, program("unicode", "back"));
  await writeFile(wrapper, '@"node" "%dp0%\\目录 rené.cjs" %*');
  expect((await inspect()).models.map(m => m.id)).toEqual(["back"]);
  expect(await starts()).toHaveLength(1);
});

it.each(["missing", "directory"])("keeps saved Codex choices after an unavailable launcher and restores the same connection on repair (%s)", async mode => {
  const store = new ConnectionStore(root);
  const service = new ConnectionService(store, async () => {}, [adapter]);
  const launch = codexLaunch(path);
  await writeFile(path, program("page", "saved"));
  await service.syncLaunchModels(launch, true);
  const initial = (await store.list())[0]!;
  expect(initial.models).toEqual(["saved", "second"]);
  await rm(path);
  if (mode === "directory") await mkdir(path);
  await service.syncLaunchModels(launch, false);
  const read = async () => new ConnectionStore(root).get(initial.id);
  expect((await read()).inspection?.models.map(model => model.id)).toEqual(["saved", "second"]);
  expect((await read()).models).toEqual([]);
  const savedOnly = async () => (await service.discover({ adapterId: "codex", executable: path, version: false }))[0]?.error;
  if (mode === "directory") {
    expect(await savedOnly()).toMatch(/not runnable/i);
    await rmdir(path);
  }
  expect(await savedOnly()).toMatch(/not found/i);
  await writeFile(path, program("unicode", "restored"));
  expect(await savedOnly()).toBeUndefined();
  expect(await starts()).toHaveLength(1);
  await service.syncLaunchModels(launch, false);
  expect((await read()).models).toEqual(["restored"]);
  expect(await starts()).toHaveLength(2);
});

it("does not apply a held Codex refusal to a command of the same name in another folder", async () => {
  const { read } = catalogRequests();
  const other = join(root, "another workspace");
  await mkdir(other);
  const second = join(other, "目录 rené.cjs");
  await writeFile(path, program("refusal"));
  await writeFile(second, program("unicode", "right"));
  expect(await read()).toEqual([]);
  expect(await read()).toEqual([]);
  expect(await read(second)).toEqual(["right"]);
  expect(await starts()).toHaveLength(1);
});

it("does not persist Codex account choices if the executable changes while listing", async () => {
  const store = new ConnectionStore(root);
  const service = new ConnectionService(store, async () => {}, [adapter]);
  const launch = codexLaunch(path);
  await writeFile(path, program("delayed", "old"));
  const pending = service.syncLaunchModels(launch, true);
  await expect.poll(() => readFile(path + ".ready", "utf8").catch(() => ""), { timeout: 4000 }).toBe("ready");
  await writeFile(path, program("unicode", "new"));
  await writeFile(path + ".release", "release");
  expect(await pending).toBe(false);
  expect(await store.list()).toEqual([]);
  await service.syncLaunchModels(launch, false);
  expect((await store.list())[0]?.models).toEqual(["new"]);
}, 10_000);

function catalogRequests() {
  const service = new ConnectionService(new ConnectionStore(root), async () => {}, [adapter]);
  // No connected account. The harness uses its private home and the configured
  // launcher, while Agent Launch discovery can be refreshed separately.
  const launch = codexLaunch(path);
  const refresh = () => service.syncLaunchModels({
    ...launch, agents: launch.agents.map(agent => ({ ...agent, enabled: false })),
  }, true, "codex");
  const read = async (command = path) => (await service.harnessModels("codex", command))?.map(m => m.id);
  return { read, refresh };
}

it.each(["refusal", "empty"])("holds a Codex catalog miss until exactly the retry deadline (%s)", async mode => {
  const { read } = catalogRequests();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  await writeFile(path, program(mode));
  expect(await read()).toEqual([]);
  await writeFile(path + ".fixed", "ok");
  clock.mockReturnValue(now + 14_999);
  expect(await read()).toEqual([]);
  expect(await starts()).toHaveLength(1);
  clock.mockReturnValue(now + 15_000);
  expect(await read()).toEqual(mode === "empty" ? [] : ["默认 🌳"]);
  expect(await starts()).toHaveLength(2);
});

it.each(["fixed", "still refused"])("rechecks held Codex failures on explicit refresh (%s)", async outcome => {
  const { read, refresh } = catalogRequests();
  await writeFile(path, program("refusal"));
  expect(await read()).toEqual([]);
  if (outcome === "fixed") await writeFile(path + ".fixed", "ok");
  await refresh();
  const models = outcome === "fixed" ? ["默认 🌳"] : [];
  expect(await Promise.all([read(), read()])).toEqual([models, models]);
  expect(await read()).toEqual(models);
  expect(await starts()).toHaveLength(2);
});

it.each(["fixed", "still refused", "success"])("preserves a refresh during a running Codex lookup (%s)", async outcome => {
  const { read, refresh } = catalogRequests();
  await writeFile(path, program("in-flight"));
  if (outcome === "success") await writeFile(path + ".fixed", "ok");
  const first = read();
  await expect.poll(() => readFile(path + ".ready", "utf8").catch(() => ""), { timeout: 3000 }).toBe("ready");
  if (outcome === "fixed") await writeFile(path + ".fixed", "ok");
  await refresh();
  const next = Promise.all([read(), read()]);
  await writeFile(path + ".release", "release");
  const models = outcome === "still refused" ? [] : ["默认 🌳"];
  expect(await first).toEqual(outcome === "success" ? models : []);
  expect(await next).toEqual([models, models]);
  expect(await read()).toEqual(models);
  expect(await starts()).toHaveLength(outcome === "success" ? 1 : 2);
}, 10_000);

it("reads a split non-ASCII CLI model path without corrupting the handshake", async () => {
  await writeFile(path, program("unicode"));
  expect(await adapter.harnessModels(path)).toMatchObject([{ id:"默认 🌳", name:"目录/rené 钩子🐾" }]);
});

it.each(["loop", "cycle", "page"])("keeps model pages unique and ends a repeated Codex cursor (%s)", async mode => {
  await writeFile(path, program(mode));
  const models = await adapter.harnessModels(path);
  expect(models.map(row => row.id)).toEqual(mode === "page" ? ["默认 🌳", "second"] : ["默认 🌳"]);
  expect(await starts()).toHaveLength(1);
});

it.each(["replace", "modify", "missing"])("rechecks a changed CLI at the same path without waiting for cache expiry (%s)", async mode => {
  if (mode !== "missing") await writeFile(path, program("unicode", "first"));
  const old = await adapter.harnessModels(path);
  expect(old.map(row => row.id)).toEqual(mode === "missing" ? [] : ["first"]);
  await adapter.harnessModels(path);
  if (mode === "replace") await rename(path, path + ".old");
  await writeFile(path, program("unicode", "replacement"));
  expect((await adapter.harnessModels(path)).map(r => r.id)).toEqual(["replacement"]);
  expect(await starts()).toHaveLength(mode === "missing" ? 1 : 2);
});

it("rechecks the program behind an unchanged npm shim, including removal and repair", async () => {
  const wrapper = join(root, "cli.cmd");
  await writeFile(wrapper, '@"node" "%dp0%\\目录 rené.cjs" %*');
  await writeFile(path, program("unicode", "before"));
  const models = async () => (await adapter.harnessModels(wrapper)).map(r => r.id);
  expect(await models()).toEqual(["before"]);
  await writeFile(path, program("unicode", "after"));
  expect(await models()).toEqual(["after"]);
  await rename(path, path + ".old");
  expect(await models()).toEqual([]);
  await writeFile(path, program("unicode", "back"));
  expect(await models()).toEqual(["back"]);
  expect(await starts()).toHaveLength(3);
});

it("discards the old probe result after replacement during a live catalog request", async () => {
  await writeFile(path, program("delayed", "stale"));
  const first = adapter.harnessModels(path);
  await expect.poll(() => readFile(path + ".ready", "utf8").catch(() => ""), { timeout: 3000 }).toBe("ready");
  await writeFile(path, program("unicode", "new"));
  const second = adapter.harnessModels(path);
  await writeFile(path + ".release", "release");
  expect(await first).toEqual([]);
  expect((await second).map(r => r.id)).toEqual(["new"]);
  expect((await adapter.harnessModels(path)).map(r => r.id)).toEqual(["new"]);
  expect(await starts()).toHaveLength(2);
});

it("presents the saved account menu with its exact launcher refusal until repair", async () => {
  const store = new ConnectionStore(root);
  const service = new ConnectionService(store, async () => {}, [adapter]);
  const launch = codexLaunch(path);
  await writeFile(path, program("page", "first"));
  await service.syncLaunchModels(launch, true);
  const initial = (await store.list())[0]!;
  await rm(path);
  await mkdir(path);
  for (const issue of ["CLI_COMMAND_NOT_RUNNABLE", "CLI_EXECUTABLE_MISSING"]) {
    expect(await service.syncLaunchModels(launch, false)).toBe(true);
    const reopened = (await new ConnectionStore(root).list())[0]!;
    expect(reopened).toMatchObject({
      id: initial.id, models: [], availableModels: [],
      inspection: { connected: false, launchIssue: issue, status: { state: "unavailable" } },
    });
    expect(reopened.inspection!.models.map(model => model.id)).toEqual(["first", "second"]);
    expect(JSON.stringify(reopened.inspection)).not.toContain(root);
    expect(await service.syncLaunchModels(launch, false)).toBe(false);
    if (issue === "CLI_COMMAND_NOT_RUNNABLE") await rmdir(path);
  }
  await writeFile(path, program("unicode", "repaired"));
  await service.syncLaunchModels(launch, false);
  const repaired = await store.get(initial.id);
  expect(repaired.models).toEqual(["repaired"]);
  expect(repaired.inspection).not.toHaveProperty("launchIssue");
  expect(await starts()).toHaveLength(2);
});
