import { createHash, randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { abortable } from "@yomni/plugin-sdk";
import { terminalHandoffError } from "@yomni/contracts";
import WebSocket from "ws";
import { connectTerminalServer, terminalDisconnected } from "./codex-terminal-connect";
import { spawnCli } from "../transport/launch";
import { rpcDestination, rpcErrorDetail, type RpcMessage } from "../transport/stdio-rpc";
import { terminateTree } from "../transport/terminate-tree";
import { codexPermissionConfig, type CodexApproval, type CodexWindowsSandbox } from "./codex-permissions";

export const codexTerminalTokenEnv = "YOMNI_CODEX_TERMINAL_TOKEN";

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
      child.off("close", ended);
      for (const reader of lines) reader.close();
      // readline pauses both pipes on close. The server keeps writing logs
      // after it announces its address, including during initialization.
      child.stdout.resume();
      child.stderr.resume();
    };
    const fail = (cause?: Error) => {
      cleanup();
      reject(cause ?? terminalDisconnected());
    };
    const ended = () => fail();
    const canceled = () => { cleanup(); reject(startup.reason); };
    child.once("error", fail);
    child.once("close", ended);
    startup.addEventListener("abort", canceled, { once: true });
    for (const reader of lines) reader.on("line", (line) => {
      const address = /^\s*listening on: (ws:\/\/127\.0\.0\.1:\d+)\s*$/.exec(line)?.[1];
      if (address) { cleanup(); resolve(address); }
    });
    if (startup.aborted) canceled();
  }).catch(async (error: unknown) => {
    await close();
    signal.throwIfAborted();
    throw terminalHandoffError("TERMINAL_LISTEN", "The local terminal service did not start.", error);
  });
  try {
    const client = await connectTerminalServer(endpoint, token, child, startup);
    socket = client;
    let sequence = 0;
    const pending = new Map<number, (response?: RpcMessage) => void>();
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
      for (const complete of pending.values()) complete();
      for (const listener of listeners) listener({ method: "connection/closed" });
      listeners.clear();
    });
    function request<T>(method: string, params: object): Promise<T> {
      if (client.readyState !== WebSocket.OPEN) return Promise.reject(terminalDisconnected());
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(Object.assign(new Error(`Codex did not answer ${method}.`), { code: "TIMEOUT" }));
        }, 10_000);
        pending.set(id, (response) => {
          pending.delete(id);
          clearTimeout(timer);
          if (!response) reject(terminalDisconnected());
          else if (response.error) reject(new Error(rpcErrorDetail(response.error)));
          else resolve(response.result as T);
        });
        try { client.send(JSON.stringify({ id, method, params })); }
        catch (error) {
          pending.delete(id);
          clearTimeout(timer);
          reject(error);
        }
      });
    }
    startup.throwIfAborted();
    await abortable(request("initialize", {
      clientInfo: { name: "yomni", title: "Yomni", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    }), startup);
    startup.throwIfAborted();
    if (client.readyState !== WebSocket.OPEN) throw terminalDisconnected();
    client.send(JSON.stringify({ method: "initialized" }));
    return { endpoint, token, request, close, subscribe(listener: (message: RpcMessage) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    } };
  } catch (error) {
    await close();
    signal.throwIfAborted();
    throw socket
      ? terminalHandoffError("TERMINAL_INITIALIZE", "The local terminal service did not initialize.", error)
      : terminalHandoffError("TERMINAL_CONNECT", "Could not connect to the local terminal service.", error);
  }
}
