import { StdioRpc } from "../transport/stdio-rpc";
import type { ApiCliRoute } from "../api-harness";
export type { AgentRpc, RpcMessage } from "../transport/stdio-rpc";
/** Codex handshake and environment policy; transport is protocol independent. */
export class CodexRpc extends StdioRpc {
  constructor(
    executable: string,
    home?: string,
    cwd?: string,
    route?: ApiCliRoute,
  ) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(home ? { CODEX_HOME: home } : {}),
    };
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
      // The provider ID stays stable across turns while each HTTP lease gets a fresh URL.
      args.push(
        "-c",
        'model_provider="yomni_api"',
        "-c",
        `model_providers.yomni_api={name="Yomni API",base_url=${JSON.stringify(route.baseUrl)},env_key="YOMNI_MODEL_TOKEN",wire_api="responses",requires_openai_auth=false,supports_websockets=false${retries}}`,
        "-c",
        'web_search="disabled"',
        "-c",
        "features.image_generation=false",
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
