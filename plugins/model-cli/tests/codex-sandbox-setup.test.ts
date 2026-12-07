import { expect, it, vi } from "vitest";
import { CodexSandboxSetup } from "../src/adapters/codex-sandbox-setup";
import { codexTerminalArgs, withoutCodexPermissionOverrides } from "../src/adapters/codex-permissions";
import type { RpcMessage } from "../src/transport/stdio-rpc";

it("coalesces the first-run dialog and native setup across both Codex surfaces", async () => {
  const listeners = new Set<(event: RpcMessage) => void>();
  let ready = false;
  const request = vi.fn(async (method: string) => {
    if (method === "windowsSandbox/setupStart") {
      ready = true;
      for (const listener of listeners)
        listener({ method: "windowsSandbox/setupCompleted", params: { mode: "elevated", success: true } });
      return { started: true };
    }
    return { status: ready ? "ready" : "notConfigured" };
  });
  const rpc = {
    request: request as (<T>(method: string) => Promise<T>),
    subscribe(listener: (event: RpcMessage) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  const confirm = vi.fn(async () => true);
  const setup = new CodexSandboxSetup(confirm, "win32");
  const scope = { signal: new AbortController().signal };
  const open = (surface: CodexSandboxSetup) =>
    surface.ensure("codex-home", undefined, undefined, scope, (action) => action(rpc));
  await Promise.all([open(setup), open(setup)]);
  await open(new CodexSandboxSetup(confirm, "win32"));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(request.mock.calls.filter(([method]) => method === "windowsSandbox/setupStart")).toHaveLength(1);
  expect(listeners.size).toBe(0);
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
