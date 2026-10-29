import WebSocket, { type ClientOptions } from "ws";
import { object, pause, type Json } from "./enterprise-common";

/** QQ and Discord share the sequenced HELLO/IDENTIFY/heartbeat/resume protocol. */
export function createJsonGateway(options: {
  signal: AbortSignal;
  socketOptions?: ClientOptions;
  url(): Promise<string>;
  identify(): Promise<Json>;
  resume(sessionId: string, sequence: number): Promise<Json>;
  dispatch(type: string, data: Json): Promise<void>;
  ready(): void;
  disconnected(): void;
  error(error: unknown): void;
}) {
  let socket: WebSocket | undefined;
  let sessionId = "";
  let sequence: number | undefined;
  let task: Promise<void> | undefined;
  let reconnect = 1000;
  const connect = async () => {
    const url = await options.url();
    options.signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, {
        handshakeTimeout: 20000,
        ...options.socketOptions,
      });
      socket = ws;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let acknowledged = true;
      const send = (value: Json) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value));
      };
      const beat = () => {
        if (!acknowledged) {
          ws.terminate();
          return;
        }
        acknowledged = false;
        send({ op: 1, d: sequence ?? null });
      };
      const abort = () => ws.terminate();
      options.signal.addEventListener("abort", abort, { once: true });
      const onPayload = async (payload: Json) => {
        if (options.signal.aborted) return;
        if (typeof payload.s === "number") sequence = payload.s;
        if (payload.op === 10) {
          clearInterval(heartbeat);
          heartbeat = setInterval(
            beat,
            Math.max(1000, Number(payload.d?.heartbeat_interval) || 30000),
          );
          heartbeat.unref();
          send(
            sessionId && sequence !== undefined
              ? await options.resume(sessionId, sequence)
              : await options.identify(),
          );
        } else if (payload.op === 11) acknowledged = true;
        else if (payload.op === 1) {
          acknowledged = true;
          beat();
        } else if (payload.op === 7) ws.close(4000, "Reconnect requested");
        else if (payload.op === 9) {
          if (!payload.d) {
            sessionId = "";
            sequence = undefined;
          }
          ws.close(4000, "Session reset");
        } else if (payload.op === 0) {
          if (payload.t === "READY") {
            sessionId = String(payload.d?.session_id || "");
            reconnect = 1000;
            options.ready();
          } else if (payload.t === "RESUMED") {
            reconnect = 1000;
            options.ready();
          }
          await options.dispatch(String(payload.t || ""), object(payload.d));
        }
      };
      ws.on("message", (data) => {
        try {
          void onPayload(object(JSON.parse(data.toString()))).catch((error) => {
            options.error(error);
            ws.terminate();
          });
        } catch (error) {
          options.error(error);
          ws.terminate();
        }
      });
      ws.on("error", reject);
      ws.on("close", () => {
        clearInterval(heartbeat);
        options.signal.removeEventListener("abort", abort);
        if (socket === ws) socket = undefined;
        resolve();
      });
      if (options.signal.aborted) abort();
    });
  };
  return {
    start() {
      task ??= (async () => {
        while (!options.signal.aborted) {
          try {
            await connect();
          } catch (error) {
            if (!options.signal.aborted) options.error(error);
          }
          if (options.signal.aborted) break;
          options.disconnected();
          await pause(reconnect, options.signal);
          reconnect = Math.min(30000, reconnect * 2);
        }
      })().catch((error) => {
        if (!options.signal.aborted) options.error(error);
      });
    },
    async stop() {
      socket?.terminate();
      await task;
    },
  };
}

/** Probe includes the platform's authenticated READY, never just a TCP open. */
export async function probeJsonGateway(options: {
  signal: AbortSignal;
  socketOptions?: ClientOptions;
  url(): Promise<string>;
  identify(): Promise<Json>;
}): Promise<void> {
  const controller = new AbortController();
  const signal = AbortSignal.any([
    options.signal,
    controller.signal,
    AbortSignal.timeout(25000),
  ]);
  let ready!: () => void, fail!: (error: unknown) => void;
  const result = new Promise<void>((resolve, reject) => {
    ready = resolve;
    fail = reject;
  });
  const abort = () =>
    fail(
      new Error("The platform connection check was cancelled or timed out."),
    );
  signal.addEventListener("abort", abort, { once: true });
  const gateway = createJsonGateway({
    ...options,
    signal,
    ready,
    disconnected: () =>
      fail(
        new Error("The platform closed the connection before authentication."),
      ),
    error: fail,
    resume: async () => options.identify(),
    dispatch: async () => {},
  });
  try {
    signal.throwIfAborted();
    gateway.start();
    await result;
  } finally {
    controller.abort();
    signal.removeEventListener("abort", abort);
    await gateway.stop();
  }
}
