import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentRpc } from "../transport/stdio-rpc";
import type { CodexWindowsSandbox } from "./codex-permissions";

type SandboxRpc = Pick<AgentRpc, "request" | "subscribe">;
type Scope = { projectId?: string; sessionId?: string; signal: AbortSignal };

/** Share Codex's machine setup across surfaces and profiles that use the same CLI home. */
export class CodexSandboxSetup {
  private readonly pending = new Map<string, Promise<void>>();

  constructor(
    private readonly confirm: (scope: Scope) => Promise<boolean> = async () => false,
    private readonly platform = process.platform,
  ) {}

  async ensure(
    home: string | undefined,
    cwd: string | undefined,
    mode: CodexWindowsSandbox | undefined,
    scope: Scope,
    useRpc: (action: (rpc: SandboxRpc) => Promise<void>) => Promise<void>,
  ) {
    if (this.platform !== "win32") return;
    scope.signal.throwIfAborted();
    const key = `${resolve(home ?? process.env.CODEX_HOME ?? join(homedir(), ".codex")).toLowerCase()}:${mode ?? "default"}`;
    const inProgress = this.pending.get(key);
    if (inProgress) {
      // This caller may use a different workspace or server. Verify its effective
      // configuration after the shared setup has finished.
      await inProgress;
      scope.signal.throwIfAborted();
      return useRpc(async (rpc) => {
        if (await this.readiness(rpc) !== "ready")
          throw new Error("Restart Codex to finish Windows sandbox setup, then reopen the conversation.");
      });
    }
    const setup = useRpc(async (rpc) => {
      if (await this.readiness(rpc) === "ready") return;
      if (!await this.confirm(scope)) throw new Error("Set up the Codex Windows sandbox to continue.");
      scope.signal.throwIfAborted();
      await this.start(rpc, mode ?? "elevated", cwd, scope.signal);
    });
    this.pending.set(key, setup);
    try {
      await setup;
    } finally {
      this.pending.delete(key);
    }
  }

  private async readiness(rpc: SandboxRpc) {
    try {
      return (await rpc.request<{ status: "ready" | "updateRequired" | "notConfigured" }>(
        "windowsSandbox/readiness", null,
      )).status;
    } catch {
      throw new Error("Could not check the Codex Windows sandbox. Update the Codex CLI and retry.");
    }
  }

  private async start(
    rpc: SandboxRpc, mode: "elevated" | "unelevated", cwd: string | undefined, signal: AbortSignal,
  ) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    let unsubscribe = () => {};
    let onAbort = () => {};
    const completed = new Promise<boolean>((resolveCompleted) => {
      unsubscribe = rpc.subscribe(({ method, params }) => {
        if (method === "connection/closed") resolveCompleted(false);
        if (method === "windowsSandbox/setupCompleted" && params?.mode === mode)
          resolveCompleted(params.success === true);
      });
      onAbort = () => resolveCompleted(false);
      deadline.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const { started } = await rpc.request<{ started: boolean }>("windowsSandbox/setupStart", {
        mode, ...(cwd ? { cwd: resolve(cwd) } : {}),
      });
      if (started && await completed) return;
    } finally {
      unsubscribe();
      deadline.removeEventListener("abort", onAbort);
    }
    signal.throwIfAborted();
    throw new Error("Codex Windows sandbox setup did not finish. Reopen Codex to retry setup.");
  }
}
