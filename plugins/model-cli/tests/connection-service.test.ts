import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { installRemoteWorkspaceTransport } from "@yomni/plugin-sdk/workspace-transport";
import type { ConnectionAdapter } from "../src/adapter";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import { CodexAdapter } from "../src/adapters/codex-adapter";
import { ClaudeAdapter } from "../src/adapters/claude-adapter";
import type { AgentRpc } from "../src/transport/stdio-rpc";

it("rolls back only the unsent checkpoint in its workspace, keeping newer and acknowledged turns", async () => {
  const root = await mkdtemp(join(tmpdir(), "cli-checkpoint-"));
  try {
    const store = new ConnectionStore(root);
    const previous = { threadId: "original", lastMessageId: "old" };
    const pending = { threadId: "fresh", lastMessageId: "new", runId: "1", pending: true };
    const target = { shared: false as const, workspace: "remote" };
    const rollback = () => store.restoreUnsent("cli", "chat", target, pending, previous);
    await store.saveBinding("cli", "chat", pending);
    await store.saveBinding("cli", "chat", pending, "remote");
    await rollback();
    expect(await store.loadBinding("cli", "chat", "remote")).toEqual(previous);
    expect(await store.loadBinding("cli", "chat")).toEqual(pending);
    for (const next of [{ ...pending, runId: "2" }, { ...pending, pendingTurnId: "accepted" }]) {
      await Promise.all([store.saveBinding("cli", "chat", next, "remote"), rollback()]);
      expect(await store.loadBinding("cli", "chat", "remote")).toEqual(next);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("separates CLI account ownership, persists model capabilities and isolates managed homes", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-connections-unit-"));
  const homes: (string | undefined)[] = [];
  const methods: string[] = [];
  const adapter = {
    id: "codex",
    connect: async (_: unknown, home?: string): Promise<AgentRpc> => {
      homes.push(home);
      return {
        request: async <T>(method: string) => {
          methods.push(method);
          if (method === "account/read")
            return {
              account: { type: "chatgpt", email: "fixture@example.test" },
              requiresOpenaiAuth: true,
            } as T;
          if (method === "config/read") return { config: { model_reasoning_effort: "high" } } as T;
          if (method === "model/list")
            return {
              data: [
                {
                  model: "fixture",
                  displayName: "Fixture",
                  serviceTiers: [{ id: "priority", name: "Fast" }],
                  defaultReasoningEffort: "low",
                  supportedReasoningEfforts: [
                    { reasoningEffort: "low" },
                    { reasoningEffort: "high" },
                  ],
                },
              ],
              nextCursor: null,
            } as T;
          return {} as T;
        },
        notify() {},
        reply() {},
        reject() {},
        subscribe: () => () => {},
        close() {},
      };
    },
  };
  try {
    const store = new ConnectionStore(root);
    const service = new ConnectionService(store, async () => {}, [
      new CodexAdapter(root, async () => {}, adapter.connect),
    ]);
    const cli = await store.save({
      name: "Local",
      adapterId: "codex",
      executable: "codex",
      authentication: "cli",
      models: ["fixture"],
      enabled: true,
    });
    await service.inspect(cli.id);
    expect(homes[0]).toBeUndefined();
    await expect(service.logout(cli.id)).rejects.toThrow("externally");
    expect(methods).not.toContain("account/logout");
    const managed = await store.save({
      ...cli,
      id: undefined,
      name: "Managed",
      authentication: "isolated-cli",
    });
    await service.inspect(managed.id);
    expect(homes[1]).toBe(join(root, "cli-homes", managed.id));
    await service.logout(managed.id);
    expect(methods).toContain("account/logout");
    const reopened = new ConnectionService(
      new ConnectionStore(root),
      async () => {},
      [new CodexAdapter(root, async () => {}, adapter.connect)],
    );
    const profiles = await reopened.profiles();
    expect(profiles[0]?.modelConfigurations?.fixture?.reasoningEfforts).toEqual(
      ["low", "high"],
    );
    expect(profiles[0]?.modelConfigurations?.fixture?.cliReasoningOptions).toEqual([
      { id: "low", label: "low" },
      { id: "high", label: "high", isDefault: true },
    ]);
    expect(profiles[0]?.modelConfigurations?.fixture?.supportsFastMode).toBe(true);
    expect(JSON.stringify(profiles)).not.toContain("accessToken");
    await expect(
      store.save({ ...cli, authentication: "isolated-cli" }),
    ).rejects.toThrow("ownership");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("reads model options from the selected SSH workspace and leaves local options intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-ssh-model-options-"));
  const store = new ConnectionStore(root);
  const workspace = "ssh://fixture/home/qa/project";
  const requested = "provider-model";
  const inspected: Array<{ executable: string; workspace?: string }> = [];
  let missing = false;
  const remove = installRemoteWorkspaceTransport({
    spawn: (_shell, args, options) => {
      expect(options.cwd).toBe(workspace);
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      queueMicrotask(() => {
        child.stdout.end(args.includes("status") ? '{"loggedIn":true}' : "Claude Code");
        child.stderr.end();
        child.emit("close", missing ? 127 : 0);
      });
      return child as unknown as ChildProcess;
    },
    async file() { throw new Error("Unexpected remote file operation"); },
    async pty() { throw new Error("Unexpected remote terminal"); },
  });
  const adapter: ConnectionAdapter = {
    descriptor: new ClaudeAdapter().descriptor,
    async inspect(connection, cwd) {
      inspected.push({ executable: connection.executable, ...(cwd ? { workspace: cwd } : {}) });
      return {
        connected: true,
        models: [{
          id: "sonnet",
          name: requested,
          reasoningEfforts: [],
          reasoningOptions: [{ id: "high", label: "High" }],
        }],
        account: { state: "connected", label: "remote", managed: false },
      };
    },
    runtime() { throw new Error("Unexpected model execution"); },
  };
  try {
    const cli = await store.save({
      adapterId: "claude",
      name: "Claude",
      executable: "C:/desktop/claude.exe",
      authentication: "cli",
      models: [requested],
      enabled: true,
    });
    await store.saveMetadata(cli.id, {
      connected: true,
      models: [{ id: requested, name: requested, reasoningEfforts: [], reasoningOptions: [] }],
      account: { state: "connected", label: "local", managed: false },
    });
    const service = new ConnectionService(store, async () => {}, [adapter]);
    expect(await service.modelOptions(cli.id, requested, workspace)).toMatchObject({
      id: requested,
      reasoningOptions: [{ id: "high", label: "High" }],
    });
    expect(inspected).toEqual([{ executable: "claude", workspace }]);
    expect(await service.modelOptions(cli.id, requested)).toMatchObject({ reasoningOptions: [] });
    missing = true;
    await expect(service.modelOptions(cli.id, requested, workspace))
      .rejects.toThrow("SSH_CLAUDE_NOT_FOUND");
    expect(inspected).toHaveLength(1);
  } finally {
    remove();
    await rm(root, { recursive: true, force: true });
  }
});
