import type { Readable, Writable } from "node:stream";
import {
  startNativeProcess,
  type ProcessHandle,
  type ProcessStart,
} from "./process-adapter";
import { listenForReattach } from "./pty-endpoint";
import {
  receive,
  send,
  type PtyRequest,
  type PtyReply,
  type PtyTicket,
} from "./pty-protocol";
import { PtyReplay } from "./pty-replay";
import { PtyScreen } from "./pty-screen";

// One native PTY per process. The shell's launch is accepted exactly once,
// over the private bootstrap pipe. A reconnect can only claim that same PTY.
interface Client {
  source: Readable;
  sink: Writable;
  unsubscribe(): void;
  paused: boolean;
  draining: boolean;
}
let handle: ProcessHandle | undefined;
let client: Client | undefined;
let launched = false;
let ending = false;
let stopping = false;
let cols = 100;
let rows = 30;
let replay: PtyReplay | undefined;
let screen: PtyScreen | undefined;
let screenBusy = false;
let unlisten: (() => void) | undefined;
let arming = false;

function syncReads() {
  if (!ending && !stopping)
    handle?.setOutputPaused?.(
      screenBusy || !!client?.paused || !!client?.draining,
    );
}

function retainScreen() {
  if (!replay || screen) return;
  const next = new PtyScreen(
    cols,
    rows,
    (response) => {
      // The screen tags each write at receipt. An offline query can finish
      // parsing after a client connects, before its snapshot is delivered.
      if (handle && !stopping && !ending) {
        try {
          handle.write(response);
        } catch {
          stop();
        }
      }
    },
    (held) => {
      screenBusy = held;
      syncReads();
    },
  );
  replay.drainTo((data, width, height) => {
    next.resize(width, height);
    next.write(data, false);
  });
  next.resize(cols, rows);
  screen = next;
}

function dropScreen() {
  screen?.dispose();
  screen = undefined;
}

function finish(reply: PtyReply) {
  if (ending) return;
  ending = true;
  dropScreen();
  unlisten?.();
  if (!client) return process.exit(0);
  client.source.pause();
  client.sink.end(JSON.stringify(reply) + "\n", () => process.exit(0));
}

function stop() {
  if (stopping || ending) return;
  stopping = true;
  unlisten?.();
  unlisten = undefined;
  handle?.stop();
  if (!launched) process.exit(0);
}

function disconnect(owner: Client) {
  if (client !== owner) return;
  client = undefined;
  owner.unsubscribe();
  owner.source.pause();
  if (ending) return process.exit(0);
  if (!unlisten) stop();
  else syncReads();
}

function output(data: string) {
  const current = client;
  if (ending || !current) return;
  if (send(current.sink, { type: "data", data }) || current.draining) return;
  current.draining = true;
  syncReads();
  current.sink.once("drain", () => {
    current.draining = false;
    if (client === current) syncReads();
  });
}

function shellExited(pid: number) {
  if (handle?.hasExited?.()) return true;
  // After a natural exit ConPTY's EOF and process-exit callbacks may still
  // be pending. Probe only this worker's existing child, never a stored PID.
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

async function announce(restoring = false) {
  const owner = client;
  if (!owner || !handle?.pid) return;
  // Replay and live bytes travel over the same stream. The cursor ties the
  // screen to the raw bytes already parsed when the attach request arrived.
  let frame;
  if (restoring && replay) {
    send(owner.sink, { type: "replay", offset: replay.base });
    replay.drainTo(output);
    frame = await screen?.snapshot(replay.end);
  }
  if (owner !== client || ending || stopping) return;
  if (restoring && shellExited(handle.pid))
    return finish({
      type: "failure",
      code: "ENOENT",
      message: "Terminal has ended",
    });
  send(owner.sink, {
    type: "started",
    pid: handle.pid,
    cols,
    rows,
    ...(frame ? { frame } : {}),
  });
}

async function retain(owner: Client, ticket: PtyTicket | null) {
  const respond = (ok: boolean) => {
    if (owner === client && !ending)
      send(owner.sink, { type: "retention", ok });
  };
  if (!replay || stopping || arming) return respond(false);
  if (ticket === null) {
    unlisten?.();
    unlisten = undefined;
    dropScreen();
    return respond(true);
  }
  if (unlisten) return respond(false);
  arming = true;
  try {
    retainScreen();
    const close = await listenForReattach(ticket, (socket) => {
      if (client || ending || stopping || !unlisten) return false;
      bind(socket, socket, false);
      void announce(true);
      return true;
    });
    if (owner !== client || ending || stopping) {
      close();
      dropScreen();
    } else {
      unlisten = close;
      respond(true);
    }
  } catch {
    dropScreen();
    respond(false);
  } finally {
    arming = false;
  }
}

async function launch(input: ProcessStart) {
  launched = true;
  try {
    if (input.mode !== "pty") throw new Error("Expected a PTY");
    cols = input.cols ?? cols;
    rows = input.rows ?? rows;
    if (input.terminalKey) replay = new PtyReplay();
    handle = await startNativeProcess(input, {
      output(_, data) {
        replay?.append(data, cols, rows);
        screen?.write(data, !client);
        output(data);
      },
      exit(code, signal) {
        finish({ type: "exit", code, ...(signal ? { signal } : {}) });
      },
    });
    if (stopping) return handle.stop();
    if (!handle.pid) throw new Error("PTY has no process identifier");
    await announce();
  } catch (error) {
    handle?.stop();
    const code = (error as NodeJS.ErrnoException)?.code;
    finish({
      type: "failure",
      message: error instanceof Error ? error.message : "PTY startup failed",
      ...(code ? { code } : {}),
    });
  }
}

function bind(source: Readable, sink: Writable, bootstrap: boolean) {
  const owner: Client = {
    source,
    sink,
    unsubscribe() {},
    paused: false,
    draining: false,
  };
  client = owner;
  const lost = () => disconnect(owner);
  source.on("error", lost);
  source.once("end", lost);
  source.once("close", lost);
  if (source !== (sink as unknown)) sink.on("error", lost);
  owner.unsubscribe = receive<PtyRequest>(
    source,
    (request) => {
      if (ending || owner !== client || stopping) return;
      if (bootstrap && !launched && request.type === "start")
        return void launch(request.input);
      if (!handle) return stop();
      try {
        switch (request.type) {
          case "write":
            handle.write(request.data);
            break;
          case "resize":
            handle.resize(request.cols, request.rows);
            cols = request.cols;
            rows = request.rows;
            screen?.resize(cols, rows);
            break;
          case "pause":
            owner.paused = request.value;
            syncReads();
            break;
          case "clear":
            if (
              replay &&
              Number.isSafeInteger(request.through) &&
              request.through >= replay.base &&
              request.through <= replay.end
            ) {
              replay.clearThrough(request.through);
              if (request.through === replay.end) {
                try {
                  handle.clearScrollback?.(request.through);
                } catch {
                  /* The view can still clear its own scrollback. */
                }
              }
              if (screen && request.through !== replay.end) {
                dropScreen();
                retainScreen();
              } else screen?.clear();
            }
            break;
          case "retention":
            void retain(owner, request.ticket);
            break;
          case "detach":
            disconnect(owner);
            sink.end();
            break;
          case "stop":
            stop();
            break;
        }
      } catch {
        // The native exit can win a race with an in-flight write or resize.
        stop();
      }
    },
    lost,
  );
}

bind(process.stdin, process.stdout, true);
