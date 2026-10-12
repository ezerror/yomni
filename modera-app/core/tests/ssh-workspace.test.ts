import { writeFileSync } from "node:fs";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as localJoin } from "node:path";
import { spawn as localSpawn } from "node:child_process";
import { promisify } from "node:util";
import { Server } from "ssh2";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SshService,
  shellQuote,
} from "../apps/desktop/src/main/ssh/ssh-service";
import {
  workspaceUri,
  remotePath,
  join,
  resolve,
  relative,
  pathToFileURL,
} from "../packages/plugin-sdk/src/workspace-path";
import { installRemoteWorkspaceTransport } from "../packages/plugin-sdk/src/workspace-transport";
import * as files from "../packages/plugin-sdk/src/workspace-fs";
import { execFile } from "../packages/plugin-sdk/src/workspace-process";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { gitTaskWorkspaceAllocator } from "../apps/desktop/src/main/services/git-task-workspace-allocator";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const key = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;
const codec = {
  encrypt: (value: string) =>
    Buffer.from(`encrypted:${value}`).toString("base64"),
  decrypt: (value: string) => Buffer.from(value, "base64").toString().slice(10),
};

async function fixture(
  execute?: (command: string) => ReturnType<typeof localSpawn>,
) {
  const root = await mkdtemp(localJoin(tmpdir(), "modera-ssh-test-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  let handshakes = 0;
  const clients = new Set<any>();
  const children = new Set<ReturnType<typeof localSpawn>>();
  const server = new Server({ hostKeys: [key] }, (client) => {
    handshakes++;
    clients.add(client);
    client.on("error", () => {});
    client.on("authentication", (context) =>
      context.method === "password" && context.password === "test-password"
        ? context.accept()
        : context.reject(),
    );
    client.on("ready", () =>
      client.on("session", (accept) => {
        const session = accept();
        session.on(
          "subsystem",
          (accept: Function, reject: Function, info: { name: string }) => {
            if (info.name !== "sftp" || !execute) {
              reject();
              return;
            }
            const channel = accept();
            const child = execute("exec /usr/lib/openssh/sftp-server");
            children.add(child);
            channel.pipe(child.stdin!);
            child.stdout!.pipe(channel);
            child.on("error", () => channel.end());
            child.on("close", () => {
              children.delete(child);
              channel.end();
            });
            channel.on("close", () => child.kill());
          },
        );
        session.on("pty", (accept: Function) => accept());
        session.on("window-change", (accept: Function | undefined) =>
          accept?.(),
        );
        session.on(
          "exec",
          (accept: Function, _reject: Function, info: { command: string }) => {
            const channel = accept();
            if (!execute) {
              channel.exit(0);
              channel.end();
              return;
            }
            const child = execute(info.command);
            children.add(child);
            channel.pipe(child.stdin!);
            child.stdout!.pipe(channel, { end: false });
            child.stderr!.pipe(channel.stderr, { end: false });
            child.on("error", () => {
              channel.exit(127);
              channel.end();
            });
            child.on("close", (code) => {
              children.delete(child);
              channel.exit(code ?? 255);
              channel.end();
            });
            channel.on("close", () => child.kill());
          },
        );
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    for (const client of clients) client.end();
    for (const child of children) child.kill();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const trust = vi.fn(async () => true);
  const service = new SshService(localJoin(root, "ssh.json"), codec, trust);
  await service.initialize();
  cleanups.push(() => service.dispose());
  const address = server.address() as { port: number };
  const profile = await service.save({
    name: "Test server",
    host: "127.0.0.1",
    port: address.port,
    username: "test",
    authMethod: "password",
    secret: "test-password",
    saveSecret: true,
  });
  return { service, profile, root, trust, handshakes: () => handshakes };
}

async function linuxFixture() {
  const root = await mkdtemp(localJoin(tmpdir(), "modera-linux-ssh-test-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const linuxPath = (path: string) =>
    "/mnt/" + path[0]!.toLowerCase() + path.slice(2).replaceAll("\\", "/");
  const linuxPassword = randomUUID();
  const scriptPath = localJoin(root, "server.cjs");
  const modulePath = linuxPath(
    localJoin(process.cwd(), "node_modules", "ssh2"),
  );
  writeFileSync(
    scriptPath,
    `
const {Server}=require(${JSON.stringify(modulePath)});
const {spawn}=require('node:child_process');
const clients=new Set();
const children=new Set();
const server=new Server({hostKeys:[${JSON.stringify(key)}]},client=>{
 clients.add(client);console.log(JSON.stringify({handshake:true}));client.on('error',()=>{});
 client.on('authentication',context=>context.method==='password'&&context.password===${JSON.stringify(linuxPassword)}?context.accept():context.reject());
 client.on('ready',()=>client.on('session',accept=>{
  const session=accept();session.on('pty',accept=>accept());session.on('window-change',accept=>accept?.());
  session.on('subsystem',(accept,reject,info)=>{
   if(info.name!=='sftp'){reject();return;}
   const channel=accept();const child=spawn('/usr/lib/openssh/sftp-server',[],{stdio:'pipe'});children.add(child);
   channel.pipe(child.stdin);child.stdout.pipe(channel);child.on('error',()=>channel.end());
   child.on('close',()=>{children.delete(child);channel.end();});channel.on('close',()=>child.kill());
  });
  session.on('exec',(accept,reject,info)=>{
   const channel=accept();const child=spawn('/bin/sh',['-lc',info.command],{stdio:'pipe'});children.add(child);
   channel.pipe(child.stdin);child.stdout.pipe(channel,{end:false});child.stderr.pipe(channel.stderr,{end:false});
   child.on('error',()=>{channel.exit(127);channel.end();});
   child.on('close',code=>{children.delete(child);channel.exit(code??255);channel.end();});
   channel.on('close',()=>child.kill());
  });
 }));
});
const host=Object.values(require('node:os').networkInterfaces()).flat().find(i=>i&&i.family==='IPv4'&&!i.internal).address;
server.listen(0,'0.0.0.0',()=>console.log(JSON.stringify({port:server.address().port,host})));
process.stdin.setEncoding('utf8');process.stdin.on('data',data=>{if(data.includes('stop')){for(const client of clients)client.end();for(const child of children)child.kill();server.close(()=>process.exit(0));}});
`,
  );
  const commandPath = localJoin(root, "launch.sh");
  writeFileSync(
    commandPath,
    "exec node " + shellQuote(linuxPath(scriptPath)) + "\n",
  );
  const child = localSpawn(
    "wsl.exe",
    ["-d", "Ubuntu", "--exec", "/bin/sh", "-l", linuxPath(commandPath)],
    { stdio: "pipe", windowsHide: true },
  );
  child.stdin.write("\n");
  let handshakes = 0,
    buffer = "",
    stderr = "",
    linuxHost = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill();
          resolve();
        }, 5000);
        child.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        child.stdin.write("stop\n");
        child.stdin.end();
      }),
  );
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new Error("Linux SSH test server startup timed out: " + stderr)),
      60000,
    );
    child.on("error", reject);
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString();
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const message = JSON.parse(line);
          if (message.handshake) handshakes++;
          if (message.port) {
            linuxHost = message.host;
            clearTimeout(timer);
            resolve(message.port);
          }
        } catch {}
      }
    });
  });
  const trust = vi.fn(async () => true);
  const service = new SshService(localJoin(root, "ssh.json"), codec, trust);
  await service.initialize();
  cleanups.push(() => service.dispose());
  const profile = await service.save({
    name: "Linux",
    host: linuxHost,
    port,
    username: "test",
    authMethod: "password",
    secret: linuxPassword,
  });
  return { service, profile, handshakes: () => handshakes };
}

