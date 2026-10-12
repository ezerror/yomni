import { StdioRpc } from "../transport/stdio-rpc";
export type { AgentRpc, RpcMessage } from "../transport/stdio-rpc";
/** Codex handshake and environment policy; transport is protocol independent. */
export class CodexRpc extends StdioRpc {
  constructor(executable: string, home?: string, cwd?: string) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(home ? { CODEX_HOME: home } : {}),
    };
    if (home) {
      delete env.OPENAI_API_KEY;
      delete env.CODEX_API_KEY;
      delete env.CODEX_ACCESS_TOKEN;
    }
    // A single 25 MiB generated image is about 35 million base64 characters.
    super(executable, ["app-server", "--listen", "stdio://"], false, {
      env,
      ...(cwd ? { cwd } : {}),
      maxResponseChars: 36_000_000,
    });
  }
  async initialize() {
    await this.request("initialize", {
      clientInfo: { name: "modera", title: "Modera", version: "0.1.0" },
      capabilities: { experimentalApi: false },
    });
    this.notify("initialized");
  }
}
