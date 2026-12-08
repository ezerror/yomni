import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentRpc } from "../transport/stdio-rpc";
import type { CodexWindowsSandbox } from "./codex-permissions";

type SandboxRpc = Pick<AgentRpc, "request" | "subscribe"> & {
  readonly executable?: string;
  readonly userAgent?: string;
};
export type CodexSandboxConnection = (
  action: (rpc: SandboxRpc) => Promise<void>,
  reload?: boolean,
) => Promise<void>;
type Scope = { projectId?: string; sessionId?: string; signal: AbortSignal };
type SetupResult =
  | { kind: "completed"; success: boolean; error?: string }
  | { kind: "disconnected" }
  | { kind: "timeout" };

/** Share Codex's machine setup across surfaces and profiles that use the same CLI home. */
export class CodexSandboxSetup {
  private readonly pending = new Map<string, Promise<boolean>>();

  constructor(
    private readonly confirm: (scope: Scope) => Promise<boolean> = async () => false,
    private readonly platform = process.platform,
  ) {}

  async ensure(
    home: string | undefined,
    cwd: string | undefined,
    mode: CodexWindowsSandbox | undefined,
    scope: Scope,
    useRpc: CodexSandboxConnection,
  ) {
    if (this.platform !== "win32") return;
    scope.signal.throwIfAborted();
    const key = `${resolve(home ?? process.env.CODEX_HOME ?? join(homedir(), ".codex")).toLowerCase()}:${mode ?? "default"}`;
    const inProgress = this.pending.get(key);
    if (inProgress) {
      const reload = await inProgress;
      scope.signal.throwIfAborted();
      return useRpc((rpc) => this.requireReady(rpc), reload);
    }
    let reload = false;
    const setup = useRpc(async (rpc) => {
      if (await this.readiness(rpc) === "ready") return;
      if (!await this.confirm(scope)) throw new Error("Set up the Codex Windows sandbox to continue.");
      scope.signal.throwIfAborted();
      await this.start(rpc, mode ?? "elevated", cwd, scope.signal);
      reload = true;
    }).then(() => reload);
    this.pending.set(key, setup);
    try {
      // Codex checks readiness against the configuration loaded at process
      // startup. Provisioning writes the mode to disk for the next server.
      if (await setup) {
        scope.signal.throwIfAborted();
        await useRpc((rpc) => this.requireReady(rpc), true);
      }
    } finally {
      this.pending.delete(key);
    }
  }

  private async requireReady(rpc: SandboxRpc) {
    const status = await this.readiness(rpc);
    if (status !== "ready") {
      this.logFailure(rpc, "recheck", status);
      throw new Error("Codex started again but its Windows sandbox is still unavailable. Check the sandbox mode in Agent Settings and retry.");
    }
  }

  private async readiness(rpc: SandboxRpc) {
    try {
      const { status } = await rpc.request<{ status: unknown }>(
        "windowsSandbox/readiness", null,
      );
      if (status === "ready" || status === "updateRequired" || status === "notConfigured") return status;
      throw new Error("Invalid Codex sandbox readiness response");
    } catch (error) {
      this.logFailure(rpc, "readiness", error);
      throw new Error("Could not check the Codex Windows sandbox. Check the Codex CLI in Agent Settings and retry.");
    }
  }

  private logFailure(rpc: SandboxRpc, step: string, detail: unknown, mode?: CodexWindowsSandbox | "elevated") {
    console.warn("Codex Windows sandbox setup failed", {
      step, mode, executable: rpc.executable, userAgent: rpc.userAgent,
      detail: (detail instanceof Error ? detail.message : String(detail ?? "")).slice(0, 600),
    });
  }

  private async start(
    rpc: SandboxRpc, mode: "elevated" | "unelevated", cwd: string | undefined, signal: AbortSignal,
  ) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]);
    let unsubscribe = () => {};
    let onAbort = () => {};
    const completed = new Promise<SetupResult>((resolveCompleted) => {
      unsubscribe = rpc.subscribe(({ method, params }) => {
        if (method === "connection/closed")
          resolveCompleted({ kind: "disconnected" });
        if (method === "windowsSandbox/setupCompleted" && params?.mode === mode)
          resolveCompleted({
            kind: "completed",
            success: params.success === true,
            ...(typeof params.error === "string" ? { error: params.error } : {}),
          });
      });
      onAbort = () => resolveCompleted({ kind: "timeout" });
      deadline.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const response = await rpc.request<{ started: boolean }>("windowsSandbox/setupStart", {
        mode, ...(cwd ? { cwd: resolve(cwd) } : {}),
      }).catch((error: unknown) => {
        signal.throwIfAborted();
        this.logFailure(rpc, "setupStart", error, mode);
        throw new Error("Codex did not start Windows sandbox setup. Reopen the conversation and try again.");
      });
      if (response?.started !== true) {
        this.logFailure(rpc, "setupStart", "The server did not confirm setup started", mode);
        throw new Error("Codex did not start Windows sandbox setup. Reopen the conversation and try again.");
      }
      const result = await completed;
      signal.throwIfAborted();
      if (result.kind === "timeout") {
        this.logFailure(rpc, "setupCompleted", "Timed out waiting for setup", mode);
        throw new Error("Codex Windows sandbox setup timed out. If Windows is still configuring it, wait for it to finish before retrying.");
      }
      if (result.kind === "disconnected") {
        this.logFailure(rpc, "setupCompleted", "Codex closed before reporting a result", mode);
        throw new Error("Codex closed during Windows sandbox setup. Reopen the conversation and try again.");
      }
      if (!result.success) {
        this.logFailure(rpc, "setupCompleted", result.error, mode);
        if (/1223|cancel(?:led|ed)|declined/i.test(result.error ?? ""))
          throw new Error("Windows administrator approval was canceled. Retry setup and approve the Windows prompt.");
        if (/(?:setup helper|shellexecute).*(?:not found|os error 2\b|file not found)/i.test(result.error ?? ""))
          throw new Error("The selected Codex CLI could not find its Windows sandbox helper. Select a complete Codex installation in Agent Settings and retry.");
        if (/orchestrator_helper_exit_nonzero|setup helper exited/i.test(result.error ?? ""))
          throw new Error("The Codex Windows sandbox helper stopped before completing setup. Try Compatibility mode or select another complete Codex installation in Agent Settings.");
        throw new Error("Codex could not configure its Windows sandbox. Check the sandbox mode and selected Codex CLI in Agent Settings, then retry.");
      }
    } finally {
      unsubscribe();
      deadline.removeEventListener("abort", onAbort);
    }
  }
}