describe("SSH connection and workspace routing", () => {
  it("authenticates through a real single-hop SSH forwarding channel with separate passwords", async () => {
    const { service, profile, trust } = await fixture();
    const jumpClients = new Set<any>();
    const jump = new Server({ hostKeys: [key] }, (client) => {
      jumpClients.add(client);
      client.on("error", () => {});
      client.on("authentication", (context) =>
        context.method === "password" && context.password === "jump-password"
          ? context.accept()
          : context.reject(),
      );
      client.on("ready", () =>
        client.on("tcpip", (accept, reject, info) => {
          const socket = createConnection({
            host: info.destIP,
            port: info.destPort,
          });
          socket.once("error", () => {
            reject();
            socket.destroy();
          });
          socket.once("connect", () => {
            const stream = accept();
            socket.pipe(stream).pipe(socket);
            stream.once("close", () => socket.destroy());
          });
        }),
      );
    });
    await new Promise<void>((resolve) => jump.listen(0, "127.0.0.1", resolve));
    cleanups.push(async () => {
      service.dispose();
      for (const client of jumpClients) client.end();
      await new Promise<void>((resolve) => jump.close(() => resolve()));
    });
    const hop = await service.save({
      name: "Jump",
      host: "127.0.0.1",
      port: (jump.address() as { port: number }).port,
      username: "jump",
      authMethod: "password",
      secret: "jump-password",
    });
    const {
      id,
      hasSavedSecret: _saved,
      status: _status,
      error: _error,
      ...input
    } = profile;
    await service.save({ ...input, jumpProfileId: hop.id }, id);
    await service.connect(id);
    expect(service.connected(id)).toBe(true);
    expect(trust).toHaveBeenCalledTimes(2);
    service.disconnect(id);
  });
  it("preserves POSIX paths, case and quoting on Windows without mixing hosts", () => {
    const root = workspaceUri("profile-a", "/home/User/project name");
    expect(join(root, "src", "中文.ts")).toBe(
      "ssh://profile-a/home/User/project%20name/src/%E4%B8%AD%E6%96%87.ts",
    );
    expect(remotePath(resolve(root, "../Other")).path).toBe("/home/User/Other");
    expect(relative(root, "/home/User/project name/src/a.ts")).toBe("src/a.ts");
    expect(pathToFileURL(root).href).toBe("file:///home/User/project%20name");
    expect(() =>
      relative(root, workspaceUri("profile-b", "/home/User/project name")),
    ).toThrow("Different SSH");
    expect(() => remotePath("ssh://user@host/path")).toThrow("Invalid remote");
    expect(shellQuote("a' ; $(touch /tmp/x)")).toBe(
      "'a'\\'' ; $(touch /tmp/x)'",
    );
  });
  it("shares concurrent handshakes, pins host keys and exposes no saved secrets", async () => {
    const { service, profile, root, trust, handshakes } = await fixture();
    await Promise.all([
      service.connect(profile.id),
      service.connect(profile.id),
    ]);
    expect(handshakes()).toBe(1);
    expect(trust).toHaveBeenCalledTimes(1);
    expect(service.list()[0]!.status).toBe("connected");
    expect(JSON.stringify(service.list())).not.toContain("test-password");
    expect(await readFile(localJoin(root, "ssh.json"), "utf8")).not.toContain(
      "test-password",
    );
    service.disconnect(profile.id);
    await service.connect(profile.id);
    expect(trust).toHaveBeenCalledTimes(1);
    expect(handshakes()).toBe(2);
  });
  it("retains encrypted credentials on a name edit and clears them when identity changes", async () => {
    const { service, profile } = await fixture();
    const { id, hasSavedSecret, status, ...input } = profile;
    expect(
      (await service.save({ ...input, name: "Renamed", saveSecret: true }, id))
        .hasSavedSecret,
    ).toBe(true);
    expect(
      (await service.save({ ...input, username: "different" }, id))
        .hasSavedSecret,
    ).toBe(false);
  });
  it("does not connect when the user rejects the host fingerprint", async () => {
    const { service, profile, trust } = await fixture();
    trust.mockResolvedValue(false);
    await expect(service.connect(profile.id)).rejects.toThrow();
    expect(service.list()[0]!.status).toBe("error");
  });
  it("fails closed when a remote provider is absent instead of reading a local path", async () => {
    expect(() =>
      files.readFile(workspaceUri("missing", "/etc/passwd")),
    ).toThrow("SSH workspace unavailable");
  });
});

