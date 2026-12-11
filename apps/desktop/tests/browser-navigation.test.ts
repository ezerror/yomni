import { afterEach, expect, it, vi } from "vitest";
import {
  BROWSER_OPEN_CAPABILITY,
  type BrowserLoopbackTarget,
  type ToolContext,
} from "@yomni/contracts";
import type { PluginRuntime, ProviderDelegationRequest } from "@yomni/plugin-host";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { PermissionRegistry } from "../../../packages/plugin-host/src/permission-registry";
import { ProviderRegistry } from "../../../packages/plugin-host/src/provider-registry";
import { installRemoteWorkspaceTransport } from "@yomni/plugin-sdk/workspace-transport";
import { registerBrowserNavigation } from "../src/main/plugins/navigation/browser-navigation-service";
import { ProcessCommandService } from "../src/main/processes/process-command-service";

vi.mock("node-pty", () => ({ spawn: vi.fn() }));
const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose();
});

async function fixture() {
  const owner = "test.workspace";
  const lifetime = new AbortController();
  disposers.push(installRemoteWorkspaceTransport({
    directory: async (root) => root,
    file: async () => { throw new Error("Unexpected file operation"); },
    spawn: () => { throw new Error("Unexpected spawn"); },
    pty: async () => { throw new Error("Unexpected transport call"); },
  }), () => lifetime.abort());
  const commands = new CommandRegistry(() => true, () => ["yomni.process.spawn"]);
  const providers = new ProviderRegistry(commands, () => true, () => false);
  let approve = true;
  let binding = true;
  const confirm = vi.fn(async (request: ProviderDelegationRequest) =>
    approve ? { signal: request.context.signal, active: request.active, release() {} } : undefined);
  providers.configure({
    get: () => undefined,
    set: async () => {},
    choose: async () => undefined,
    changed() {},
    approve: confirm,
  });
  const runtime = {
    commands, providers, permissions: new PermissionRegistry(),
    lifetime: () => ({ signal: lifetime.signal }),
    executionSignal: () => lifetime.signal,
  } as unknown as PluginRuntime;
  const forward = vi.fn(async (_target: BrowserLoopbackTarget, signal: AbortSignal) => {
    signal.throwIfAborted();
    return 54321;
  });
  let exit: (code: number) => void = () => {};
  const processes = new ProcessCommandService(runtime, () => lifetime.signal, async (_input, events) => {
    exit = events.exit;
    return { write() {}, resize() {}, stop() { exit(0); }, forwardLoopback: forward };
  }, async () => binding);
  processes.register();
  const external = vi.fn(async (_url: string) => {});
  registerBrowserNavigation(runtime, {
    openExternal: external,
    forwardLoopback: (id, target, execution, signal) =>
      processes.forwardBrowserLoopback(id, target, execution, signal),
  });
  const browser = vi.fn(async (_input: unknown) => ({ opened: true }));
  commands.register("test.browser", [{
    id: "test.browser.open",
    title: "Browser fixture",
    visibility: "public",
    requiredPermissions: [],
    inputSchema: BROWSER_OPEN_CAPABILITY.inputSchema,
    run: browser,
  }], lifetime.signal);
  providers.register("test.browser", [], [{
    id: "test.browser.provider", title: "Browser fixture",
    capability: BROWSER_OPEN_CAPABILITY.id, version: 1, command: "test.browser.open",
  }], lifetime.signal);
  commands.register(owner, [{
    id: owner + ".open",
    title: "Open from workspace",
    visibility: "private",
    requiredPermissions: ["yomni.process.spawn"],
    inputSchema: { type: "object" },
    run: (input, execution) => execution.command.execute(BROWSER_OPEN_CAPABILITY.id, input),
  }], lifetime.signal);
  const context: ToolContext = {
    projectId: "project", sessionId: "session", workspacePath: "ssh://test/project",
    runId: "user-interface", signal: lifetime.signal,
  };
  const command = (id: string, input: unknown, scope = context, caller = owner) =>
    commands.executeBound(caller, id, input, scope, { id: caller, sessionId: scope.sessionId, locale: "en" }, [id]);
  const { processId } = await command("yomni.process.start", {
    mode: "pty", executable: "/bin/sh", cwd: ".", scope: "session",
  }) as { processId: string };
  return {
    command, context, confirm, forward, browser, external, processId, exit,
    open: (input: Record<string, unknown>) => command(owner + ".open", input),
    cancel: () => { approve = false; },
    changeBinding: () => { binding = false; },
  };
}

it("approves the original URL and opens both destinations through the owned PTY", async () => {
  const f = await fixture();
  const url = "https://docs.localhost:8443/guide?q=hello%20world#start";
  const forwarded = "https://docs.localhost:54321/guide?q=hello%20world#start";
  const input = { url, workspaceProcessId: f.processId };
  await expect(f.open(input)).resolves.toEqual({ opened: true });
  expect(f.confirm).toHaveBeenCalledWith(expect.objectContaining({ input: { url } }));
  expect(f.forward).toHaveBeenCalledWith({ host: "localhost", port: 8443 }, expect.any(AbortSignal));
  expect(f.browser).toHaveBeenCalledWith({ url: forwarded }, expect.anything());
  await expect(f.open({ ...input, destination: "system" })).resolves.toEqual({ opened: true });
  expect(f.external).toHaveBeenCalledExactlyOnceWith(forwarded);

  await f.open({ url: "http://[::]:8080/page", workspaceProcessId: f.processId });
  expect(f.forward).toHaveBeenLastCalledWith({ host: "::1", port: 8080 }, expect.any(AbortSignal));
  expect(f.browser).toHaveBeenLastCalledWith({ url: "http://[::1]:54321/page" }, expect.anything());
  await f.open({ url: "http://localhost:8080/local" });
  await f.open({ ...input, url: "https://example.test/public" });
  expect(f.forward).toHaveBeenCalledTimes(3);
  expect(f.browser).toHaveBeenLastCalledWith({ url: "https://example.test/public" }, expect.anything());
});

it("does not open an original loopback address if forwarding fails or the process is stale", async () => {
  const f = await fixture();
  const input = { url: "http://localhost:4040/", workspaceProcessId: f.processId };
  f.forward.mockRejectedValueOnce(new Error("Forward failed"));
  await expect(f.open({ ...input, destination: "system" })).rejects.toThrow("Forward failed");
  f.forward.mockRejectedValueOnce(new Error("Forward failed"));
  await expect(f.open(input)).rejects.toThrow("Forward failed");
  await expect(f.command(BROWSER_OPEN_CAPABILITY.id, input, {
    ...f.context, sessionId: "other-session",
  })).rejects.toThrow("Process unavailable");
  await expect(f.command(BROWSER_OPEN_CAPABILITY.id, input, f.context, "test.other"))
    .rejects.toThrow("Process unavailable");
  f.exit(0);
  await expect(f.open({ ...input, destination: "system" })).rejects.toThrow("terminal has exited");
  expect(f.external).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
});

it("allocates only after provider consent and rechecks the current workspace binding", async () => {
  const f = await fixture();
  const input = { url: "http://localhost/", workspaceProcessId: f.processId };
  f.cancel();
  await expect(f.open(input)).resolves.toEqual({ opened: false });
  expect(f.forward).not.toHaveBeenCalled();
  f.changeBinding();
  await expect(f.open({ ...input, destination: "system" })).rejects.toThrow("workspace binding changed");
  expect(f.forward).not.toHaveBeenCalled();
  expect(f.external).not.toHaveBeenCalled();
});
