import { join } from "node:path";
import type {
  AgentRuntimeDependencies,
  ModelRequest,
  PluginContext,
  ServiceCallContext,
  ToolCall,
} from "@yomni/contracts";
import { DiagnosticsClient } from "@yomni/plugin-sdk";
import { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { NativePiRuntime } from "./native-runtime";
import { PiPackageStore } from "./package-store";

export class PiOwner {
  readonly packages: PiPackageStore;
  readonly assets: string;
  constructor(
    private readonly host: PluginContext,
    executable: (signal: AbortSignal) => Promise<string | undefined>,
    readonly storage = host.storagePath,
    cliHome?: () => string,
  ) {
    if (!host.resourcePath)
      throw new Error("Pi resources are unavailable. Reinstall the Model CLI plugin.");
    this.assets = join(host.resourcePath, "assets", "pi");
    this.packages = new PiPackageStore(
      join(this.storage, "native"),
      executable,
      cliHome,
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
    const diagnostics = this.host.services?.diagnostics &&
      new DiagnosticsClient(this.host.services.diagnostics);
    return new NativePiRuntime(dependencies, {
      diagnostic: (event, sessionId) => void diagnostics?.record(event, sessionId),
      storage: this.storage,
      assets: this.assets,
      packages: this.packages,
      readImage: id => new AttachmentClient({catalog: this.host.services?.content}, this.scope(request)).image(id),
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
}
