import { afterEach, expect, test } from "vitest";
import { mkdtemp, rm, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute, resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { build } from "esbuild";
import { PluginRuntime } from "@yomni/plugin-host";
import {
  SshClient,
  SSH_CATALOG,
  SSH_MANAGEMENT,
  SSH_OPERATIONS,
  workspaceUri,
  REMOTE_WORKSPACE_READ,
  REMOTE_WORKSPACE_WRITE,
  REMOTE_WORKSPACE_PROCESS,
} from "@yomni/plugin-sdk/ssh";
import type { WorkspacePty } from "@yomni/plugin-sdk/workspace-transport";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import { sshServer } from "./server";
import { pluginCatalogFixture } from "./plugin-catalog-fixture";
import {
  SkillsClient,
  SKILL_CATALOG_CONTRACT,
  SKILL_INSTRUCTIONS_CONTRACT,
  SKILL_MANAGEMENT_CONTRACT,
} from "@yomni/plugin-sdk/skills";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

test("actual CJS plugin shares its explicit SDK workspace binding and uses real SSH files and processes", async () => {
  const web = createServer((req, res) => res.end("remote browser " + req.url));
  web.listen(0, "127.0.0.1");
  await once(web, "listening");
  cleanup.push(() => new Promise<void>((resolve) => {
    web.close(resolve);
    web.closeAllConnections();
  }));
  const webPort = (web.address() as AddressInfo).port;
  const server = await sshServer(webPort);
  cleanup.push(server.close);
  server.files.set(
    "/workspace/.agents/skills/wire-skill/SKILL.md",
    Buffer.from(
      "---\nname: Wire Skill\ndescription: SSH protocol skill test\n---\nRead the remote companion.\n",
    ),
  );
  server.files.set(
    "/workspace/.agents/skills/wire-skill/companion.txt",
    Buffer.from("remote companion"),
  );
  server.files.set("/workspace/sub/entry.txt", Buffer.from("subdirectory"));
  const root = await mkdtemp(join(tmpdir(), "yomni-ssh-cjs-"));
  cleanup.push(async () => {
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw Error("Unexpected SSH test directory");
    await rm(root, { recursive: true, force: true });
  });
  const enabled = new Set([
      "yomni.ssh",
      "yomni.skills",
      "example.consumer",
      "example.process",
      "example.ui",
      pluginCatalogFixture.manifest.id,
    ]),
    runtime = new PluginRuntime(
      [],
      (id) => enabled.has(id),
      async (id) => join(root, id),
    );
  cleanup.push(() => runtime.close());
  runtime.add(await builtSource("ssh"));
  runtime.add(pluginCatalogFixture);
  runtime.add(await builtSource("skills"));
  const output = join(root, "consumer.cjs");
  const result = await build({
    stdin: {
      contents: `
    import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
    import { readFile, writeFile, open, stat } from "@yomni/plugin-sdk/workspace-fs";
    import { execFile } from "@yomni/plugin-sdk/workspace-process";
    import { remoteTransport } from "@yomni/plugin-sdk/workspace-transport";
    import { promisify } from "node:util";
    export async function activate(host) {
      workspaceServices(host);
      return { services: { [host.pluginId + ".operations"]: { contract: host.pluginId + ".operations", apiVersion: 1, transport: "reference", methods: {
        permissions: { call: async () => [...host.grantedPermissions] },
        directory: { call: async ({root,input}) => remoteTransport().directory(root,input) },
        pty: { call: async ({cwd}) => remoteTransport().pty(cwd, 80, 24) },
        browserPort: { call: async ({cwd,port}, context) => {
          const pty = await remoteTransport().pty(cwd, 80, 24);
          try { return await pty.forwardLoopback({host:"localhost",port}, context.signal); }
          finally { pty.kill(); }
        } },
        read: { call: async ({path}) => readFile(path,"utf8") },
        write: { call: async ({path,body}) => { await writeFile(path,body); const file=await open(path,"r"); try { return { body:await file.readFile("utf8"),regular:(await stat(path)).isFile() }; } finally { await file.close(); } } },
        exec: { call: async ({cwd}) => promisify(execFile)("printf",["hello"],{cwd}) },
        connected: { call: async ({id}) => remoteTransport().connected?.(id) },
      } } } };
    }`,
      resolveDir: resolve("../.."),
      sourcefile: "consumer.ts",
      loader: "ts",
    },
    outfile: output,
    platform: "node",
    format: "cjs",
    bundle: true,
    packages: "bundle",
    metafile: true,
    logLevel: "silent",
  });
  expect(
    Object.keys(result.metafile!.inputs).filter((path) =>
      path.endsWith("internal/workspace-transport.cjs"),
    ),
  ).toHaveLength(1);
  const require = createRequire(join(root, "fixture.cjs"));
  const processOutput = join(root, "process-consumer.cjs");
  await copyFile(output, processOutput);
  runtime.add({
    manifest: {
      id: "example.consumer",
      name: "Workspace consumer",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.fs.read", "yomni.fs.write", "yomni.process.spawn"],
      declarations: {},
      provides: {
        "example.consumer.operations": {
          contract: "example.consumer.operations",
          apiVersion: 1,
          transport: "reference",
        },
      },
      consumes: {
        remoteWorkspaceRead: {
          ...REMOTE_WORKSPACE_READ,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
        remoteWorkspaceWrite: {
          ...REMOTE_WORKSPACE_WRITE,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
        remoteWorkspaceProcess: {
          ...REMOTE_WORKSPACE_PROCESS,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    },
    load: async () => require(output),
  });
  runtime.add({
    manifest: {
      id: "example.process",
      name: "Process-only consumer",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.process.spawn"],
      declarations: {},
      provides: {
        "example.process.operations": {
          contract: "example.process.operations",
          apiVersion: 1,
          transport: "reference",
        },
      },
      consumes: {
        remoteWorkspaceProcess: {
          ...REMOTE_WORKSPACE_PROCESS,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    },
    load: async () => require(processOutput),
  });
  runtime.add({
    manifest: {
      id: "example.ui",
      name: "SSH UI",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: [
        "yomni.ssh.read",
        "yomni.ssh.manage",
        "yomni.ssh.connect",
        "yomni.skills.read",
        "yomni.skills.manage",
        "yomni.storage.read",
        "yomni.storage.write",
        "yomni.fs.read",
        "yomni.fs.write",
      ],
      declarations: {},
      consumes: {
        skillCatalog: { ...SKILL_CATALOG_CONTRACT, autoBind: true },
        skillInstructions: { ...SKILL_INSTRUCTIONS_CONTRACT, autoBind: true },
        skillManagement: { ...SKILL_MANAGEMENT_CONTRACT, autoBind: true },
        catalog: { ...SSH_CATALOG, autoBind: true },
        management: { ...SSH_MANAGEMENT, autoBind: true },
        operations: { ...SSH_OPERATIONS, autoBind: true },
        processWorkspace: {
          contract: "example.process.operations",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
        workspace: {
          contract: "example.consumer.operations",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
      },
    },
    load: async () => ({ activate: async () => ({}) }),
  });
  await runtime.reconcile(enabled);
  expect(
    runtime
      .list()
      .filter((entry) => entry.state !== "active")
      .map((entry) => entry.error),
  ).toEqual([]);
  const client = new SshClient({
    catalog: runtime.serviceHandle("example.ui", "catalog")!,
    management: runtime.serviceHandle("example.ui", "management")!,
    operations: runtime.serviceHandle("example.ui", "operations")!,
  });
  const profile = await client.save({
    name: "Local SSH",
    host: "127.0.0.1",
    port: server.port,
    username: "developer",
    authMethod: "password",
  });
  const lifetime = new AbortController(),
    requests = client.trustRequests(lifetime.signal);
  const trust = (async () => {
    for await (const request of requests) {
      expect(request.fingerprint).toMatch(/^SHA256:/);
      await client.trust(request.id, true);
    }
  })();
  void trust.catch(() => {});
  cleanup.push(async () => {
    lifetime.abort();
    await requests.return?.();
    await trust.catch(() => {});
  });
  await client.connect(profile.id, "test");
  const workspace = runtime.serviceHandle("example.ui", "workspace")!,
    path = workspaceUri(profile.id, "/workspace/report.txt");
  expect(await workspace.call("read", { path })).toBe("original");
  expect(await workspace.call("write", { path, body: "updated" })).toEqual({
    body: "updated",
    regular: true,
  });
  expect(server.files.get("/workspace/report.txt")?.toString()).toBe("updated");
  expect(
    await workspace.call("exec", {
      cwd: workspaceUri(profile.id, "/workspace"),
    }),
  ).toMatchObject({ stdout: "remote-output\n" });
  expect(server.commands.some((command) => command.includes("printf"))).toBe(
    true,
  );
  const processOnly = runtime.serviceHandle("example.ui", "processWorkspace");
  expect(await processOnly.call("permissions", {})).toEqual([
    "yomni.process.spawn",
  ]);
  expect(
    await processOnly.call("directory", {
      root: workspaceUri(profile.id, "/workspace"),
      input: "sub",
    }),
  ).toBe(workspaceUri(profile.id, "/workspace/sub"));
  await expect
    .poll(() => workspace.call("connected", { id: profile.id }))
    .toBe(true);
  const skills = new SkillsClient({
    catalog: runtime.serviceHandle("example.ui", "skillCatalog")!,
    instructions: runtime.serviceHandle("example.ui", "skillInstructions")!,
    management: runtime.serviceHandle("example.ui", "skillManagement")!,
  });
  await skills.addRoot(workspaceUri(profile.id, "/workspace/.agents/skills"));
  const discovered = (await skills.list()).find(
    (item) => item.description === "SSH protocol skill test",
  );
  expect(discovered).toBeDefined();
  expect(await skills.read(discovered!.id)).toContain(
    "Read the remote companion.",
  );
  expect((await skills.resource(discovered!.id, "companion.txt")).content).toBe(
    "remote companion",
  );
  const openPty = async (profileId: string) => {
    const pty = await processOnly.call("pty", { cwd: workspaceUri(profileId, "/workspace") }) as WorkspacePty;
    cleanup.push(async () => pty.kill());
    return pty;
  };
  const firstPty = await openPty(profile.id);
  const secondPty = await openPty(profile.id);
  const originalConnection = firstPty.remoteConnection!();
  expect(originalConnection).toBeDefined();
  expect(secondPty.remoteConnection!()).toBe(originalConnection);

  const otherProfile = await client.save({
    name: "Second local SSH profile",
    host: "127.0.0.1",
    port: server.port,
    username: "developer",
    authMethod: "password",
  });
  await client.connect(otherProfile.id, "test");
  const independentPty = await openPty(otherProfile.id);
  const independentConnection = independentPty.remoteConnection!();
  expect(independentConnection).toBeDefined();
  expect(independentConnection).not.toBe(originalConnection);

  const forwardedPort = await processOnly.call("browserPort", {
    cwd: workspaceUri(profile.id, "/workspace"), port: webPort,
  });
  const browse = () => fetch(`http://127.0.0.1:${forwardedPort}/docs?q=fixture`, {
    signal: AbortSignal.timeout(3000),
  });
  expect(await (await browse()).text()).toBe("remote browser /docs?q=fixture");
  await client.disconnect(profile.id);
  await expect(browse()).rejects.toThrow();
  expect(await workspace.call("connected", { id: profile.id })).toBe(false);
  expect(firstPty.remoteConnection!()).toBeUndefined();
  expect(secondPty.remoteConnection!()).toBeUndefined();
  expect(independentPty.remoteConnection!()).toBe(independentConnection);

  await client.connect(profile.id, "test");
  const reconnectedPty = await openPty(profile.id);
  const reconnected = reconnectedPty.remoteConnection!();
  expect(reconnected).toBeDefined();
  expect(reconnected).not.toBe(originalConnection);
  expect(firstPty.remoteConnection!()).toBeUndefined();
  expect(secondPty.remoteConnection!()).toBeUndefined();
  lifetime.abort();
  await requests.return?.();
  await trust.catch(() => {});
});
