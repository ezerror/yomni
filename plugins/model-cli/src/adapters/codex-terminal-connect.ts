import type { ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

const retryable = new Set(["ECONNREFUSED", "ECONNRESET", "EPIPE"]);

export function terminalDisconnected() {
  return Object.assign(new Error("The local terminal service closed."), { code: "CLOSED" });
}

function openSocket(
  endpoint: string, token: string, child: ChildProcess, signal: AbortSignal,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    if (child.exitCode !== null || child.signalCode !== null) throw terminalDisconnected();
    // ws exposes the socket error and HTTP status, including before upgrade.
    const socket = new WebSocket(endpoint, {
      headers: { Authorization: `Bearer ${token}` },
      followRedirects: false,
      perMessageDeflate: false,
    });
    let opening = true;
    const detach = () => {
      opening = false;
      signal.removeEventListener("abort", cancelled);
      child.off("close", closed);
    };
    const fail = (cause: unknown) => {
      // After open the RPC owner handles disconnection via the close event.
      if (!opening) return;
      detach();
      socket.terminate();
      reject(cause);
    };
    const closed = () => fail(terminalDisconnected());
    const cancelled = () => fail(signal.reason);
    socket.on("error", fail);
    socket.once("unexpected-response", (_request, response) => {
      fail(Object.assign(new Error("The terminal service refused the connection."), {
        code: "CONNECTION_FAILED", statusCode: response.statusCode,
      }));
    });
    socket.once("open", () => {
      if (!opening) return;
      detach();
      resolve(socket);
    });
    socket.once("close", closed);
    child.once("close", closed);
    signal.addEventListener("abort", cancelled, { once: true });
    if (signal.aborted) cancelled();
  });
}

/** Retry only a failed socket upgrade to the same live local child. Never
 * replay initialize, a thread request, a PTY launch or a user message. */
export async function connectTerminalServer(
  endpoint: string, token: string, child: ChildProcess, signal: AbortSignal,
) {
  for (let attempt = 0; ; attempt++) {
    try { return await openSocket(endpoint, token, child, signal); }
    catch (error) {
      signal.throwIfAborted();
      const code = (error as NodeJS.ErrnoException)?.code;
      if (attempt >= 2 || !code || !retryable.has(code) ||
          child.exitCode !== null || child.signalCode !== null) throw error;
      try { await delay(60 * 2 ** attempt, undefined, { signal }); }
      catch (cause) { throw signal.aborted ? signal.reason : cause; }
    }
  }
}
