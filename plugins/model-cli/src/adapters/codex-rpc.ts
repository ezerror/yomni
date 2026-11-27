import { StdioRpc } from "../transport/stdio-rpc";
import type { ApiCliRoute } from "../api-harness";
import {
  hostToolServerName,
  hostToolTokenEnv,
  type HostToolEndpoint,
} from "../protocols/host-tool-gateway";
export type { AgentRpc, RpcMessage } from "../transport/stdio-rpc";
/** Codex handshake and environment policy; transport is protocol independent. */
export class CodexRpc extends StdioRpc {
  constructor(
    executable: string,
    home?: string,
    cwd?: string,
    route?: ApiCliRoute,
    hostTools?: HostToolEndpoint,
  ) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(home ? { CODEX_HOME: home } : {}),
    };
    if (process.platform === "win32") {
      // Registered Core belongs to the installed desktop process. A standalone
      // app-server launched by Yomni must use its own configured Windows sandbox.
      for (const key of Object.keys(env)) {
        if (key.toUpperCase() === "CODEX_WINDOWS_REGISTERED_CORE") delete env[key];
      }
    }
    if (home) {
      delete env.OPENAI_API_KEY;
      delete env.CODEX_API_KEY;
      delete env.CODEX_ACCESS_TOKEN;
    }
    const args = ["app-server", "--listen", "stdio://"];
    if (route) {
      env.YOMNI_MODEL_TOKEN = route.apiKey;
      // The compatibility gateway already owns the upstream request. Avoid nested retry loops.
      const retries = route.compatibility || route.subscription
        ? ",request_max_retries=0,stream_max_retries=0"
        : "";
      const webSearch = route.nativeTools?.webSearch === true;
      const imageGeneration = route.nativeTools?.imageGeneration === true;
      // Codex uses this local capability marker for provider-routed image requests.
      const nativeSearch = webSearch ? ",supports_standalone_web_search=true" : "";
      const imageActor = imageGeneration
        ? ',http_headers={"x-openai-actor-authorization"="local-image-transport"}'
        : "";
      // The provider ID stays stable across turns while each HTTP lease gets a fresh URL.
      args.push(
        "-c",
        'model_provider="yomni_api"',
        "-c",
        `model_providers.yomni_api={name="Yomni API",base_url=${JSON.stringify(route.baseUrl)},env_key="YOMNI_MODEL_TOKEN",wire_api="responses",requires_openai_auth=false,supports_websockets=false${retries}${nativeSearch}${imageActor}}`,
        "-c",
        `web_search="${webSearch ? "cached" : "disabled"}"`,
        "-c",
        `features.image_generation=${imageGeneration}`,
      );
      if (webSearch) args.push("-c", "features.standalone_web_search=true");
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
    });
  }
  async initialize() {
    await this.request("initialize", {
      clientInfo: { name: "yomni", title: "Yomni", version: "0.1.0" },
      capabilities: { experimentalApi: false },
    });
    this.notify("initialized");
  }
}
