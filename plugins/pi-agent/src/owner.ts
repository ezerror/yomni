import { join } from "node:path";
import type {
  AgentRuntimeDependencies,
  ModelRequest,
  PluginContext,
  PluginCommandExecution,
  ServiceCallContext,
  ToolCall,
} from "@yomni/contracts";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { NativePiRuntime } from "./native-runtime";
import { PiPackageStore, type PackageAction } from "./package-store";
import { findPi } from "./executable";

export class PiOwner {
  readonly packages: PiPackageStore;
  readonly assets: string;
  constructor(
    private readonly host: PluginContext,
    executable = (signal: AbortSignal) => findPi(host, { signal }),
  ) {
    if (!host.resourcePath)
      throw new Error("Pi resources are unavailable. Reinstall the Pi plugin.");
    this.assets = join(host.resourcePath, "assets");
    this.packages = new PiPackageStore(
      join(host.storagePath, "native"),
      executable,
    );
  }
  private scope(request: ModelRequest) {
    return {
      signal: request.signal,
      sessionId: request.sessionId,
      runId: request.runId,
      ...(request.projectId ? { projectId: request.projectId } : {}),
      ...(request.workspacePath
        ? { workspacePath: request.workspacePath }
        : {}),
    };
  }
  runtime(
    dependencies: AgentRuntimeDependencies,
    context: ServiceCallContext,
    request: ModelRequest,
  ) {
    // Bind interaction ownership before an approval popup can change window focus.
    const publicApi = this.host.public?.(this.scope(request));
    return new NativePiRuntime(dependencies, {
      storage: this.host.storagePath,
      assets: this.assets,
      packages: this.packages,
      approve: async (call: ToolCall, request: ModelRequest) => {
        if (!dependencies.externalToolsAllowed) return false;
        const read = ["read", "grep", "find", "ls"].includes(call.name);
        const permission = read
          ? "yomni.fs.read"
          : ["edit", "write"].includes(call.name)
            ? "yomni.fs.write"
            : "yomni.process.spawn";
        const authority = context.callerAuthority;
        if (
          !this.host.grantedPermissions.has(permission) ||
          (authority?.readOnly && !read) ||
          (authority?.permissionBudget &&
            !authority.permissionBudget.includes(permission))
        )
          return false;
        const handle = this.host.services?.approvals;
        if (!handle)
          throw new Error(
            "Enable the Agent tools approval provider and retry.",
          );
        return new AgentToolsClient(
          { approvals: handle },
          this.scope(request),
        ).requestApproval(call, this.scope(request), { title: call.name });
      },
      interaction: async (event, request) => {
        const api = publicApi;
        if (!api) return undefined;
        const title = String(event.title ?? "Pi extension");
        if (event.method === "notify") {
          await api.message.show({
            text: String(event.message ?? ""),
            level: ["info", "warning", "error"].includes(event.notifyType)
              ? event.notifyType
              : "info",
          });
          return undefined;
        }
        if (event.method === "confirm")
          return api.dialog.confirm({
            title,
            ...(event.message ? { description: String(event.message) } : {}),
          });
        if (event.method === "input" || event.method === "editor")
          return api.dialog.prompt({
            title,
            ...(event.placeholder ? { label: String(event.placeholder) } : {}),
            ...(event.prefill !== undefined || event.initialValue !== undefined
              ? { initialValue: String(event.prefill ?? event.initialValue) }
              : {}),
          });
        if (event.method === "select" && Array.isArray(event.options)) {
          const choices: string[] = event.options.map(String);
          const value = await api.dialog.prompt({
            title,
            content: choices
              .map((option, index) => `${index + 1}. ${option}`)
              .join("\n"),
          });
          if (value === null) return undefined;
          return choices.includes(value) ? value : choices[Number(value) - 1];
        }
        // Terminal-only UI requests retain RPC's unavailable behavior.
        return undefined;
      },
    });
  }
  async settings(input: unknown, execution: PluginCommandExecution) {
    const value = input as { action?: PackageAction; source?: string };
    const chinese = execution.request.locale.startsWith("zh");
    if (!value.action) return this.packages.snapshot();
    const source = typeof value.source === "string" ? value.source.trim() : "";
    const run = (signal: AbortSignal) =>
      this.packages.mutate(value.action!, source, signal);
    try {
      if (!this.host.tasks) return await run(execution.context.signal);
      const task = this.host.tasks.start({
        title: chinese ? "管理 Pi 扩展包" : "Manage Pi packages",
        scope: "plugin",
        context: execution.context,
        signal: this.host.signal,
        run: async (context) => {
          context.update({ completed: 0 });
          return run(context.signal);
        },
      });
      const result = await task.result();
      this.host.invalidateUi?.();
      return result;
    } catch (error) {
      console.warn("Pi package operation failed", error);
      const busy =
        this.packages && (await this.packages.snapshot()).activeRuns > 0;
      throw new Error(
        chinese
          ? busy
            ? "请等待当前 Pi 运行结束后再调整扩展。"
            : "无法完成 Pi 扩展操作，请检查来源后重试。"
          : busy
            ? "Wait for active Pi runs to finish before changing extensions."
            : "Could not manage this Pi package. Check its source and retry.",
      );
    }
  }
}
