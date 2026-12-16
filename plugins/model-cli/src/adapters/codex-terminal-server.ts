import { createHash, randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { abortable } from "@yomni/plugin-sdk";
import { spawnCli } from "../transport/launch";
import { rpcDestination, rpcErrorDetail, type RpcMessage } from "../transport/stdio-rpc";
import { terminateTree } from "../transport/terminate-tree";
import { codexPermissionConfig, type CodexApproval, type CodexWindowsSandbox } from "./codex-permissions";

export const codexTerminalTokenEnv = "YOMNI_CODEX_TERMINAL_TOKEN";

// Node's WebSocket supports request headers in addition to the DOM signature.
const NodeWebSocket = WebSocket as unknown as new (
  url: string, options: { headers: Record<string, string> },
) => WebSocket;

/** One authenticated local App Server per terminal conversation. */
export async function startCodexTerminalServer(
  executable: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  approval: CodexApproval,
  windowsSandbox?: CodexWindowsSandbox,
) {
  signal.throwIfAborted();
  const token = randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(token).digest("hex");
  const child = spawnCli(executable, [
    "app-server", "--listen", "ws://127.0.0.1:0",
    "--ws-auth", "capability-token", "--ws-token-sha256", hash,
    ...codexPermissionConfig(approval, windowsSandbox),
  ], { cwd, env, replaceEnv: true });
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let socket: WebSocket | undefined;
  const startup = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  let closing = false;
  const close = async () => {
    if (!closing) {
      closing = true;
      socket?.close();
      terminateTree(child);
    }
    await exited;
  };
  const endpoint = await new Promise<string>((resolve, reject) => {
    const lines = [child.stdout, child.stderr].map((input) => createInterface({ input }));
    const cleanup = () => {
      startup.removeEventListener("abort", canceled);
      for (const reader of lines) reader.close();
      // readline pauses both pipes on close. The server keeps writing logs
      // after it announces its address, including during initialization.
      child.stdout.resume();
      child.stderr.resume();
    };
    const fail = (cause?: Error) => {
      cleanup();
      reject(new Error("Could not start the local Codex terminal server.", { cause }));
    };
    const canceled = () => { cleanup(); reject(startup.reason); };
    child.once("error", fail);
    child.once("close", () => fail());
    startup.addEventListener("abort", canceled, { once: true });
    for (const reader of lines) reader.on("line", (line) => {
      const address = /^\s*listening on: (ws:\/\/127\.0\.0\.1:\d+)\s*$/.exec(line)?.[1];
      if (address) { cleanup(); resolve(address); }
    });
    if (startup.aborted) canceled();
  }).catch(async (error: unknown) => { await close(); throw error; });
  try {
    const client = new NodeWebSocket(endpoint, { headers: { Authorization: `Bearer ${token}` } });
    socket = client;
    await new Promise<void>((resolve, reject) => {
      const canceled = () => reject(startup.reason);
      startup.addEventListener("abort", canceled, { once: true });
      client.addEventListener("open", () => {
        startup.removeEventListener("abort", canceled);
        resolve();
      }, { once: true });
      client.addEventListener("error", () => {
        startup.removeEventListener("abort", canceled);
        reject(new Error("Could not connect to the local Codex terminal server."));
      }, { once: true });
      if (startup.aborted) canceled();
    });
    let sequence = 0;
    const pending = new Map<number, (response: RpcMessage) => void>();
    const listeners = new Set<(message: RpcMessage) => void>();
    client.addEventListener("message", ({ data }) => {
      if (typeof data !== "string") return;
      let response: RpcMessage;
      try { response = JSON.parse(data) as RpcMessage; }
      catch { return; }
      const destination = rpcDestination(response);
      if (typeof destination === "number") pending.get(destination)?.(response);
      else if (destination === "incoming") for (const listener of listeners) listener(response);
    });
    client.addEventListener("close", () => {
      for (const complete of pending.values()) complete({ error: { message: "Codex terminal disconnected." } });
      for (const listener of listeners) listener({ method: "connection/closed" });
      listeners.clear();
    });
    function request<T>(method: string, params: object): Promise<T> {
      if (client.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Codex terminal disconnected."));
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Codex did not answer ${method}.`));
        }, 10_000);
        pending.set(id, (response) => {
          pending.delete(id);
          clearTimeout(timer);
          if (response.error) reject(new Error(rpcErrorDetail(response.error)));
          else resolve(response.result as T);
        });
        client.send(JSON.stringify({ id, method, params }));
      });
    }
    startup.throwIfAborted();
    await abortable(request("initialize", {
      clientInfo: { name: "yomni", title: "Yomni", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    }), startup);
    startup.throwIfAborted();
    client.send(JSON.stringify({ method: "initialized" }));
    return { endpoint, token, request, close, subscribe(listener: (message: RpcMessage) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    } };
  } catch (error) {
    await close();
    throw error;
  }
}
