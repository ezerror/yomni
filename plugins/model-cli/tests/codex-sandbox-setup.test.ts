import { expect, it, vi } from "vitest";
import { CodexSandboxSetup, type CodexSandboxConnection } from "../src/adapters/codex-sandbox-setup";
import { codexPermissionConfig, codexTerminalArgs, withoutCodexPermissionOverrides } from "../src/adapters/codex-permissions";
import type { RpcMessage } from "../src/transport/stdio-rpc";

it("prefers MXC for managed Windows launches and preserves explicit compatibility mode", () => {
  const permissionArgs = codexPermissionConfig("on-request", undefined, "linux");
  expect(permissionArgs).not.toContain("features.prefer_mxc=true");
  expect(codexPermissionConfig("on-request", undefined, "win32")).toEqual([
    ...permissionArgs, "-c", "features.prefer_mxc=true",
  ]);
  expect(codexPermissionConfig("on-request", "unelevated", "win32")).toEqual([
    ...permissionArgs, "-c", "features.prefer_mxc=false", "-c", 'windows.sandbox="unelevated"',
  ]);
});

it("opens a ready Windows sandbox without prompting, provisioning or reconnecting", async () => {
  const request = vi.fn(async () => ({ status: "ready" }));
  const confirm = vi.fn(async () => true);
  const setup = new CodexSandboxSetup(confirm, "win32");
  const connect = vi.fn<CodexSandboxConnection>((action) => action({
    request: request as (<T>(method: string) => Promise<T>),
    subscribe: vi.fn(() => () => {}),
  }));

  await setup.ensure(undefined, undefined, undefined, { signal: new AbortController().signal }, connect);

  expect(request.mock.calls).toEqual([["windowsSandbox/readiness", null]]);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(confirm).not.toHaveBeenCalled();
});

it("coalesces the first-run dialog and native setup across both Codex surfaces", async () => {
  const listeners = new Set<(event: RpcMessage) => void>();
  let configured = false;
  const request = vi.fn(async (method: string, ready: boolean) => {
    if (method === "windowsSandbox/setupStart") {
      configured = true;
      for (const listener of listeners)
        listener({ method: "windowsSandbox/setupCompleted", params: { mode: "elevated", success: true } });
      return { started: true };
    }
    return { status: ready ? "ready" : "notConfigured" };
  });
  const connect = () => {
    const ready = configured;
    return {
      request: ((method: string) => request(method, ready)) as (<T>(method: string) => Promise<T>),
      subscribe(listener: (event: RpcMessage) => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
  };
  const confirm = vi.fn(async () => true);
  const setup = new CodexSandboxSetup(confirm, "win32");
  const scope = { signal: new AbortController().signal };
  const reloads: boolean[] = [];
  const open = (surface: CodexSandboxSetup) => {
    let rpc = connect();
    return surface.ensure("codex-home", undefined, undefined, scope, (action, reload) => {
      if (reload) {
        reloads.push(true);
        rpc = connect();
      }
      return action(rpc);
    });
  };
  await Promise.all([open(setup), open(setup)]);
  await open(new CodexSandboxSetup(confirm, "win32"));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(reloads).toHaveLength(2);
  expect(request.mock.calls.filter(([method]) => method === "windowsSandbox/setupStart")).toHaveLength(1);
  expect(listeners.size).toBe(0);
});

it.each([
  ["os error 1223", "Windows administrator approval was canceled"],
  ["orchestrator_helper_exit_nonzero: setup helper exited with status Some(1)", "The Codex Windows sandbox helper stopped"],
])("reports setup failure %s without opening an unready sandbox", async (failure, message) => {
  const diagnostic = vi.spyOn(console, "warn").mockImplementation(() => {});
  const listeners = new Set<(event: RpcMessage) => void>();
  const request = vi.fn(async (method: string) => {
    if (method === "windowsSandbox/readiness") return { status: "notConfigured" };
    for (const listener of listeners) {
      listener({
        method: "windowsSandbox/setupCompleted",
        params: { mode: "elevated", success: false, error: failure },
      });
    }
    return { started: true };
  });
  const confirm = vi.fn(async () => true);
  const setup = new CodexSandboxSetup(confirm, "win32");
  const open = () => setup.ensure(
    "codex-home", undefined, undefined, { signal: new AbortController().signal },
    (action) => action({
      executable: "fixture-codex.exe",
      userAgent: "Codex CLI/0.167.0-alpha.3.2",
      request: request as (<T>(method: string) => Promise<T>),
      subscribe(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    }),
  );
  try {
    await expect(open()).rejects.toThrow(message);
    await expect(open()).rejects.toThrow(message);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(diagnostic).toHaveBeenCalledWith("Codex Windows sandbox setup failed", {
      step: "setupCompleted", mode: "elevated", executable: "fixture-codex.exe",
      userAgent: "Codex CLI/0.167.0-alpha.3.2", detail: failure,
    });
    expect(listeners.size).toBe(0);
  } finally {
    diagnostic.mockRestore();
  }
});

it("keeps permission overrides out of a remote Codex resume command", () => {
  expect(withoutCodexPermissionOverrides([
    "resume", "thread-id", "--model", "fixture-model", "-c", 'sandbox_mode="workspace-write"',
    "-c", 'windows.sandbox="unelevated"', "-c", "features.prefer_mxc=true", "--",
  ])).toEqual(["resume", "thread-id", "--model", "fixture-model", "--"]);
});

it("removes legacy sandbox bypass arguments and preserves a literal terminal prompt", () => {
  expect(codexTerminalArgs([
    "--yolo", "-sdanger-full-access", "--ask-for-approval=never", "--permission-profile",
    ":unrestricted", "--config", 'windows.sandbox="disabled"', "-c", 'sandbox_mode="danger-full-access"',
    "-cmodel_reasoning_effort=high", "--config=features.prefer_mxc=false", "--", "--yolo",
  ], "on-request")).toEqual([
    "-cmodel_reasoning_effort=high", "-c", 'sandbox_mode="workspace-write"',
    "-c", 'approval_policy="on-request"', "-c", 'approvals_reviewer="user"',
    ...(process.platform === "win32" ? ["-c", "features.prefer_mxc=true"] : []),
    "--", "--yolo",
  ]);
});