// Uses a real encrypted SSH connection and a Linux shell. On Windows opt in with
// MODERA_SSH_WSL_TEST=1; ordinary CI uses its native POSIX shell.
const posix =
  process.platform !== "win32" || process.env.MODERA_SSH_WSL_TEST === "1";
describe.skipIf(!posix)("SSH Linux workspace integration", () => {
  it("reads and writes through file handles, preserves atomic rename/link and runs Git remotely", async () => {
    const execute = (command: string) => {
      if (process.platform !== "win32")
        return localSpawn("/bin/sh", ["-lc", command], { stdio: "pipe" });
      const commandPath = localJoin(
        tmpdir(),
        "modera-ssh-command-" + randomUUID() + ".sh",
      );
      writeFileSync(commandPath, command.replace(/\r\n/g, "\n"));
      cleanups.push(() => rm(commandPath, { force: true }));
      const unixPath =
        "/mnt/" +
        commandPath[0]!.toLowerCase() +
        commandPath.slice(2).replaceAll("\\", "/");
      return localSpawn(
        "wsl.exe",
        ["-d", "Ubuntu", "--exec", "/bin/sh", "-l", unixPath],
        { stdio: "pipe", windowsHide: true },
      );
    };
    const { service, profile, handshakes } =
      process.platform === "win32"
        ? await linuxFixture()
        : await fixture(execute);
    const uninstall = installRemoteWorkspaceTransport(service);
    cleanups.push(uninstall);
    const root = workspaceUri(
      profile.id,
      `/tmp/modera-ssh-workspace-${randomUUID()}`,
    );
    await files.mkdir(root);
    cleanups.push(() => files.rm(root, { recursive: true, force: true }));
    await files.writeFile(join(root, "empty.txt"), Buffer.alloc(0));
    expect((await files.stat(join(root, "empty.txt"))).size).toBe(0);
    const target = join(root, "中文 ' test.txt");
    const handle = await files.open(target, "wx", 0o600);
    await handle.writeFile("first\nsecond\n");
    await handle.sync();
    expect((await handle.stat()).isFile()).toBe(true);
    await handle.close();
    const reader = await files.open(target, "r");
    const bytes = Buffer.alloc(5);
    expect((await reader.read(bytes, 0, 5, 0)).bytesRead).toBe(5);
    expect(bytes.toString()).toBe("first");
    await reader.close();
    const link = join(root, "link.txt");
    await files.link(target, link);
    expect((await files.stat(target)).nlink).toBe(2);
    await files.unlink(link);
    const renamed = join(root, "renamed.txt");
    await files.rename(target, renamed);
    expect(await files.readFile(renamed, "utf8")).toBe("first\nsecond\n");
    expect(
      (await files.readdir(root, { withFileTypes: true }))[0]!.isFile(),
    ).toBe(true);
    const executeFile = promisify(execFile);
    await executeFile("git", ["init", "-q"], { cwd: root });
    const { stdout } = await executeFile(
      "git",
      ["-C", root, "status", "--porcelain"],
      { timeout: 10000 },
    );
    expect(stdout).toContain("renamed.txt");
    const quoted = await executeFile(
      "/bin/sh",
      ["-c", "printf '%s' \"$1\"", "sh", "'; $(false)"],
      { cwd: root },
    );
    expect(quoted.stdout).toBe("'; $(false)");
    expect(handshakes()).toBe(1);
    await expect(
      files.rename(renamed, localJoin(tmpdir(), "should-not-exist")),
    ).rejects.toThrow("Mixed local and remote");
    if (process.env.MODERA_SSH_PLUGIN_TEST === "1") {
      const require = createRequire(import.meta.url);
      const pluginRoot = localJoin(process.cwd(), "../../plugins");
      const controller = new AbortController();
      cleanups.push(() => controller.abort());
      const host = {
        pluginId: "ssh-test",
        storagePath: localJoin(
          tmpdir(),
          "modera-ssh-plugin-storage-" + randomUUID(),
        ),
        resourcePath: localJoin(pluginRoot, "plugin-filesystem"),
        signal: controller.signal,
        grantedPermissions: new Set([
          "workspace.read",
          "workspace.write",
          "process.spawn",
        ]),
        config: { read: async () => ({ values: {} }) },
        runBackground: (
          _context: unknown,
          task: (signal: AbortSignal) => Promise<void>,
        ) => {
          void task(controller.signal).catch(() => {});
        },
      };
      cleanups.push(() =>
        rm(host.storagePath, { recursive: true, force: true }),
      );
      const context = {
        workspacePath: root,
        projectId: "project",
        sessionId: "session",
        runId: "run",
        toolCallId: "call",
        signal: controller.signal,
      };
      const filesystem = await require(
        localJoin(pluginRoot, "plugin-filesystem/dist/index.cjs"),
      ).activate(host);
      const create = filesystem.tools.find(
        (tool: any) => tool.definition.id === "filesystem_create",
      );
      const prepared = await create.prepare(
        { path: "plugin-created.txt", content: "remote plugin content\n" },
        context,
      );
      await expect(
        files.stat(join(root, "plugin-created.txt")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await create.execute(prepared.input, context);
      expect(
        await files.readFile(join(root, "plugin-created.txt"), "utf8"),
      ).toBe("remote plugin content\n");
      const git = require(localJoin(pluginRoot, "plugin-git/dist/index.cjs"));
      expect(
        (await git.inspect({ action: "status" }, context)).files.some(
          (file: any) => file.path === "plugin-created.txt",
        ),
      ).toBe(true);
      const search = await require(
        localJoin(pluginRoot, "plugin-search/dist/index.cjs"),
      ).activate(host);
      const searchTool = search.tools.find(
        (tool: any) => tool.definition.id === "grep_search",
      );
      const found = await searchTool.execute(
        { pattern: "remote plugin content" },
        context,
      );
      expect(
        found.matches.some((match: any) => match.path === "plugin-created.txt"),
      ).toBe(true);
      const terminal = await require(
        localJoin(pluginRoot, "plugin-terminal/dist/index.cjs"),
      ).activate(host);
      const execute = terminal.tools.find(
        (tool: any) => tool.definition.id === "terminal_execute",
      );
      const command = await execute.prepare(
        { command: "printf remote-command", description: "SSH regression" },
        context,
      );
      expect((await execute.execute(command.input, context)).output).toContain(
        "remote-command",
      );
      const fileManager = await require(
        localJoin(pluginRoot, "plugin-file-manager/dist/index.cjs"),
      ).activate(host);
      const fileView = await fileManager.ui[0].render(
        { locale: "zh-CN" },
        context,
      );
      expect(
        fileView.data.rootEntries.some(
          (entry: any) => entry.name === "plugin-created.txt",
        ),
      ).toBe(true);
      expect(fileView.data.openers).toEqual([]);
      await executeFile(
        "python3",
        [
          "-c",
          "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('create table items (label text)'); c.execute(\"insert into items values ('remote database')\"); c.commit(); c.close()",
          join(root, "test.db"),
        ],
        { cwd: root },
      );
      const database = await require(
        localJoin(pluginRoot, "plugin-database/dist/index.cjs"),
      ).activate({
        ...host,
        resourcePath: localJoin(pluginRoot, "plugin-database"),
      });
      const query = database.tools.find(
        (tool: any) => tool.definition.id === "database_read",
      );
      expect(
        (
          await query.execute(
            { path: "test.db", sql: "SELECT label FROM items" },
            context,
          )
        ).rows,
      ).toEqual([{ label: "remote database" }]);
      const serverPath = join(root, "lsp-server.cjs");
      await files.writeFile(
        serverPath,
        await readFile(localJoin(pluginRoot, "plugin-lsp/tests/server.cjs")),
      );
      const lsp = await require(
        localJoin(pluginRoot, "plugin-lsp/dist/index.cjs"),
      ).activate({
        ...host,
        config: {
          read: async () => ({
            values: {
              servers: JSON.stringify([
                {
                  id: "fixture",
                  command: "node",
                  args: [remotePath(serverPath).path],
                  languageId: "plaintext",
                  extensions: [".txt"],
                },
              ]),
            },
          }),
        },
      });
      expect(
        (
          await lsp.tools[0].execute(
            { action: "hover", path: "plugin-created.txt", line: 1, column: 1 },
            context,
          )
        ).result.contents,
      ).toBe("hover");
      await executeFile(
        "git",
        ["config", "user.email", "ssh-test@example.invalid"],
        { cwd: root },
      );
      await executeFile("git", ["config", "user.name", "SSH Test"], {
        cwd: root,
      });
      await executeFile("git", ["add", "plugin-created.txt"], { cwd: root });
      await executeFile("git", ["commit", "-qm", "SSH fixture"], { cwd: root });
      const allocator = gitTaskWorkspaceAllocator(
        "unused-local-root",
        () => root,
      );
      const task = {
        projectId: "project",
        owner: "worktree",
        taskId: "ssh-test",
        workbenchId: "workbench",
        checkout: "detached" as const,
      };
      const workspace = await allocator.allocate(task);
      expect(remotePath(workspace.path).profileId).toBe(profile.id);
      expect((await allocator.inspect!(task, workspace)).dirty).toBe(false);
      await allocator.release!(task, workspace);
    }
  }, 120000);
});
