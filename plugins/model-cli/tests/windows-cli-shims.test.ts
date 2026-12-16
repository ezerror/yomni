import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import { findCli, withCliVersion } from "../src/discovery";
import { resolveLaunch, spawnCli } from "../src/transport/launch";

describe.runIf(process.platform === "win32")("Windows CLI entrypoints", () => {
  let root: string;
  let shim: string;
  let env: NodeJS.ProcessEnv;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "yomni 工具 & cli-"));
    shim = join(root, "test-cli.cmd");
    env = { PATH: root, NODE_PATH: "C:\\existing", SystemRoot: process.env.SystemRoot };
    await writeFile(join(root, "app.js"), [
      'if (process.argv[2] === "--version") console.log(process.env.NODE_PATH);',
      "else console.log(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), modules: process.env.NODE_PATH }));",
    ].join("\n"));
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));

  const pnpm = [
    "@SETLOCAL",
    "@IF NOT DEFINED NODE_PATH (",
    '  @SET "NODE_PATH=C:\\shared deps"',
    ") ELSE (",
    '  @SET "NODE_PATH=C:\\shared deps;%NODE_PATH%"',
    ")",
    '@IF EXIST "%~dp0\\node.exe" (',
    '  "%~dp0\\node.exe" "%~dp0\\app.js" %*',
    ") ELSE (",
    "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
    '  node "%~dp0\\app.js" %*',
    ")",
  ].join("\r\n");

  it.each([
    ["resume", "thread-1"],
    ["--resume", "session-2", "--fork-session"],
    ["chat", "--resume-id", "session-3"],
    ["--session", "C:\\项目 文件\\run.jsonl"],
  ])("keeps %s and literal argv through discovery, probe and real spawn", async (...resume) => {
    await writeFile(shim, pnpm);
    const installation = findCli("fixture", "test-cli", env);
    const modules = "C:\\shared deps;C:\\existing";
    expect((await withCliVersion(installation, env)).version).toBe(modules);
    const argv = [...resume, "--", "", "你好 🐈\n&| %TEMP% '\" $args", "trailing \\"];
    const child = spawnCli(installation.executable!, argv, { cwd: root, env, replaceEnv: true });
    const closed = once(child, "close");
    let body = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { body += chunk; });
    expect((await closed)[0]).toBe(0);
    expect(JSON.parse(body)).toEqual({ argv, cwd: root, modules });
    expect(env.NODE_PATH).toBe("C:\\existing");
  });

  it("delivers npm Codex arguments, stdin and the exit code to the Node entrypoint", async () => {
    const bin = join(root, "node_modules", "@openai", "codex", "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "codex.js"), [
      "process.stdout.write(JSON.stringify(process.argv.slice(2)) + '\\n');",
      "process.stdin.pipe(process.stdout);",
      "process.exitCode = 17;",
    ].join("\n"));
    await writeFile(join(root, "codex.cmd"), '@"node" "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*');
    const args = ["--no-daemon", "-c", "example.name='pane'", "arg & value", '"fix the login bug"', "a\\\"b", "C:\\a b\\"];
    const child = spawnCli(join(root, "codex.cmd"), args, { cwd: root, env, replaceEnv: true });
    const closed = once(child, "close");
    let body = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { body += chunk; });
    child.stdin.end("from stdin 🐾\n");
    expect((await closed)[0]).toBe(17);
    expect(body).toBe(JSON.stringify(args) + "\nfrom stdin 🐾\n");
  });

  it("preserves pnpm module lookup for a terminal without forwarding the discovery environment", async () => {
    await writeFile(shim, pnpm);
    const service = new ConnectionService(new ConnectionStore(root), async () => {}, []);
    const terminal = service.resolveAgentExecutable(findCli("fixture", "test-cli", env).executable!);
    expect(terminal.args).toEqual([join(root, "app.js")]);
    expect(terminal.env).toEqual({
      ELECTRON_RUN_AS_NODE: "1",
      NODE_PATH: ["C:\\shared deps", process.env.NODE_PATH].filter(Boolean).join(";"),
    });
  });

  it("keeps a sibling interpreter after discovery", async () => {
    await writeFile(shim, '@"node" "%dp0%\\app.js" %*');
    await writeFile(join(root, "node.exe"), "");
    const found = findCli("fixture", "test-cli", env);
    expect(resolveLaunch(found.executable!, env).executable).toBe(join(root, "node.exe"));
  });

  it.each([
    '@"node" "%dp0%\\app.js" %1',
    '@"node" "%dp0%\\app.js" %* %*',
    '@"node" "%dp0%\\app.js" %*\r\necho after',
    'rem "%dp0%\\app.js"\r\n@echo no command',
    pnpm.replace("app.js", "another.js"),
    pnpm.replace("shared deps;", "other;"),
  ])("rejects ambiguous forwarding %# and continues automatic lookup only", async body => {
    await writeFile(shim, body);
    await mkdir(join(root, "bin"));
    const native = join(root, "bin", "test-cli.exe");
    await writeFile(native, "");
    const path = { PATH: root + ";" + join(root, "bin") };
    expect(() => resolveLaunch(shim, path)).toThrow("Unsupported CLI wrapper");
    expect(resolveLaunch("test-cli", path).executable).toBe(native);
    expect(findCli("fixture", "test-cli", path).executable).toBe(native);
  });

  it("resolves npm's unseparated dp0 and pnpm's parent-relative executable", async () => {
    const target = join(root, "app.exe");
    await writeFile(target, "");
    await writeFile(shim, '@echo off\r\n"%~dp0app.exe" %*');
    expect(resolveLaunch(shim).executable).toBe(target);
    await mkdir(join(root, "bin"));
    const wrapper = join(root, "bin", "cli.CMD");
    await writeFile(wrapper, '@SETLOCAL\r\n@"%~dp0\\..\\app.exe" %*');
    expect(resolveLaunch(wrapper).executable).toBe(target);
  });
});
