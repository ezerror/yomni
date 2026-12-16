import type { Socket } from "node:net";
import type { Worker } from "node:worker_threads";
import type { IPty } from "node-pty";

// Keep all dependencies on node-pty 1.1's private Windows layout in one
// place. It has no public release-after-exit API, and kill() may target a
// process whose PID was already recycled. Other implementations can omit it.
interface WindowsNative {
  _isReady?: boolean;
  _agent?: {
    _useConpty?: boolean;
    exitCode?: number;
    inSocket?: Socket;
    outSocket?: Socket;
    _conoutSocketWorker?: { dispose?(): void; _worker?: Worker };
  };
}

const query = "\x1b[c";
const visibility = ["\x1b[1t", "\x1b[2t"];
const prefixes = [query, ...visibility];

/** ConPTY asks for primary device attributes before a view may be attached. */
function startup(
  raw: IPty,
  emit: (text: string) => void,
  waitForSize: boolean,
) {
  let pending = "";
  let acknowledge: ((send: boolean) => void) | undefined;
  let wait: ReturnType<typeof setTimeout> | undefined;
  const ready = () => {
    waitForSize = false;
    clearTimeout(wait);
    const reply = acknowledge;
    acknowledge = undefined;
    reply?.(true);
  };
  let active = true;
  const finish = () => {
    clearTimeout(wait);
    const reply = acknowledge;
    acknowledge = undefined;
    reply?.(false);
    if (!active) return;
    active = false;
    clearTimeout(deadline);
    const tail = pending;
    pending = "";
    if (tail) emit(tail);
  };
  const deadline = setTimeout(finish, 5000);
  deadline.unref();
  return {
    finish,
    ready,
    output(chunk: string) {
      if (acknowledge) {
        // Keep coalesced startup modes ahead of later writes, including when
        // they arrive split. Do not hold a process producing bulk output.
        pending += chunk;
        if (pending.length >= 65536) ready();
        return;
      }
      if (!active) return emit(chunk);
      const data = pending + chunk;
      pending = "";
      let offset = 0;
      while (visibility.some((v) => data.startsWith(v, offset))) offset += 4;
      const rest = data.slice(offset);
      if (rest.startsWith(query)) {
        finish();
        acknowledge = (send) => {
          const tail = pending;
          pending = "";
          if (send) {
            try {
              raw.write("\x1b[?1;2c");
            } catch {
              return emit(data + tail);
            }
          }
          const output =
            data.slice(0, offset) + rest.slice(query.length) + tail;
          if (output) emit(output);
        };
        // An interactive shell may cache its initial input column, even if a
        // subsequent resize reflows the prompt. Let the first view fit first.
        if (waitForSize && rest.length < 65536)
          wait = setTimeout(ready, 1500).unref();
        else ready();
      } else if (prefixes.some((prefix) => prefix.startsWith(rest))) {
        // At most three bytes retained, even across repeated visibility events.
        pending = rest;
        if (offset) emit(data.slice(0, offset));
      } else {
        finish();
        emit(data);
      }
    },
  };
}

export function observeWindowsPty(
  raw: IPty & WindowsNative,
  emit: (text: string) => void,
  broken: () => void,
  waitForSize = false,
) {
  const agent = raw._agent;
  if (agent?._useConpty === false) return;
  const relay = agent?._conoutSocketWorker;
  const handshake = startup(raw, emit, waitForSize);
  let closed = false;
  let size: [number, number] | undefined;
  const exited = () => closed || typeof agent?.exitCode === "number";
  const report = (source: string, error?: NodeJS.ErrnoException) => {
    if (exited()) return;
    console.warn("[ProcessAdapter] ConPTY", raw.pid, source, error?.code);
  };
  // node-pty wires its own output error handler only after connect. The
  // input pipe and worker otherwise have no error listeners at all.
  agent?.inSocket?.on("error", (error) => report("input", error));
  agent?.outSocket?.on("error", (error) => report("output", error));
  agent?.outSocket?.once("close", () => {
    // Give node-pty's normal close listener first chance to publish exit.
    queueMicrotask(() => {
      if (!closed) broken();
    });
  });
  relay?._worker?.on("error", (error) => {
    report("relay", error);
    if (!closed) broken();
  });
  return {
    exited,
    beforeInput: handshake.ready,
    output(chunk: string) {
      handshake.output(chunk);
      // node-pty replays deferred resize on its first data event, even if the
      // native process has already exited. Coalesce before that event instead.
      if (size)
        queueMicrotask(() => {
          if (!size || exited() || raw._isReady === false) return;
          const [cols, rows] = size;
          size = undefined;
          try {
            if (raw.cols !== cols || raw.rows !== rows) raw.resize(cols, rows);
          } catch (error) {
            report("resize", error as NodeJS.ErrnoException);
          } finally {
            handshake.ready();
          }
        });
    },
    resize(cols: number, rows: number) {
      if (raw._isReady === false) size = [cols, rows];
      else {
        size = undefined;
        if (raw.cols !== cols || raw.rows !== rows) raw.resize(cols, rows);
        handshake.ready();
      }
    },
    close(code: number | undefined, done: (code: number | null) => void) {
      closed = true;
      handshake.finish();
      // DLL mode does not release either endpoint after a natural exit.
      agent?.inSocket?.destroy();
      agent?.outSocket?.destroy();
      relay?.dispose?.();
      // EOF and process exit are posted from independent native threads.
      // Never turn an unknown result into exit 0 or replay the command.
      if (typeof code === "number" || !agent) return done(code ?? null);
      const deadline = Date.now() + 1000;
      const check = () => {
        if (typeof agent.exitCode === "number") return done(agent.exitCode);
        if (Date.now() >= deadline) {
          console.warn("[ProcessAdapter] Missing ConPTY exit code", raw.pid);
          return done(null);
        }
        setTimeout(check, 10);
      };
      check();
    },
  };
}
