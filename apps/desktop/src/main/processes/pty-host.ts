import { spawn } from "node:child_process";
import type {
  ProcessEvents,
  ProcessHandle,
  ProcessStart,
} from "./process-adapter";
import { receive, send, type PtyReply, type PtyRequest } from "./pty-protocol";

export function startIsolatedPty(
  input: ProcessStart,
  events: ProcessEvents,
  workerFile: string,
): Promise<ProcessHandle> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
    };
    delete env.NODE_OPTIONS;
    const worker = spawn(process.execPath, [workerFile], {
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let running = false;
    let stopped = false;
    let closed = false;
    const startup = setTimeout(() => finish(null, "timeout"), 15_000);
    startup.unref();
    const finish = (code: number | null, signal?: string, failure?: Error) => {
      if (closed) return;
      closed = true;
      clearTimeout(startup);
      worker.stdin.end();
      if (!running) {
        reject(failure ?? new Error("Terminal worker closed during startup"));
      } else {
        events.exit(code, signal);
      }
    };
    worker.once("error", (error) => finish(null, "error", error));
    worker.once("close", (code) => {
      if (closed) return;
      console.warn(
        "[ProcessAdapter] PTY worker closed unexpectedly",
        worker.pid,
        code,
      );
      finish(null, "worker-exit");
    });
    worker.stdin.on("error", () => {
      // EOF races with in-flight input. Drain stdout for the real status.
      if (!worker.stdin.destroyed) worker.stdin.destroy();
    });
    worker.stdout.once("error", () => finish(null, "error"));
    function request(message: PtyRequest) {
      if (closed || stopped || !worker.stdin.writable)
        throw new Error("Terminal process has exited");
      send(worker.stdin, message);
    }
    receive<PtyReply>(
      worker.stdout,
      (reply) => {
        if (closed) return;
        switch (reply.type) {
          case "started":
            if (running) return;
            running = true;
            clearTimeout(startup);
            resolve({
              pid: reply.pid,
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
                if (worker.stdin.writable) send(worker.stdin, { type: "stop" });
              },
            });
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
    request({ type: "start", input });
  });
}
