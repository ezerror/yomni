import { mkdtemp, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { processHost } from "./helpers/process-host.mjs";
import { TerminalControl } from "../src/control";
import { resolveTerminalFile } from "../src/terminal-link-target";
import { windowsPathForWslLink, wslTerminalLaunch } from "../src/wsl-terminal-path";

const execute = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  return { ...original, execFile: Object.assign(vi.fn(), { [promisify.custom]: execute }) };
});

const wsl = "C:\\Windows\\System32\\wsl.exe";
const directory = "D:\\My Project";
const signal = new AbortController().signal;
beforeEach(() => execute.mockReset());

test("pins the default from WSL's distribution list and preserves explicit launcher arguments", async () => {
  execute.mockResolvedValueOnce({ stdout: Buffer.from("\ufeff  名称               状态     版本\r\n* Ubuntu Development    正在运行    2\r\n  Debian                已停止    2\r\n", "utf16le") });
  const defaults = ["--cd", directory, "--exec", "app", "--distribution", "app-argument"];
  expect(await wslTerminalLaunch(wsl, defaults, "D:\\Base", signal)).toEqual({
    args: ["--distribution", "Ubuntu Development", ...defaults],
    location: { distribution: "Ubuntu Development", user: undefined, directory },
  });
  expect(execute).toHaveBeenLastCalledWith(expect.stringMatching(/\\System32\\wsl\.exe$/i),
    ["--list", "--verbose"], expect.objectContaining({ signal }));

  const explicit = ["-d", "Debian", "--user", "dev", "--cd", "/home/dev/app", "-e", "node", "-d", "child"];
  expect(await wslTerminalLaunch(wsl, explicit, directory, signal)).toEqual({
    args: explicit, location: { distribution: "Debian", user: "dev", directory: "/home/dev/app" },
  });
  expect(execute).toHaveBeenCalledTimes(1);
});

test("uses the actual WSL distribution, user and link directory during conversion", async () => {
  const location = { distribution: "Debian", user: "dev", directory };
  const prefix = ["--distribution", "Debian", "--user", "dev"];
  const share = "\\\\wsl.localhost\\Debian\\home\\dev\\work\\my file.ts";
  execute.mockResolvedValueOnce({ stdout: Buffer.from(share + "\n") });
  expect(await windowsPathForWslLink("./my file.ts", "/home/dev/work", location, signal)).toBe(share);
  expect(execute).toHaveBeenLastCalledWith(expect.any(String), [
    ...prefix, "--cd", "/home/dev/work", "--exec", "wslpath", "-a", "-w", "./my file.ts",
  ], expect.objectContaining({ signal }));

  execute.mockResolvedValueOnce({ stdout: Buffer.from("D:\\workspace\\index.html\n") });
  expect(await windowsPathForWslLink("//guest/mnt/d/workspace/index.html", "/other", location, signal))
    .toBe("D:\\workspace\\index.html");
  expect(execute).toHaveBeenLastCalledWith(expect.any(String), [
    ...prefix, "--cd", "/", "--exec", "wslpath", "-a", "-w", "/mnt/d/workspace/index.html",
  ], expect.objectContaining({ signal }));

  execute.mockResolvedValueOnce({ stdout: Buffer.from("\\\\wsl$\\Debian\\home\\dev\\source.ts\n") });
  expect(await windowsPathForWslLink("./~/source.ts", "/other", location, signal))
    .toBe("\\\\wsl$\\Debian\\home\\dev\\source.ts");
  expect(execute).toHaveBeenLastCalledWith(expect.any(String), [
    ...prefix, "--cd", "~", "--exec", "wslpath", "-a", "-w", "./source.ts",
  ], expect.objectContaining({ signal }));
});

test("keeps native paths and declines a link to a different or unknown distribution", async () => {
  const location = { distribution: "Debian", directory };
  expect(await windowsPathForWslLink("D:/already native.txt", undefined, location, signal))
    .toBe("D:\\already native.txt");
  expect(await windowsPathForWslLink("//wsl.localhost/Ubuntu/etc/config", undefined, location, signal))
    .toBeUndefined();
  expect(await windowsPathForWslLink("/etc/config", undefined, { directory }, signal))
    .toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
  execute.mockResolvedValueOnce({ stdout: Buffer.from("\\\\outside\\share\\file.txt\n") });
  expect(await windowsPathForWslLink("/etc/config", undefined, location, signal)).toBeUndefined();
});

test.runIf(process.platform === "win32")("the PTY and file opener use the same pinned distribution", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-wsl-links-"));
  const index = join(root, "index.html");
  const lifetime = new AbortController();
  const start = vi.fn(() => ({
    onData: () => ({ dispose() {} }),
    onExit: () => ({ dispose() {} }),
    kill() {},
  }));
  const host = {
    ...processHost(() => lifetime.signal, start),
    signal: lifetime.signal,
  };
  const context = { sessionId: "session", runId: "test", projectId: "project", workspacePath: root, signal: lifetime.signal };
  const control = new TerminalControl(host as never);
  try {
    await writeFile(index, "WSL link target");
    execute.mockResolvedValueOnce({ stdout: Buffer.from("* Debian    Running    2\n") });
    const tab = await control.open({}, context, false, undefined, {
      name: "WSL agent", executable: wsl, args: ["--exec", "agent"], cwd: root,
    });
    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      args: ["--distribution", "Debian", "--exec", "agent"],
    }));
    const scope = control.linkEnvironment(tab.tabId, context);
    execute.mockResolvedValueOnce({ stdout: Buffer.from(win32.normalize(index) + "\n") });
    expect(await resolveTerminalFile("./index.html", scope.cwd, {
      wslLocation: scope.wslLocation, workingDirectory: "/home/dev/current", signal: lifetime.signal,
    })).toEqual({ path: await realpath(index), kind: "file" });
    expect(execute).toHaveBeenLastCalledWith(expect.any(String), [
      "--distribution", "Debian", "--cd", "/home/dev/current", "--exec", "wslpath", "-a", "-w", "./index.html",
    ], expect.objectContaining({ signal: lifetime.signal }));
  } finally {
    lifetime.abort();
    await unlink(index);
    await rmdir(root);
  }
});
