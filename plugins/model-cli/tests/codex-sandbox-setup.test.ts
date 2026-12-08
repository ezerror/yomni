import { expect, it, vi } from "vitest";
import { CodexSandboxSetup } from "../src/adapters/codex-sandbox-setup";
import { codexTerminalArgs, withoutCodexPermissionOverrides } from "../src/adapters/codex-permissions";
import type { RpcMessage } from "../src/transport/stdio-rpc";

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

it("reports a canceled administrator prompt and leaves the sandbox prerequisite in place", async () => {
  const diagnostic = vi.spyOn(console, "warn").mockImplementation(() => {});
  const listeners = new Set<(event: RpcMessage) => void>();
  const request = vi.fn(async (method: string) => {
    if (method === "windowsSandbox/readiness") return { status: "notConfigured" };
    for (const listener of listeners) {
      listener({
        method: "windowsSandbox/setupCompleted",
        params: { mode: "elevated", success: false, error: "os error 1223" },
      });
    }
    return { started: true };
  });
  const confirm = vi.fn(async () => true);
  const setup = new CodexSandboxSetup(confirm, "win32");
  const open = () => setup.ensure(
    "codex-home", undefined, undefined, { signal: new AbortController().signal },
    (action) => action({
      request: request as (<T>(method: string) => Promise<T>),
      subscribe(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    }),
  );
  try {
    await expect(open()).rejects.toThrow("Windows administrator approval was canceled");
    await expect(open()).rejects.toThrow("Windows administrator approval was canceled");
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(listeners.size).toBe(0);
  } finally {
    diagnostic.mockRestore();
  }
});

it("keeps permission overrides out of a remote Codex resume command", () => {
  expect(withoutCodexPermissionOverrides([
    "resume", "thread-id", "--model", "fixture-model", "-c", 'sandbox_mode="workspace-write"',
    "-c", 'windows.sandbox="unelevated"', "--",
  ])).toEqual(["resume", "thread-id", "--model", "fixture-model", "--"]);
});

it("removes legacy sandbox bypass arguments and preserves a literal terminal prompt", () => {
  expect(codexTerminalArgs([
    "--yolo", "-sdanger-full-access", "--ask-for-approval=never", "--permission-profile",
    ":unrestricted", "--config", 'windows.sandbox="disabled"', "-c", 'sandbox_mode="danger-full-access"',
    "-cmodel_reasoning_effort=high", "--", "--yolo",
  ], "on-request")).toEqual([
    "-cmodel_reasoning_effort=high", "-c", 'sandbox_mode="workspace-write"',
    "-c", 'approval_policy="on-request"', "-c", 'approvals_reviewer="user"', "--", "--yolo",
  ]);
});
