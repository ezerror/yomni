import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CliAgentLaunchService } from "../src/agent-launch";
import { ConnectionStore } from "../src/connection-store";
import { ConnectionService } from "../src/connection-service";
import { inheritedCodexSessionKeys } from "../src/adapters/codex-launch-environment";

const customId = "custom:8ddd9cd0-63be-4c3a-896d-07d8232d3086";
const project = "workspace-a";
const nativeMxcArgs = process.platform === "win32" ? ["-c", "features.prefer_mxc=true"] : [];

describe("agent launch preferences", () => {
  let root: string;
  let connections: ConnectionService;
  let launcher: CliAgentLaunchService;
  const scope = { projectId: project, authorizeTerminal: () => undefined };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "yomni-cli-launch-"));
    connections = new ConnectionService(
      new ConnectionStore(root),
      async () => {},
    );
    launcher = new CliAgentLaunchService(connections);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    connections.close();
    await rm(root, { recursive: true, force: true });
  });

  it("reuses discovery for display only and rescans on refresh", async () => {
    const probe = vi.spyOn(connections, "findAgentExecutable").mockReturnValue(undefined);
    await launcher.catalog(true);
    expect(probe).toHaveBeenCalled();
    probe.mockClear();
    await launcher.catalog(true);
    expect(probe).not.toHaveBeenCalled();
    await launcher.catalog();
    expect(probe).toHaveBeenCalled();
  });

  it("shares a pending scan across display requests, never across a forced refresh", async () => {
    const scan = vi.spyOn(connections, "catalogProbe");
    const [first, second] = await Promise.all([launcher.catalog(true), launcher.catalog(true)]);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(first.agents).toEqual(second.agents);
    await launcher.catalog();
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it("reads one inventory for concurrent harness labels but rechecks launch and changes", async () => {
    const preferences = vi.spyOn(connections.store, "agentLaunchPreferences");
    const probe = vi.spyOn(connections, "findAgentExecutable")
      .mockImplementation(command => (command === "codex" || command === "pi") ? command : undefined);
    expect(await Promise.all([
      launcher.displayExecutable("codex"),
      launcher.displayExecutable("claude"),
      launcher.displayExecutable("pi", true),
    ])).toEqual(["codex", undefined, "pi"]);
    expect(preferences).toHaveBeenCalledTimes(1);

    probe.mockReturnValue(undefined);
    expect(await launcher.displayExecutable("codex")).toBe("codex");
    expect(await launcher.harnessExecutable("codex")).toBeUndefined();
    expect(await launcher.displayExecutable("pi", true)).toBe("pi");
    await launcher.catalog();
    expect(await launcher.displayExecutable("codex")).toBeUndefined();
    expect(await launcher.displayExecutable("pi", true)).toBeUndefined();
  });

  it("never advertises a disabled managed terminal after its settings change", async () => {
    vi.spyOn(connections, "findAgentExecutable").mockReturnValue(process.execPath);
    const { preferences } = await launcher.catalog(true);
    expect(await launcher.displayExecutable("pi", true)).toBe(process.execPath);
    await launcher.save({ ...preferences, overrides: { pi: { enabled: false } } });
    expect(await launcher.displayExecutable("pi", true)).toBeUndefined();
  });

  it("advertises the shared Pi chat harness without treating it as a native CLI connection", async () => {
    const { agents } = await launcher.catalog();
    expect(agents.find(({ id }) => id === "pi")).toMatchObject({
      chatHarnessId: "yomni.pi-agent.runtime",
      surfaces: ["chat", "terminal"],
      chatReady: false,
    });
  });

  it("persists a default and retains agent overrides across global changes", async () => {
    const { preferences } = await launcher.catalog();
    const saved = await launcher.save({
      ...preferences,
      defaultAgentId: "codex",
      approvalMode: "smart",
      overrides: {
        codex: {
          surface: "terminal",
          executable: process.execPath,
          approvalMode: "ask",
        },
      },
    });
    expect(saved.effectiveDefaultAgentId).toBe("codex");
    expect(saved.agents.find(({ id }) => id === "codex")).toMatchObject({
      installed: true,
      terminalReady: true,
      chatReady: false,
      surface: "terminal",
      approvalMode: "ask",
      approvalModes: ["own", "ask", "smart", "full"],
    });
    const launch = await launcher.resolve({ agentId: "codex" }, scope);
    if (launch.surface !== "terminal")
      throw new Error("Expected terminal mode");
    const expected = [
      "-c",
      'sandbox_mode="workspace-write"',
      "-c",
      'approval_policy="on-request"',
      "-c",
      'approvals_reviewer="user"',
      ...nativeMxcArgs,
    ];
    expect(
      saved.agents.find(({ id }) => id === "codex")?.terminalLaunchArgs,
    ).toEqual(expected);
    await expect(
      launcher.redeem(launch.ticket, project),
    ).resolves.toMatchObject({ args: expected });
    await launcher.save({
      ...saved.preferences,
      defaultSurface: "terminal",
      approvalMode: "full",
    });
    await expect(
      launcher.save({ ...saved.preferences, defaultSurface: "chat" }),
    ).rejects.toThrow(/have changed/);
    const restarted = await new CliAgentLaunchService(connections).catalog();
    expect(restarted.preferences.overrides.codex).toMatchObject({
      surface: "terminal",
      approvalMode: "ask",
    });
    const disabled = await launcher.save({
      ...restarted.preferences,
      overrides: {
        codex: { ...restarted.preferences.overrides.codex, enabled: false },
      },
    });
    expect(disabled.preferences.defaultAgentId).toBeNull();
    await expect(launcher.resolve({ agentId: "codex" }, scope)).rejects.toThrow(
      /unavailable/,
    );
  });

  it("separates a Codex terminal from the parent session and opts into Windows compatibility only when selected", async () => {
    vi.stubEnv("CODEX_WINDOWS_REGISTERED_CORE", "1");
    vi.stubEnv("CODEX_THREAD_ID", "another-session");
    const { preferences } = await launcher.catalog();
    const saved = await launcher.save({
      ...preferences,
      defaultSurface: "terminal",
      approvalMode: "ask",
      overrides: {
        codex: {
          executable: process.execPath,
          windowsSandbox: "unelevated",
          args: ["--", "initial prompt"],
        },
      },
    });
    const codex = saved.agents.find(({ id }) => id === "codex")!;
    const expected = [
      "-c",
      'sandbox_mode="workspace-write"',
      "-c",
      'approval_policy="on-request"',
      "-c",
      'approvals_reviewer="user"',
      ...(process.platform === "win32"
        ? ["-c", "features.prefer_mxc=false", "-c", 'windows.sandbox="unelevated"']
        : []),
      "--",
      "initial prompt",
    ];
    expect(codex.terminalLaunchArgs).toEqual(expected);
    expect(Boolean(codex.windowsSandboxConfigurable)).toBe(
      process.platform === "win32",
    );
    const launch = await launcher.resolve({ agentId: "codex" }, scope);
    if (launch.surface !== "terminal")
      throw new Error("Expected terminal mode");
    await expect(
      launcher.redeem(launch.ticket, project),
    ).resolves.toMatchObject({
      args: expected,
      env: { CODEX_WINDOWS_REGISTERED_CORE: null, CODEX_THREAD_ID: null },
    });
    expect(
      inheritedCodexSessionKeys(
        {
          codex_windows_registered_core: "1",
          CODEX_HOME: "account",
          Path: "tools",
        },
        "win32",
      ),
    ).toEqual(["codex_windows_registered_core"]);
  });

  it("uses an enabled Chat connection and shares the Codex approval mode with Terminal", async () => {
    const connection = await connections.save({
      adapterId: "codex",
      authentication: "cli",
      enabled: true,
      executable: process.execPath,
      models: ["fixture-model"],
      name: "Chat test",
    });
    const { preferences } = await launcher.catalog();
    await launcher.save({
      ...preferences,
      defaultSurface: "terminal",
      approvalMode: "smart",
      overrides: { codex: { executable: process.execPath } },
    });
    const authorizeTerminal = vi.fn(() => {
      throw new Error("missing spawn permission");
    });
    await expect(
      launcher.resolve(
        { agentId: "codex", surface: "chat" },
        { ...scope, authorizeTerminal },
      ),
    ).resolves.toMatchObject({
      surface: "chat",
      approvalMode: "smart",
      selection: { profileId: connection.id, model: "fixture-model" },
    });
    expect(authorizeTerminal).not.toHaveBeenCalled();
    await expect(
      launcher.resolve({ agentId: "codex" }, { ...scope, authorizeTerminal }),
    ).rejects.toThrow(/spawn permission/);
    const terminal = await launcher.resolve({ agentId: "codex" }, scope);
    expect(terminal).toHaveProperty("approvalMode", "smart");
    if (terminal.surface !== "terminal")
      throw new Error("Expected terminal mode");
    await expect(
      launcher.redeem(terminal.ticket, project),
    ).resolves.toMatchObject({ args: [
      "-c", 'sandbox_mode="workspace-write"',
      "-c", 'approval_policy="on-request"',
      "-c", 'approvals_reviewer="user"',
      ...nativeMxcArgs,
    ] });
  });

  it("launches the selected native Codex model, executable and account with the existing approvals", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture-key");
    vi.stubEnv("CODEX_API_KEY", "fixture-codex-key");
    vi.stubEnv("CODEX_ACCESS_TOKEN", "fixture-token");
    const executable = join(root, "selected account.cjs");
    await writeFile(executable, "");
    const connection = await connections.save({
      adapterId: "codex",
      authentication: "isolated-cli",
      enabled: true,
      executable,
      models: ["default-model", "picked-model"],
      name: "Selected account",
    });
    await connections.store.saveMetadata(connection.id, {
      connected: true,
      account: { state: "connected", label: "Fixture", managed: true },
      models: [
        {
          id: "picked-model",
          name: "Selected model",
          reasoningEfforts: ["high"],
          supportsFastMode: true,
        },
      ],
    });
    const { preferences } = await launcher.catalog();
    const saved = await launcher.save({
      ...preferences,
      approvalMode: "ask",
      overrides: {
        codex: {
          executable: process.execPath,
          args: [
            "--model=old",
            "-m",
            "older",
            "--config=model='saved'",
            "-c",
            "model_reasoning_effort=low",
            "-cservice_tier=default",
            "-c",
            "check_for_update_on_startup=false",
            "--",
            "--model=literal-prompt",
          ],
        },
      },
    });
    expect(
      saved.agents.find(({ id }) => id === "codex")?.terminalModelAdapterId,
    ).toBe("codex");
    const launch = await launcher.resolve(
      {
        agentId: "codex",
        surface: "terminal",
        selection: {
          profileId: connection.id,
          model: "picked-model",
          reasoningEffort: "default",
          cliReasoning: "high",
          fastMode: true,
        },
      },
      scope,
    );
    if (launch.surface !== "terminal")
      throw new Error("Expected terminal mode");
    const plan = await launcher.redeem(launch.ticket, project);
    expect(plan.executable).toBe(process.execPath);
    expect(plan.env).toMatchObject({
      CODEX_HOME: join(root, "cli-homes", connection.id),
      ELECTRON_RUN_AS_NODE: "1",
      OPENAI_API_KEY: null,
      CODEX_API_KEY: null,
      CODEX_ACCESS_TOKEN: null,
    });
    expect(plan.args).toEqual([
      executable,
      "--model",
      "picked-model",
      "-c",
      'model_reasoning_effort="high"',
      "-c",
      'service_tier="priority"',
      "-c",
      "check_for_update_on_startup=false",
      "-c",
      'sandbox_mode="workspace-write"',
      "-c",
      'approval_policy="on-request"',
      "-c",
      'approvals_reviewer="user"',
      ...nativeMxcArgs,
      "--",
      "--model=literal-prompt",
    ]);
  });

  it("redeems a native Codex handoff only from the requested conversation", async () => {
    const connection = await connections.save({
      adapterId: "codex", authentication: "cli", enabled: true,
      executable: process.execPath, models: ["picked-model"], name: "Local account",
    });
    const selection = { profileId: connection.id, model: "picked-model", reasoningEffort: "default" as const };
    const session = "existing-conversation";
    const launch = await launcher.resolve({ agentId: "codex", surface: "terminal", continueConversation: true, selection }, {
      ...scope, sessionId: session,
    });
    if (launch.surface !== "terminal") throw new Error("Expected terminal mode");
    const prepare = vi.fn(async () => ({
      name: "Codex", executable: process.execPath, args: [], signal: new AbortController().signal, async release() {},
    }));
    await expect(launcher.redeem(launch.ticket, project, prepare, "neighbor")).rejects.toThrow("expired");
    expect(prepare).not.toHaveBeenCalled();
    const started = vi.fn(async () => {});
    const program = await launcher.redeem(launch.ticket, project, prepare, session, undefined, started);
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ continueConversation: true }), selection);
    expect(started).not.toHaveBeenCalled();
    await program.onStarted?.();
    expect(started).toHaveBeenCalledWith(session, launch.name);
  });

  it("refuses unsupported harnesses and stale native models instead of using CLI defaults", async () => {
    const connection = await connections.save({
      adapterId: "codex",
      authentication: "cli",
      enabled: true,
      executable: process.execPath,
      models: ["selected-model"],
      name: "Fixture CLI",
    });
    const selection = {
      profileId: connection.id,
      model: "selected-model",
      reasoningEffort: "default",
    } as const;
    const intent = {
      agentId: "codex",
      surface: "terminal",
      selection,
    } as const;
    await expect(
      launcher.resolve({ ...intent, surface: "chat" }, scope),
    ).rejects.toThrow(/Select Terminal/);
    await expect(
      launcher.resolve(
        { ...intent, selection: { ...selection, harness: "codex-extension" } },
        scope,
      ),
    ).rejects.toThrow(/supported by this agent/);
    await expect(
      launcher.resolve(
        { ...intent, selection: { ...selection, model: "disabled-model" } },
        scope,
      ),
    ).rejects.toMatchObject({ code: "TERMINAL_MODEL", message: expect.stringMatching(/model enabled/) });
    await expect(
      launcher.resolve({ ...intent, selection: { ...selection, cliReasoning: "low" } }, scope),
    ).rejects.toMatchObject({ code: "TERMINAL_REASONING" });
    await expect(
      launcher.resolve({ ...intent, selection: { ...selection, fastMode: true } }, scope),
    ).rejects.toMatchObject({ code: "TERMINAL_FAST" });
    const launch = await launcher.resolve(intent, scope);
    if (launch.surface !== "terminal")
      throw new Error("Expected terminal mode");
    await connections.save({ ...connection, enabled: false });
    await expect(launcher.redeem(launch.ticket, project)).rejects.toThrow(
      /enabled native Codex/,
    );
  });

  it("redeems an explicitly selected Codex harness model through the managed backend", async () => {
    const harness = "test.model-cli.codex-runtime";
    launcher = new CliAgentLaunchService(
      connections,
      (adapter) => adapter === "codex" ? harness : undefined,
    );
    const { preferences } = await launcher.catalog();
    const { agents } = await launcher.save({
      ...preferences,
      overrides: { codex: { executable: process.execPath } },
    });
    expect(agents.find(({ id }) => id === "codex")).toMatchObject({
      terminalDefaultReady: true,
      terminalHarnessId: harness,
    });
    const selection = {
      profileId: "model-profile",
      model: "selected-model",
      reasoningEffort: "default",
      harness,
    } as const;
    const launch = await launcher.resolve({
      agentId: "codex", surface: "terminal", selection,
    }, scope);
    if (launch.surface !== "terminal")
      throw new Error("Expected terminal mode");
    expect(launch).not.toHaveProperty("selection");
    const prepare = vi.fn(async () => ({
      name: "Codex",
      executable: process.execPath,
      args: ["--model", selection.model],
      signal: new AbortController().signal,
      async release() {},
    }));
    await expect(launcher.redeem(launch.ticket, "wrong-project", prepare))
      .rejects.toThrow(/expired/);
    await launcher.redeem(launch.ticket, project, prepare);
    expect(prepare).toHaveBeenCalledOnce();
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ executable: process.execPath }),
      selection,
    );
    await expect(launcher.redeem(launch.ticket, project, prepare))
      .rejects.toThrow(/expired/);
  });

  it("requires an installed Pi CLI and only redeems a handoff in its originating conversation", async () => {
    vi.spyOn(connections, "findAgentExecutable").mockReturnValue(undefined);
    launcher = new CliAgentLaunchService(connections, undefined, () => true);
    const { agents } = await launcher.catalog();
    expect(agents.find(({ id }) => id === "pi")).toMatchObject({
      installed: false,
      terminalReady: false,
      chatReady: false,
    });
    await expect(launcher.resolve({ agentId: "pi", surface: "terminal" }, scope))
      .rejects.toThrow(/Install the agent CLI/);
    vi.mocked(connections.findAgentExecutable).mockImplementation(
      (command) => command === "pi" ? process.execPath : undefined,
    );
    const intent = {
      agentId: "pi",
      surface: "terminal",
      continueConversation: true,
      selection: {
        profileId: "model-profile",
        model: "selected-model",
        reasoningEffort: "default",
        harness: "yomni.pi-agent.runtime",
      },
    } as const;
    const launch = await launcher.resolve(intent, { ...scope, sessionId: "origin" });
    if (launch.surface !== "terminal")
      throw new Error("Expected terminal mode");
    const prepare = vi.fn(async () => ({ name: "Pi", executable: process.execPath, args: [], signal: new AbortController().signal, release: async () => {} }));
    await expect(launcher.redeem(launch.ticket, project, prepare, "other"))
      .rejects.toThrow(/expired/);
    await launcher.redeem(launch.ticket, project, prepare, "origin");
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ executable: process.execPath, continueConversation: true }),
      intent.selection,
    );
  });

  it("redeems a project-bound terminal ticket once and does not expose ambient variables", async () => {
    const executable = join(root, "program.cjs");
    await writeFile(executable, "");
    const { preferences } = await launcher.catalog();
    await launcher.save({
      ...preferences,
      approvalMode: "full",
      customAgents: [
        {
          id: customId,
          name: "Fixture CLI",
          executable,
          args: ["arg with spaces"],
        },
      ],
    });
    const launch = await launcher.resolve({ agentId: customId }, scope);
    expect(launch).not.toHaveProperty("executable");
    expect(launch).not.toHaveProperty("approvalMode");
    if (launch.surface !== "terminal")
      throw new Error("Expected terminal mode");
    await expect(
      launcher.redeem(launch.ticket, "other-workspace"),
    ).rejects.toThrow(/expired/);
    await expect(launcher.redeem(launch.ticket, project)).resolves.toEqual({
      name: "Fixture CLI",
      executable: process.execPath,
      args: [executable, "arg with spaces"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
    await expect(launcher.redeem(launch.ticket, project)).rejects.toThrow(
      /expired/,
    );
  });
});
