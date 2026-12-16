import { StdioRpc } from "../transport/stdio-rpc";
import type { ApiCliRoute } from "../api-harness";
import { codexApiProviderConfig, codexModelTokenEnv } from "./codex-api-provider";
import { codexPermissionConfig, type CodexWindowsSandbox } from "./codex-permissions";
import {
  inheritedCodexAccountKeys,
  inheritedCodexSessionKeys,
} from "./codex-launch-environment";
import {
  hostToolServerName,
  hostToolTokenEnv,
  type HostToolEndpoint,
} from "../protocols/host-tool-gateway";
export type { AgentRpc, RpcMessage } from "../transport/stdio-rpc";
// Keep only a bounded classification. Account metadata has priority over
// matching substrings in a translated (and sometimes nested) error line.
function usageFailureKind(method: string, data: unknown) {
  if (method !== "account/rateLimits/read" || !data || typeof data !== "object") return;
  const fields = data as Record<string, unknown>;
  const metadata = fields.usageMetadata && typeof fields.usageMetadata === "object"
    ? fields.usageMetadata as Record<string, unknown> : fields;
  if ((fields.provider !== undefined && fields.provider !== "codex") ||
      metadata.unverifiableOwner === true || fields.unverifiableOwner === true)
    return "usage-unavailable";
  const kind = metadata.failureKind ?? fields.failureKind;
  if (typeof kind === "string" && kind) return kind === "stale-token" ? kind : "usage-unavailable";
}

/** Codex handshake and environment policy; transport is protocol independent. */
export class CodexRpc extends StdioRpc {
  userAgent?: string;

  constructor(
    readonly executable: string,
    home?: string,
    cwd?: string,
    route?: ApiCliRoute,
    hostTools?: HostToolEndpoint,
    windowsSandbox?: CodexWindowsSandbox,
    private readonly managedSandbox = false,
  ) {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of inheritedCodexSessionKeys(env)) delete env[key];
    if (home) {
      for (const key of inheritedCodexAccountKeys(env)) delete env[key];
      env.CODEX_HOME = home;
    }
    const args = ["app-server", "--listen", "stdio://"];
    if (managedSandbox) args.push(...codexPermissionConfig("on-request", windowsSandbox));
    if (route) {
      env[codexModelTokenEnv] = route.apiKey;
      for (const [key, value] of Object.entries(codexApiProviderConfig(route)))
        args.push("-c", `${key}=${value}`);
    }
    if (hostTools) {
      env[hostToolTokenEnv] = hostTools.token;
      // MCP calls to this server still go through the host executor's approval policy.
      args.push(
        "-c",
        `mcp_servers.${hostToolServerName}={url=${JSON.stringify(hostTools.url)},bearer_token_env_var="${hostToolTokenEnv}",default_tools_approval_mode="approve",omit_tools_from=["code_mode","deferred"],tool_timeout_sec=1800}`,
        "-c",
        "mcp_optional_startup_grace_ms=10000",
      );
    }
    // A single 25 MiB generated image is about 35 million base64 characters.
    super(executable, args, false, {
      env,
      replaceEnv: true,
      ...(cwd ? { cwd } : {}),
      maxResponseChars: 36_000_000,
      classifyFailure: usageFailureKind,
    });
  }
  async initialize() {
    const result = await this.request<{ userAgent?: unknown } | null>("initialize", {
      clientInfo: { name: "yomni", title: "Yomni", version: "0.1.0" },
      capabilities: { experimentalApi: this.managedSandbox },
    });
    if (typeof result?.userAgent === "string") this.userAgent = result.userAgent;
    this.notify("initialized");
  }
}
