import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import type { PluginContext } from "@yomni/plugin-sdk";
import { repositoryScripts } from "../src/scripts";
import { WorktreeSetup } from "../src/worktree-setup";

test("only enrolled setup commands run before first use of a linked worktree, with a retry after failure", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "yomni-setup-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const main = join(base, "main"),
    tree = join(base, "checkout");
  await mkdir(join(main, ".yomni"), { recursive: true });
  const run = promisify(execFile);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", main, ...args], { windowsHide: true });
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  const config = (command: string) =>
    JSON.stringify({
      scripts: [{ name: "Setup", command, runOnWorktreeCreate: true }],
    });
  const command = process.platform === "win32" ? "cmd /c exit 7" : "false";
  await writeFile(join(main, ".yomni/actions.json"), config(command));
  git("add", ".");
  git("commit", "-qm", "Base");
  git("worktree", "add", "--detach", tree, "HEAD");
  const setup = new WorktreeSetup(join(base, "data"));
  const [script] = await repositoryScripts(main);
  let starts = 0,
    exitCode = 0;
  let stdout = "";
  let shell = "";
  const host = {
    command: () => ({
      async execute(id: string, input: any) {
        if (id === "yomni.process.start") {
          stdout = (
            await run(input.executable, input.args, {
              cwd: input.cwd,
              windowsHide: true,
            })
          ).stdout;
          return { processId: "git" };
        }
        if (id === "yomni.process.read")
          return {
            status: "exited",
            nextCursor: 1,
            chunks: [{ stream: "stdout", data: stdout }],
            exit: { code: 0 },
          };
        if (id === "yomni.process.release") return {};
        if (id === "yomni.terminal.open") {
          assert.equal(tree, input.cwd);
          shell = input.shellPath;
          starts++;
          return { tabId: "setup-terminal" };
        }
        if (id === "yomni.terminal.send") {
          const args =
            process.platform === "win32"
              ? ["-NoProfile", "-Command", input.input]
              : ["-c", input.input];
          try {
            await run(shell, args, { cwd: tree, windowsHide: true });
            exitCode = 0;
          } catch (error) {
            exitCode = Number((error as { code?: number }).code);
          }
          return {};
        }
        if (id === "yomni.terminal.wait") return { alive: false, exitCode };
        throw new Error(id);
      },
    }),
  } as unknown as PluginContext;
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    workspacePath: tree,
    signal: new AbortController().signal,
  };
  await setup.prepare(host, context);
  assert.equal(starts, 0);
  await setup.select("p", script, true, "en");
  await setup.prepare(host, { ...context, workspacePath: main });
  assert.equal(starts, 0);
  assert.match((await setup.prepare(host, context)) ?? "", /failed/);
  assert.match((await setup.prepare(host, context)) ?? "", /failed/);
  assert.equal(starts, 2);
  const file = join(tree, ".yomni/actions.json");
  const write =
    process.platform === "win32"
      ? "Set-Content -LiteralPath result -Value 'it''s ready'"
      : 'printf "it\'s ready" > result';
  await writeFile(file, config(write));
  await setup.prepare(host, context);
  assert.equal(starts, 2);
  const [updated] = await repositoryScripts(tree);
  await setup.select("p", updated, true, "en");
  await Promise.all([
    setup.prepare(host, context),
    setup.prepare(host, { ...context, sessionId: "second" }),
  ]);
  assert.equal(starts, 3);
  assert.equal(
    (await readFile(join(tree, "result"), "utf8")).trim(),
    "it's ready",
  );
  await new WorktreeSetup(join(base, "data")).prepare(host, context);
  assert.equal(starts, 3);
});
