import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { CodexRpc } from "../src/adapters/codex-rpc";
import { StdioRpc } from "../src/transport/stdio-rpc";
import { workspaceUri } from "@yomni/plugin-sdk/workspace-path";
import { installRemoteWorkspaceTransport } from "@yomni/plugin-sdk/workspace-transport";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { spawnCli, resolveLaunch } from "../src/transport/launch";
import { discoverClis, withCliVersion } from "../src/discovery";

it("performs stdio RPC against a real child and rejects disconnected requests", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-rpc-"));
  let rpc: StdioRpc | undefined;
  try {
    const path = join(root, "fixture.cjs");
    await writeFile(
      path,
      `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.method==='quit')process.exit(0);else process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{version:m.jsonrpc,value:m.params.value}})+'\\n')})`,
    );
    rpc = new StdioRpc(process.execPath, [path]);
    expect(await rpc.request("echo", { value: "hello" })).toEqual({
      version: "2.0",
      value: "hello",
    });
    await expect(rpc.request("quit")).rejects.toThrow("disconnected");
  } finally {
    rpc?.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("decodes a multibyte path across separate JSONL writes", async () => {
  const code = `
    require('node:readline').createInterface({ input: process.stdin }).once('line', line => {
      const { id } = JSON.parse(line);
      const data = Buffer.from(JSON.stringify({ id, result: 'C:/rené/钩子.json' }) + '\\n');
      const split = data.indexOf(0xc3) + 1;
      process.stdout.write(data.subarray(0, split), () => {
        setTimeout(() => process.stdout.write(data.subarray(split)), 30);
      });
    });
  `;
  const rpc = new StdioRpc(process.execPath, ["-e", code]);
  try {
    await expect(rpc.request("test/hookPath")).resolves.toBe("C:/rené/钩子.json");
  } finally {
    rpc.close();
    await rpc.waitForExit();
  }
});

it("rejects a hung request at its deadline and closes its child on disposal", async () => {
  const code = `
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line);
      if (method === 'test/pid') process.stdout.write(JSON.stringify({ id, result: process.pid }) + '\\n');
    });
  `;
  const rpc = new StdioRpc(process.execPath, ["-e", code]);
  let pid: number;
  try {
    pid = await rpc.request<number>("test/pid");
    await expect(rpc.request("test/hang", {}, 100)).rejects.toThrow(
      "CLI request timed out: test/hang",
    );
  } finally {
    rpc.close();
    await rpc.waitForExit();
  }
  expect(() => process.kill(pid, 0)).toThrow();
});
it("keeps the Windows desktop launch marker out of the independent Codex server", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-codex-env-"));
  const marker = "Codex_Windows_Registered_Core";
  const home = join(root, "codex-home");
  vi.stubEnv(marker, "1");
  let rpc: CodexRpc | undefined;
  try {
    const path = join(root, "codex-fixture.cjs");
    await writeFile(path, `
      require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
        const message = JSON.parse(line);
        if (!message.id) return;
        process.stdout.write(JSON.stringify({
          id: message.id,
          result: {
            inheritedMarker: Object.keys(process.env).some((key) =>
              key.toUpperCase() === "CODEX_WINDOWS_REGISTERED_CORE"),
            home: process.env.CODEX_HOME
          }
        }) + "\\n");
      });
    `);
    rpc = new CodexRpc(path, home);
    expect(await rpc.request("test/environment", {})).toEqual({
      inheritedMarker: process.platform !== "win32",
      home,
    });
    expect(process.env[marker]).toBe("1");
  } finally {
    rpc?.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
it("resolves npm wrappers without executing a shell", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-shim-"));
  try {
    const script = join(root, "entry.js");
    const shim = join(root, "cli.cmd");
    await writeFile(script, "");
    await writeFile(shim, '@"node" "%dp0%\\entry.js" %*');
    const launch = resolveLaunch(shim);
    expect(launch.args).toEqual([script]);
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBe("1");
    await writeFile(shim, "@echo unexpected wrapper");
    expect(() => resolveLaunch(shim)).toThrow("Unsupported CLI wrapper");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("finds Codex Desktop's versioned binary outside PATH", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-codex-desktop-"));
  try {
    const bin = join(root, "OpenAI", "Codex", "bin", "version-id");
    await mkdir(bin, { recursive: true });
    const executable = join(bin, "codex.exe");
    await writeFile(executable, "");
    expect(
      resolveLaunch("codex", { PATH: "", LOCALAPPDATA: root }).executable,
    ).toBe(executable);
    const programs = join(root, "Programs", "OpenAI", "Codex", "bin");
    await mkdir(programs, { recursive: true });
    const installed = join(programs, "codex.exe");
    await writeFile(installed, "");
    expect(
      resolveLaunch("codex", { PATH: "", LOCALAPPDATA: root }).executable,
    ).toBe(installed);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("scans past a broken wrapper to a working CLI", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-cli-scan-"));
  try {
    const broken = join(root, "broken");
    const working = join(root, "working");
    await mkdir(broken);
    await mkdir(working);
    await writeFile(join(broken, "fixture.cmd"), "@echo broken");
    await writeFile(
      join(working, "fixture.cmd"),
      '@"node" "%dp0%\\entry.js" %*',
    );
    await writeFile(join(working, "entry.js"), 'console.log("fixture 1.2.3")');
    const env = { PATH: `${broken};${working}`, LOCALAPPDATA: root, APPDATA: root };
    const [installation] = discoverClis(
      [{ id: "fixture", executable: "fixture" } as never], env,
    );
    expect(installation?.executable).toBe(join(working, "entry.js"));
    expect((await withCliVersion(installation!, env)).version).toBe("fixture 1.2.3");
    await writeFile(join(working, "entry.js"), "process.exit(1)");
    expect(await withCliVersion(installation!, env)).toEqual(installation);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("finds a CLI installed under a Windows fnm Node version", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-fnm-scan-"));
  try {
    const install = join(
      root,
      "fnm",
      "node-versions",
      "v22.1.0",
      "installation",
    );
    await mkdir(install, { recursive: true });
    const shim = join(install, "kimi.cmd");
    const entry = join(install, "entry.js");
    await writeFile(shim, '@"node" "%dp0%\\entry.js" %*');
    await writeFile(entry, "");
    expect(
      resolveLaunch("kimi", {
        PATH: "",
        LOCALAPPDATA: root,
        APPDATA: root,
      }).args,
    ).toEqual([entry]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("does not fall back to a local CLI when the SSH workspace transport is missing", () => {
  expect(() =>
    spawnCli("codex", [], { cwd: workspaceUri("test", "/project") }),
  ).toThrow("Enable an SSH workspace provider");
});

it("keeps native CLI stdio in the bound remote directory without sending the desktop environment", () => {
  const child = new EventEmitter() as ChildProcess;
  const spawn = vi.fn(() => child);
  const remove = installRemoteWorkspaceTransport({
    spawn,
    file: vi.fn(),
    pty: vi.fn(),
  });
  const cwd = workspaceUri("fixture", "/project with spaces");
  try {
    expect(spawnCli("codex", ["app-server"], { cwd, env: { OPENAI_API_KEY: "desktop-only" } })).toBe(child);
    expect(spawn).toHaveBeenCalledWith(
      "sh",
      ["-c", expect.any(String), "yomni-cli", "codex", "app-server"],
      { cwd, stdio: "pipe" },
    );
  } finally {
    remove();
  }
});
