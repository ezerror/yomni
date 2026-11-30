import { mkdir, mkdtemp, open, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { expect, it, vi } from "vitest";
import { activate } from "../src/index";
import { remotePath, workspaceUri } from "@yomni/plugin-sdk/workspace-path";
import type { PluginContext, ServiceCallContext } from "@yomni/contracts/plugin";
import type { SkillView } from "@yomni/contracts/skills";
import manifest from "../yomni-manifest.json";

let guestHome: string;
vi.mock("node:os", async (load) => ({
  ...await load<typeof import("node:os")>(),
  homedir: () => guestHome,
}));

it("scopes SSH home skills to the live project or bound account and reads their resources without writes", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-ssh-skills-"));
  guestHome = join(root, "host");
  const a = join(root, "account-a"), b = join(root, "account-b");
  const file = async (directory: string, name: string, body: string) => {
    const path = join(directory, name);
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} fixture\n---\n${body}`);
    await writeFile(join(path, "note.txt"), `${body} attachment`);
  };
  const work = "00000000-0000-4000-8000-000000000001";
  const bound = "00000000-0000-4000-8000-000000000002";
  const ordinarySession = "00000000-0000-4000-8000-000000000003";
  const boundSession = "00000000-0000-4000-8000-000000000004";
  const controller = new AbortController();
  const dispose: (() => void | Promise<void>)[] = [];
  let account = "alice", connected = true, sessionWorkspace: string | undefined;
  let hold: { seen: () => void; release: Promise<void> } | undefined;
  const resource = (id: string) => ({ path: workspaceUri(id === bound ? "second" : "first", "/project"), id });
  const remoteOperations: string[] = [];
  const storagePath = join(root, "skills-owner");
  const host = {
    pluginId: "yomni.skills",
    storagePath,
    signal: controller.signal,
    grantedPermissions: new Set(manifest.permissions),
    withCallPolicy: (_: unknown, callback: () => unknown) => callback(),
    catalog: { list: () => [], async *changes() {} },
    lifetime: { signal: controller.signal, defer: (task: () => void | Promise<void>) => dispose.push(task), finalize() {} },
    services: {
      projects: { call: async (_: string, { id }: { id: string }) => ({ id, source: id === "remote" ? "ssh" : "local", resourceId: work }) },
      workflowQuery: {
        call: async (_: string, { args: [sessionId] }: { args: [string] }) => ({
          id: sessionId, projectId: "remote",
          ...(sessionId === boundSession || sessionWorkspace ? {
            workspaceBinding: { resourceId: sessionId === boundSession ? bound : sessionWorkspace },
          } : {}),
        }),
      },
      workspaceResources: { call: async (method: string) => {
        expect(method).toBe("list");
        return [resource(work), resource(bound)];
      } },
      sshCatalog: { call: async () => [
        { id: "first", host: "ssh.fixture", port: 22, username: account, status: connected ? "connected" : "disconnected" },
        { id: "second", host: "second.fixture", port: 22, username: "bob", status: "connected" },
      ] },
      remoteWorkspaceRead: {
        call: async (_: string, input: { operation: string; args: [string, unknown]; optional: boolean }) => {
          expect(input.optional).toBe(true);
          const [address, options] = input.args;
          const uri = remotePath(address);
          const owner = uri.profileId === "second" || account === "bob" ? b : a;
          const path = uri.path.startsWith("/~/") ? "/home/" + uri.path.slice(3) : uri.path;
          const location = join(owner, path.slice(1));
          remoteOperations.push(input.operation);
          if (hold && input.operation === "realpath" && uri.path.startsWith("/~/")) {
            const gate = hold;
            hold = undefined;
            gate.seen();
            await gate.release;
          }
          if (input.operation === "realpath") return workspaceUri(uri.profileId, "/" + relative(owner, await realpath(location)).replace(/\\/g, "/"));
          if (input.operation === "readdir") return readdir(location, { withFileTypes: true });
          if (input.operation === "stat" || input.operation === "lstat") return stat(location);
          if (input.operation === "open") {
            expect(options).toBe("r");
            return open(location, "r");
          }
          throw new Error(`Unexpected remote operation ${input.operation}`);
        },
      },
    },
  } as unknown as PluginContext;
  const callScope = (projectId?: string, sessionId?: string) => ({
    ...(projectId ? { projectId } : {}), ...(sessionId ? { sessionId } : {}),
    signal: controller.signal, caller: "skill-fixture",
    callerAuthority: { available: () => true, signal: controller.signal, grantedPermissions: [...manifest.permissions, "yomni.skills.read"] },
  }) as unknown as ServiceCallContext;
  try {
    await Promise.all([
      file(join(guestHome, ".agents", "skills"), "host-only", "HOST"),
      file(join(a, "home", ".agents", "skills"), "account", "ALICE"),
      file(join(b, "home", ".agents", "skills"), "account", "BOB"),
      file(join(a, "project", ".agents", "skills"), "preferred", "PROJECT AGENTS"),
      file(join(a, "project", ".yomni", "skills"), "preferred", "PROJECT YOMNI"),
      file(join(a, "home", ".agents", "skills"), "preferred", "HOME FALLBACK"),
      file(join(a, "home", ".agents", "skills"), "installed", "HOME INSTALL SHADOW"),
      file(join(a, "project", ".yomni", "skills", "installed"), "fixture", "EXPLICIT INSTALL"),
      mkdir(join(b, "project"), { recursive: true }),
      mkdir(storagePath, { recursive: true }),
    ]);
    await writeFile(join(storagePath, "catalog.json"), JSON.stringify({
      version: 1, roots: [], overrides: {}, installed: [{
        resource: work, id: "yomni.skills.local.installed", scope: { projectId: "remote" },
        file: workspaceUri("first", "/project/.yomni/skills/installed/fixture/SKILL.md"), invocationId: "installed",
      }],
    }));
    const product = await activate(host);
    const list = async (scope: ServiceCallContext, input = {}) => await product!.services!["yomni.skills.catalog"]!.methods.list!.call(input, scope) as SkillView[];
    const read = async (id: string, scope: ServiceCallContext) => product!.services!["yomni.skills.instructions"]!.methods.read!.call({ id }, scope);
    const visible = (rows: SkillView[]) => rows.filter((row) => row.enabled);
    const scope = callScope("remote", ordinarySession);
    expect(visible(await list(callScope())).map(({ invocationId }) => invocationId)).toEqual(["host-only"]);
    expect(await list(callScope("local"), { sshWorkspaceOnly: true })).toEqual([]);
    const catalog = visible(await list(scope, { sshWorkspaceOnly: true }));
    const accountSkill = catalog.find(({ invocationId }) => invocationId === "account")!;
    expect(await read(accountSkill.id, scope)).toBe("ALICE");
    expect(await read(catalog.find(({ invocationId }) => invocationId === "preferred")!.id, scope)).toBe("PROJECT YOMNI");
    expect(await read(catalog.find(({ invocationId }) => invocationId === "installed")!.id, scope)).toBe("EXPLICIT INSTALL");
    const contents = await product!.services!["yomni.skills.instructions"]!.methods.resource!.call({ id: accountSkill.id, path: "note.txt" }, scope);
    expect(contents).toMatchObject({ content: "ALICE attachment" });
    const prompt = await product!.services!["yomni.skills.agent-support.prompts"]!.methods.provide!.call({
      id: "yomni.skills.available", request: { projectId: "remote", sessionId: ordinarySession, runId: "fixture" },
    }, scope);
    expect(prompt).toContain(accountSkill.id);
    const secondScope = callScope("remote", boundSession);
    const other = visible(await list(secondScope)).find(({ invocationId }) => invocationId === "account")!;
    expect(await read(other.id, secondScope)).toBe("BOB");
    await expect(read(accountSkill.id, secondScope)).rejects.toThrow("unavailable");

    const readsBeforeDisconnect = remoteOperations.length;
    connected = false;
    expect(visible(await list(scope)).map(({ invocationId }) => invocationId)).toEqual(["host-only"]);
    await expect(read(accountSkill.id, scope)).rejects.toThrow("unavailable");
    expect(remoteOperations).toHaveLength(readsBeforeDisconnect);
    connected = true;
    let entered!: () => void, resume!: () => void;
    const pending = new Promise<void>((resolve) => { entered = resolve; });
    hold = { seen: entered, release: new Promise<void>((resolve) => { resume = resolve; }) };
    const stale = list(scope);
    await pending;
    account = "bob";
    resume();
    expect(visible(await stale).map(({ invocationId }) => invocationId)).toEqual(["host-only"]);
    const updated = visible(await list(scope)).find(({ invocationId }) => invocationId === "account")!;
    expect(updated.id).not.toBe(accountSkill.id);
    expect(await read(updated.id, scope)).toBe("BOB");
    await expect(read(accountSkill.id, scope)).rejects.toThrow("unavailable");
    const readingBeforeWorkspaceChanged = new Promise<void>((resolve) => { entered = resolve; });
    hold = { seen: entered, release: new Promise<void>((resolve) => { resume = resolve; }) };
    const oldBinding = list(scope);
    await readingBeforeWorkspaceChanged;
    sessionWorkspace = bound;
    resume();
    expect(visible(await oldBinding).map(({ invocationId }) => invocationId)).toEqual(["host-only"]);
    sessionWorkspace = undefined;
    await rm(join(b, "home", ".agents", "skills"), { recursive: true, force: true });
    expect(visible(await list(scope)).map(({ invocationId }) => invocationId)).toEqual(["host-only"]);
    expect(remoteOperations).toEqual(expect.arrayContaining(["realpath", "readdir", "open"]));
  } finally {
    controller.abort();
    for (const finalize of dispose.reverse()) await finalize();
    await rm(root, { recursive: true, force: true });
  }
});
