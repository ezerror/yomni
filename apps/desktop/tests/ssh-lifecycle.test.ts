import { ExecutionResources } from "../src/main/services/execution-resources";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client, ClientChannel } from "ssh2";
import { openChannel } from "../src/main/ssh/ssh-operation";
import { SshService } from "../src/main/ssh/ssh-service";
import { withOptionalRemoteOperations } from "../src/main/infrastructure/optional-remote-operations";
import { PluginService } from "../src/main/plugins/plugin-service";
import { ToolRegistry } from "@anypal/agent-host";
import type { PluginSource } from "@anypal/plugin-host";

const state = vi.hoisted(() => ({ clients: [] as any[] }));
vi.mock("ssh2", () => ({
  default: {
    Client: class extends EventEmitter {
      config: any;
      exec = vi.fn();
      forwardOut = vi.fn(
        (
          _src: string,
          _port: number,
          _host: string,
          _targetPort: number,
          done: Function,
        ) => done(undefined, channel()),
      );
      end = vi.fn(() => this.emit("close"));
      connect(config: any) {
        this.config = config;
        state.clients.push(this);
      }
    },
  },
}));
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  state.clients.length = 0;
  vi.useRealTimers();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "ssh-lifecycle-"));
  cleanups.push(() => rm(root, { force: true, recursive: true }));
  const service = new SshService(
    join(root, "profiles.json"),
    {
      encrypt: (value) => value,
      decrypt: (value) => value,
    },
    async () => true,
  );
  cleanups.push(() => service.dispose());
  await service.initialize();
  const profile = await service.save({
    name: "test",
    host: "test",
    port: 22,
    username: "me",
    authMethod: "password",
    secret: "test",
  });
  return { service, id: profile.id, root };
}
async function clientStarted() {
  await vi.waitFor(() => expect(state.clients.length).toBeGreaterThan(0));
  return state.clients.at(-1)!;
}
function channel() {
  return Object.assign(new PassThrough(), {
    stderr: new PassThrough(),
    signal: vi.fn(),
    close: vi.fn(),
  }) as unknown as ClientChannel;
}
describe("SSH lifecycle adapted from Snow", () => {
  it("defers persisted remote skill imports at startup without dropping the import or logging a plugin failure", async () => {
    const { id, root } = await fixture();
    const file = join(root, "plugin-prefs.json");
    const record = {
      id: "skill.remote",
      kind: "skill",
      directory: `ssh://${id}/project/SKILL.md`,
      manifest: JSON.stringify({
        declarations: {},
        apiVersion: 1,
        id: "skill.remote",
        name: "Remote",
        version: "1.0.0",
        kind: "skill",
        main: "SKILL.md",
        permissions: [],
      }),
    };
    await writeFile(file, JSON.stringify({ installed: [record] }));
    const plugins = new PluginService(
      file,
      join(root, "plugin-data"),
      new ToolRegistry(),
    );
    cleanups.push(() => plugins.close());
    await plugins.initialize();
    expect(plugins.list("p").errors).toEqual([]);
    expect(JSON.parse(await readFile(file, "utf8")).installed).toEqual([
      record,
    ]);
    expect(state.clients).toHaveLength(0);
  });
  it("keeps local prompt and context providers after remote material fails, without any SSH login", async () => {
    const { service: ssh, id, root } = await fixture();
    const workspacePath = `ssh://${id}/project`;
    const source: PluginSource = {
      manifest: {
        declarations: {},
        apiVersion: 1,
        id: "test.context",
        name: "Context",
        version: "1.0.0",
        main: "index.cjs",
        permissions: [],
        contributions: ["contextProviders"],
        promptSections: [
          {
            id: "remote-policy",
            mode: "dynamic",
            description: "Remote policy",
          },
          { id: "local-policy", mode: "dynamic", description: "Local policy" },
        ],
      },
      load: async () => ({
        activate: async () => ({
          promptSections: [
            {
              id: "remote-policy",
              provide: async () => {
                await ssh.file("stat", [workspacePath]);
                return undefined;
              },
            },
            {
              id: "local-policy",
              provide: async () => "Local guidance",
            },
          ],
          contextProviders: [
            {
              provide: async () => {
                await ssh.pty(workspacePath, 80, 24);
                return [];
              },
            },
            {
              provide: async () => [
                { id: "local-memory", text: "Local memory" },
              ],
            },
          ],
        }),
      }),
    };
    const plugins = new PluginService(
      join(root, "plugin-prefs.json"),
      join(root, "plugin-data"),
      new ToolRegistry(),
      [source],
      {
        workspaces: new ExecutionResources(() => [
          { id: "p", path: workspacePath },
        ]),
      },
    );
    cleanups.push(() => plugins.close());
    await plugins.initialize();
    await plugins.setEnabled(source.manifest.id, true);
    const context = {
      projectId: "p",
      sessionId: "s",
      runId: "r",
      workspacePath,
      signal: new AbortController().signal,
    };
    const sections = await plugins.collectPromptSections(context);
    expect(sections.map((section) => section.id)).toContain("local-policy");
    expect(
      await plugins.collectContext({
        ...context,
        query: "hello",
        maxChars: 100,
      }),
    ).toMatchObject([{ id: "local-memory", text: "Local memory" }]);
    expect(state.clients).toHaveLength(0);
    expect(ssh.list()[0]?.status).toBe("disconnected");
  });
  it("skips optional files and processes while offline without starting or changing SSH login", async () => {
    const { service, id } = await fixture();
    const uri = `ssh://${id}/project`;
    const before = service.list();
    await withOptionalRemoteOperations(async () => {
      await expect(service.file("stat", [uri])).rejects.toMatchObject({
        code: "SSH_WORKSPACE_OFFLINE",
      });
      await expect(service.pty(uri, 80, 24)).rejects.toMatchObject({
        code: "SSH_WORKSPACE_OFFLINE",
      });
      const child = service.spawn("pwd", [], { cwd: uri });
      const error = await new Promise<Error>((resolve) =>
        child.once("error", resolve),
      );
      expect(error).toMatchObject({ code: "SSH_WORKSPACE_OFFLINE" });
    });
    expect(state.clients).toHaveLength(0);
    expect(service.list()).toEqual(before);
  });
  it("does not let optional discovery await a pending login or prevent an explicit terminal from connecting", async () => {
    const { service, id } = await fixture();
    const uri = `ssh://${id}/project`;
    const terminal = service.pty(uri, 80, 24);
    const client = await clientStarted();
    await expect(
      withOptionalRemoteOperations(() => service.file("stat", [uri])),
    ).rejects.toMatchObject({ code: "SSH_WORKSPACE_OFFLINE" });
    client.exec.mockImplementation(
      (_command: string, _options: unknown, done: Function) =>
        done(undefined, channel()),
    );
    client.emit("ready");
    const pty = await terminal;
    expect(service.connected(id)).toBe(true);
    expect(state.clients).toHaveLength(1);
    const optionalPty = await withOptionalRemoteOperations(() =>
      service.pty(uri, 80, 24),
    );
    expect(client.exec).toHaveBeenCalledTimes(2);
    pty.kill();
    optionalPty.kill();
  });
  it("reconnects a lost transport with backoff, but never retries a manual disconnect", async () => {
    const { service, id } = await fixture();
    const first = service.connect(id);
    const client = await clientStarted();
    client.emit("ready");
    await first;
    vi.useFakeTimers();
    client.emit("close");
    expect(service.list()[0]?.status).toBe("reconnecting");
    await expect(
      service.file("stat", [`ssh://${id}/project`]),
    ).rejects.toMatchObject({ code: "SSH_RECONNECTING" });
    await vi.advanceTimersByTimeAsync(1201);
    expect(state.clients).toHaveLength(2);
    state.clients[1].emit("ready");
    await vi.advanceTimersByTimeAsync(0);
    expect(service.connected(id)).toBe(true);
    service.disconnect(id);
    await vi.advanceTimersByTimeAsync(60000);
    expect(state.clients).toHaveLength(2);
    expect(service.connected(id)).toBe(false);
  });
  it("uses independent jump credentials and releases both transports", async () => {
    const { service, id: jumpId } = await fixture();
    const target = await service.save({
      name: "target",
      host: "private",
      port: 22,
      username: "target",
      authMethod: "password",
      secret: "target-secret",
      jumpProfileId: jumpId,
    });
    const pending = service.connect(target.id);
    const jump = await clientStarted();
    expect(jump.config.password).toBe("test");
    jump.emit("ready");
    await vi.waitFor(() => expect(state.clients).toHaveLength(2));
    const destination = state.clients[1];
    expect(destination.config.password).toBe("target-secret");
    expect(destination.config.sock).toBeDefined();
    destination.emit("ready");
    await pending;
    expect(JSON.stringify(service.list())).not.toContain("target-secret");
    await expect(service.remove(jumpId)).rejects.toThrow("跳板");
    service.disconnect(target.id);
    expect(jump.end).toHaveBeenCalled();
    expect(destination.end).toHaveBeenCalled();
  });
  it("rejects a transport close before authentication instead of hanging", async () => {
    const { service, id } = await fixture();
    const pending = service.connect(id);
    const rejection = expect(pending).rejects.toMatchObject({
      code: "SSH_CONNECTION_CLOSED",
    });
    (await clientStarted()).emit("close");
    await rejection;
    expect(service.list()[0]?.status).toBe("error");
  });
  it("cancels a pending handshake and never resurrects it after disconnect", async () => {
    const { service, id } = await fixture();
    const pending = service.connect(id);
    const rejection = expect(pending).rejects.toMatchObject({
      code: "SSH_OPERATION_CANCELLED",
    });
    const client = await clientStarted();
    service.disconnect(id);
    await rejection;
    client.emit("ready");
    expect(service.connected(id)).toBe(false);
    await expect(
      service.file("stat", [`ssh://${id}/project`]),
    ).rejects.toMatchObject({ code: "SSH_DISCONNECTED" });
  });
  it("closes a channel arriving after cancellation and removes connection listeners", async () => {
    const client = new EventEmitter() as Client;
    const controller = new AbortController();
    let reply!: (error: Error | undefined, channel: ClientChannel) => void;
    const pending = openChannel(
      client,
      (done) => {
        reply = done;
      },
      controller.signal,
    );
    const rejection = expect(pending).rejects.toMatchObject({
      code: "SSH_OPERATION_CANCELLED",
      sideEffect: "possible",
    });
    controller.abort();
    await rejection;
    const late = channel();
    reply(undefined, late);
    expect(late.close).toHaveBeenCalledOnce();
    expect(late.signal).toHaveBeenCalledWith("TERM");
    expect(client.listenerCount("close")).toBe(0);
    expect(client.listenerCount("error")).toBe(0);
  });
  it("bounds pending exec callbacks even when the server never replies", async () => {
    vi.useFakeTimers();
    const pending = openChannel(
      new EventEmitter() as Client,
      () => {},
      undefined,
      100,
    );
    const rejection = expect(pending).rejects.toMatchObject({
      code: "SSH_CHANNEL_TIMED_OUT",
    });
    await vi.advanceTimersByTimeAsync(100);
    await rejection;
  });
  it("does not establish a connection for a command cancelled before spawn", async () => {
    const { service, id } = await fixture();
    const controller = new AbortController();
    controller.abort();
    const child = service.spawn("touch", ["should-not-exist"], {
      cwd: `ssh://${id}/project`,
      signal: controller.signal,
    });
    await new Promise<void>((resolve) => child.once("close", () => resolve()));
    expect(state.clients).toHaveLength(0);
    expect(child.killed).toBe(true);
  });
});
