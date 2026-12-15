import type { ModelRequest } from "@yomni/contracts";
import type { RuntimePorts } from "../adapter";
import type { AgentRpc, RpcMessage } from "../transport/stdio-rpc";
import { AcpFiles } from "./acp-files";
import { AcpTerminals } from "./acp-terminals";

/** Serve only the ACP client methods advertised during initialization. */
export class AcpClient {
  private readonly files: AcpFiles;
  private readonly terminals: AcpTerminals;
  constructor(workspace: string, ports: RuntimePorts, request: ModelRequest) {
    this.files = new AcpFiles(workspace, ports, request);
    this.terminals = new AcpTerminals(workspace, ports, request);
  }
  accepts(message: RpcMessage) {
    return (
      message.id !== undefined &&
      (message.method?.startsWith("fs/") ||
        message.method?.startsWith("terminal/"))
    );
  }
  async handle(rpc: AgentRpc, message: RpcMessage, sessionId: string, sessionCwd?: string) {
    if (!this.accepts(message) || message.id === undefined) return;
    try {
      const params = message.params ?? {};
      if (params.sessionId !== sessionId)
        throw new Error("Unknown ACP session");
      let result: unknown;
      switch (message.method) {
        case "fs/read_text_file":
          result = await this.files.read(params);
          break;
        case "fs/write_text_file":
          result = await this.files.write(params);
          break;
        case "terminal/create":
          result = await this.terminals.create(sessionCwd && params.cwd == null
            ? { ...params, cwd: sessionCwd } : params);
          break;
        case "terminal/output":
          result = this.terminals.output(params.terminalId);
          break;
        case "terminal/wait_for_exit":
          result = await this.terminals.wait(params.terminalId);
          break;
        case "terminal/kill":
          result = this.terminals.kill(params.terminalId);
          break;
        case "terminal/release":
          result = this.terminals.release(params.terminalId);
          break;
        default:
          throw new Error("Unsupported ACP client method");
      }
      rpc.reply(message.id, result);
    } catch (error) {
      rpc.reject(
        message.id,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  close() {
    this.terminals.close();
  }
}
