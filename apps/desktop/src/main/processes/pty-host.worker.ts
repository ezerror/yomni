import { startNativeProcess, type ProcessHandle } from "./process-adapter";
import { receive, send, type PtyRequest, type PtyReply } from "./pty-protocol";

// One native PTY per process. In particular, node-pty 1.1's Windows exit
// threads must never concurrently mutate the same native handle table.
let handle: ProcessHandle | undefined;
let started = false;
let ending = false;
let paused = false;
let draining = false;
let disconnected = false;

function finish(reply: PtyReply) {
  if (ending) return;
  ending = true;
  process.stdin.pause();
  if (disconnected) return process.exit(0);
  process.stdout.end(JSON.stringify(reply) + "\n", () => process.exit(0));
}

function stop() {
  if (disconnected) return;
  disconnected = true;
  handle?.stop();
  if (!started || ending) process.exit(0);
}

function failure(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code;
  finish({
    type: "failure",
    message: error instanceof Error ? error.message : "PTY startup failed",
    ...(code ? { code } : {}),
  });
}

async function launch(input: Extract<PtyRequest, { type: "start" }>["input"]) {
  started = true;
  try {
    if (input.mode !== "pty") throw new Error("Expected a PTY");
    handle = await startNativeProcess(input, {
      output(_, data) {
        if (ending || disconnected) return;
        if (!send(process.stdout, { type: "data", data }) && !draining) {
          draining = true;
          handle?.setOutputPaused?.(true);
          process.stdout.once("drain", () => {
            draining = false;
            if (!paused && !ending) handle?.setOutputPaused?.(false);
          });
        }
      },
      exit(code, signal) {
        finish({ type: "exit", code, ...(signal ? { signal } : {}) });
      },
    });
    if (disconnected) return handle.stop();
    if (!handle.pid) throw new Error("PTY has no process identifier");
    send(process.stdout, { type: "started", pid: handle.pid });
  } catch (error) {
    handle?.stop();
    failure(error);
  }
}

process.stdin.once("error", stop);
process.stdin.once("end", stop);
process.stdout.on("error", stop);
receive<PtyRequest>(
  process.stdin,
  (request) => {
    if (ending || disconnected) return;
    if (!started && request.type === "start") return void launch(request.input);
    if (!handle) return stop();
    try {
      switch (request.type) {
        case "write":
          handle.write(request.data);
          break;
        case "resize":
          handle.resize(request.cols, request.rows);
          break;
        case "pause":
          paused = request.value;
          handle.setOutputPaused?.(paused || draining);
          break;
        case "stop":
          handle.stop();
          break;
      }
    } catch {
      // A native exit can win a race with an in-flight write or resize. The
      // final status still comes from draining the actual child.
      handle.stop();
    }
  },
  stop,
);
