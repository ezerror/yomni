import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexAdapter } from "../src/adapters/codex-adapter";

let root: string, path: string, adapter: CodexAdapter;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "model catalog 测试 "));
  path = join(root, "目录 rené.cjs");
  adapter = new CodexAdapter(root, async () => {});
});
afterEach(async () => {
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
      if (method !== "model/list" || mode === "hang-list") return;
      if (++n > 5) return send({ id, error: { message:"repeated cursor" } });
      const model = ${JSON.stringify(model)};
      const data = [{ model, displayName: "目录/rené 钩子🐾" }];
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
