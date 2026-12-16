import { spawnCli } from "./launch";
import { terminateTree, waitForCliExit } from "./terminate-tree";
import type { AgentRpc, RpcId, RpcMessage } from "./stdio-rpc";
import { AcpRpcError } from "./acp/acp-errors";
import { cliSpawnError, CliTransportError } from "./cli-transport-error";
import { AcpJsonRpcPeer } from "./acp/acp-json-rpc-peer";

/** Connect the ACP stream to the model CLI's event and approval interface. */
export class AcpStdioRpc implements AgentRpc {
  private readonly peer: AcpJsonRpcPeer;
  private readonly exited: Promise<void>;
  private readonly replies = new Map<
    RpcId,
    { resolve(result: unknown): void; reject(error: Error): void }
  >();
  private readonly listeners = new Set<(message: RpcMessage) => void>();
  private disconnected?: RpcMessage;

  constructor(executable: string, args: readonly string[], cwd?: string, env?: NodeJS.ProcessEnv) {
    const child = spawnCli(executable, args, { ...(cwd !== undefined && { cwd }), ...(env && { env }) });
    this.exited = new Promise(resolve => child.once("close", () => resolve()));
    this.peer = new AcpJsonRpcPeer(child.stdout, child.stdin, {
      onRequest: (method, params, { id, signal }) => {
        if (!this.listeners.size)
          throw new AcpRpcError(-32601, "ACP client action is unavailable");
        return new Promise((resolve, reject) => {
          this.replies.set(id, { resolve, reject });
          try {
            this.publish({ id, method, requestSignal: signal }, params);
          } catch (error) {
            this.replies.delete(id);
            reject(error);
          }
        });
      },
      onNotification: (method, params) => this.publish({ method }, params),
      onClose: (error) => {
        for (const pending of this.replies.values()) pending.reject(error);
        this.replies.clear();
        this.disconnected = {
          method: "connection/closed",
          transportError: error,
          params: { message: error.message },
        };
        try {
          this.publish(this.disconnected);
        } finally {
          this.listeners.clear();
          terminateTree(child);
        }
      },
    });
    child.once("error", error => this.peer.close(cliSpawnError(error)));
    child.once("close", () => this.peer.close());
  }

  request<T>(
    method: string,
    params: unknown = {},
    timeoutMs = 30_000,
  ): Promise<T> {
    return this.peer.request<T>(method, params, {
      timeoutMs,
      settle: (response) => {
        if ("error" in response) {
          const { error } = response;
          if (error instanceof AcpRpcError) error.method = method;
          throw error instanceof CliTransportError ? error.forRequest(method) : error;
        }
        return response.value as T;
      },
    });
  }

  notify(method: string, params: unknown = {}) {
    void this.peer.notify(method, params).catch(() => {});
  }

  reply(id: RpcId, result: unknown) {
    const request = this.replies.get(id);
    this.replies.delete(id);
    request?.resolve(result);
  }

  reject(id: RpcId, message: string) {
    const request = this.replies.get(id);
    this.replies.delete(id);
    request?.reject(new AcpRpcError(-32601, message));
  }

  subscribe(listener: (message: RpcMessage) => void) {
    if (this.disconnected) {
      listener(this.disconnected);
      return () => {};
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close() {
    this.peer.close();
  }

  // On Windows the CLI owns its working directory until the process exits.
  // Register before the peer starts so an early exit cannot be missed.
  waitForExit() {
    return waitForCliExit(this.exited);
  }

  private publish(message: RpcMessage, params?: unknown) {
    const event =
      params === undefined
        ? message
        : { ...message, params: params as NonNullable<RpcMessage["params"]> };
    for (const listener of this.listeners) listener(event);
  }
}
