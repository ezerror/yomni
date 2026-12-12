import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { activate, type ProjectState } from "../src/index";
import type { PluginContext } from "@yomni/plugin-sdk";
import { ResourceLifetime } from "../../../packages/plugin-host/src/resource-lifetime";

test("header snapshots return while Git is deferred, and refresh does not duplicate a running job", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-actions-background-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const tasks: ((signal: AbortSignal) => Promise<void>)[] = [];
  const calls: string[] = [];
  const commands: { id: string; input: unknown }[] = [];
  await mkdir(join(directory, ".yomni"));
  await writeFile(join(directory, ".yomni", "actions.json"), JSON.stringify({
    scripts: [{ name: "Dev", command: "npm run dev", previewUrl: "http://localhost:5173" }],
  }));
  let args: string[] = [];
  const host = {
    pluginId: "yomni.project-actions",
    signal,
    storagePath: directory,
    lifetime: new ResourceLifetime(signal),
    tasks: {
      start: (input: import("@yomni/contracts").PluginTaskStart) => {
        let resolve!: (value: unknown) => void,
          reject!: (error: unknown) => void;
        const result = new Promise((done, fail) => {
          resolve = done;
          reject = fail;
        });
        tasks.push(async (signal) => {
          try {
            resolve(
              await input.run({
                signal,
                invocation: { ...input.context!, signal },
                update() {},
              }),
            );
          } catch (error) {
            reject(error);
            throw error;
          }
        });
        return { id: String(tasks.length), result: () => result };
      },
    },
    command: () => ({
      execute: async (id: string, input: unknown) => {
        calls.push(id);
        commands.push({ id, input });
        if (id === "yomni.terminal.open") return { tabId: "project-terminal" };
        if (id === "yomni.terminal.send" || id === "yomni.browser.open") return {};
        if (id.endsWith("start")) {
          args = (input as { args: string[] }).args;
          return { processId: "one" };
        }
        if (id.endsWith("release")) return {};
        const command = args[2];
        const stdout =
          args.includes("--show-prefix")
            ? ""
            : command === "symbolic-ref"
            ? "main\n"
            : command === "for-each-ref"
              ? "main\n"
              : command === "rev-parse"
                ? "HEAD\n"
                : "";
        return {
          status: "exited",
          nextCursor: 1,
          chunks: [{ stream: "stdout", data: stdout }],
          hasMore: false,
          exit: { code: 0 },
        };
      },
    }),
  } as unknown as PluginContext;
  const plugin = await activate(host);
  const header = plugin!.renderers![0]!;
  const context = {
    projectId: "p",
    sessionId: "s",
    workspacePath: directory,
    runId: "ui",
    signal,
  };
  const request = { id: header.id, sessionId: "s", locale: "zh-CN" };
  const view = await header.render(request, context);
  assert.equal((view.data as ProjectState).job, undefined);
  assert.equal(tasks.length, 0);
  await header.act!({ id: "refresh" }, context, request);
  assert.equal(
    ((await header.render(request, context)).data as ProjectState).job?.state,
    "running",
  );
  assert.equal(calls.length, 0);
  await header.act!({ id: "refresh" }, context, request);
  assert.equal(tasks.length, 1);
  await assert.rejects(
    header.act!({ id: "push" }, context, request),
    /正在执行/,
  );
  await tasks[0](signal);
  const next = (await header.render(request, context)).data as ProjectState;
  assert.equal(next.git.branch, "main");
  assert.equal(next.job?.state, "done");
  const dev = next.scripts.find((item) => item.name === "Dev");
  assert.ok(dev);
  assert.equal(dev.source, "repository");
  assert.equal(tasks.length, 1);
  assert.equal(
    calls.filter((id) => id.endsWith("start")).length,
    calls.filter((id) => id.endsWith("release")).length,
  );
  await header.act!({ id: "run-script", value: dev.id }, context, request);
  await tasks[1](signal);
  assert.deepEqual(commands.filter(({ id }) => /^(yomni\.terminal|yomni\.browser)/.test(id)), [
    { id: "yomni.terminal.open", input: { cwd: directory } },
    { id: "yomni.terminal.send", input: { tabId: "project-terminal", input: "npm run dev" } },
    { id: "yomni.browser.open", input: { url: "http://localhost:5173" } },
  ]);
});
