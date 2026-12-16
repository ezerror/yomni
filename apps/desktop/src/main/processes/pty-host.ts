import { spawn, type ChildProcess } from "node:child_process";
import { createConnection } from "node:net";
import type { Readable, Writable } from "node:stream";
import type {
  ProcessEvents,
  ProcessHandle,
  ProcessStart,
} from "./process-adapter";
import { endpoint, proof } from "./pty-endpoint";
import {
  receive,
  send,
  type PtyReply,
  type PtyRequest,
  type PtyTicket,
} from "./pty-protocol";

export function startIsolatedPty(
  input: ProcessStart,
  events: ProcessEvents,
  workerFile: string,
) {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  delete env.NODE_OPTIONS;
  const worker = spawn(process.execPath, [workerFile], {
    env,
    windowsHide: true,
    detached: !!input.terminalKey,
    stdio: ["pipe", "pipe", "ignore"],
  });
  return connect(worker.stdout, worker.stdin, events, { worker, input });
}

export function reconnectPty(ticket: PtyTicket, events: ProcessEvents) {
  const socket = createConnection(endpoint(ticket));
  return connect(socket, socket, events, { ticket });
}

function connect(
  source: Readable,
  sink: Writable,
  events: ProcessEvents,
  origin: { worker: ChildProcess; input: ProcessStart } | { ticket: PtyTicket },
): Promise<ProcessHandle> {
  return new Promise((resolve, reject) => {
    const worker = "worker" in origin ? origin.worker : undefined;
    let authenticated = !!worker;
    let running = false;
    let stopped = false;
    let closed = false;
    let retention: ((ok: boolean) => void) | undefined;
    const timeout = () => {
      finish(
        null,
        "timeout",
        Object.assign(new Error("Terminal connection timed out"), {
          code: "ETIMEDOUT",
        }),
      );
      if (!worker) source.destroy();
    };
    // A stale Windows pipe can remain busy until its current client exits.
    // Bound the initial handshake separately from processing a large replay.
    let startup = setTimeout(timeout, worker ? 15_000 : 1500).unref();
    function release() {
      closed = true;
      clearTimeout(startup);
      retention?.(false);
      sink.end();
      if (worker) worker.unref();
    }
    function finish(code: number | null, signal?: string, failure?: Error) {
      if (closed) return;
      release();
      if (!running)
        reject(failure ?? new Error("Terminal worker closed during startup"));
      else events.exit(code, signal);
    }
    function lost(code: number | null) {
      if (closed) return;
      if (running && !stopped)
        console.warn(
          "[ProcessAdapter] PTY worker closed unexpectedly",
          worker?.pid,
          code,
        );
      finish(null, "worker-exit");
    }
    worker?.once("error", (error) => finish(null, "error", error));
    worker?.once("close", lost);
    if (!worker) source.once("close", () => lost(null));
    else
      sink.on("error", () => {
        // EOF races with in-flight input. Drain stdout for the real status.
        if (!sink.destroyed) sink.destroy();
      });
    source.on("error", (error) => finish(null, "error", error));
    function request(message: PtyRequest) {
      if (closed || stopped || !sink.writable)
        throw new Error("Terminal process has exited");
      send(sink, message);
    }
    function setRetention(ticket: PtyTicket | null) {
      return new Promise<void>((accept, decline) => {
        if (retention) throw new Error("Terminal retention change is pending");
        request({ type: "retention", ticket });
        const timeout = setTimeout(() => retention?.(false), 5000);
        retention = (ok) => {
          clearTimeout(timeout);
          retention = undefined;
          if (ok) accept();
          else decline(new Error("Could not update terminal retention"));
        };
      });
    }
    receive<PtyReply>(
      source,
      (reply) => {
        if (closed) return;
        if (!authenticated && "ticket" in origin) {
          if (
            reply?.type !== "hello" ||
            typeof reply.challenge !== "string" ||
            reply.proof !== proof(origin.ticket, reply.challenge, "worker")
          )
            return finish(null, "protocol");
          authenticated = true;
          clearTimeout(startup);
          startup = setTimeout(timeout, 4000).unref();
          request({
            type: "claim",
            proof: proof(origin.ticket, reply.challenge, "host"),
          });
          return;
        }
        switch (reply.type) {
          case "replay":
            if (!running && !worker) events.replayFrom?.(reply.offset);
            break;
          case "started":
            if (running) return;
            running = true;
            clearTimeout(startup);
            resolve({
              pid: reply.pid,
              initialSize: { cols: reply.cols, rows: reply.rows },
              ...(reply.frame ? { frame: reply.frame } : {}),
              clearScrollback(through) {
                if (!closed && !stopped) request({ type: "clear", through });
              },
              setRetention,
              detach() {
                if (closed || stopped) return;
                if (sink.writable) send(sink, { type: "detach" });
                release();
              },
              write(data) {
                request({ type: "write", data });
              },
              resize(cols, rows) {
                if (!closed && !stopped)
                  request({ type: "resize", cols, rows });
              },
              setOutputPaused(value) {
                if (!closed && !stopped) request({ type: "pause", value });
              },
              stop() {
                if (closed || stopped) return;
                stopped = true;
                if (sink.writable) send(sink, { type: "stop" });
              },
            });
            break;
          case "retention":
            retention?.(reply.ok);
            break;
          case "data":
            events.output("pty", reply.data);
            break;
          case "exit":
            finish(reply.code, reply.signal);
            break;
          case "failure":
            finish(
              null,
              "error",
              Object.assign(new Error(reply.message), { code: reply.code }),
            );
            break;
        }
      },
      () => finish(null, "protocol"),
    );
    if ("input" in origin) request({ type: "start", input: origin.input });
  });
}
