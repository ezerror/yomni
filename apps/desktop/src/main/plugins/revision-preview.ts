import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import type { RevisionPreview } from "@anypal/contracts";
import { PluginRevisionStore } from "./plugin-revisions";

/** Explicitly trusted code only. No inherited credentials or production storage. */
export class RevisionPreviewRunner {
  private busy = false;
  private child: ChildProcess | undefined;
  private closed = false;
  private readonly lifetime = new AbortController();
  private done: Promise<void> = Promise.resolve();
  private finishDone: (() => void) | undefined;
  constructor(
    private readonly store: PluginRevisionStore,
    private readonly worker: string,
    private readonly prepare: (
      directory: string,
      digest: string,
      signal?: AbortSignal,
    ) => Promise<string>,
    private readonly timeoutMs = 10_000,
  ) {}
  close(): Promise<void> {
    this.closed = true;
    this.lifetime.abort(new Error("Preview cancelled by shutdown"));
    this.child?.kill();
    return this.done;
  }

  async run(
    id: string,
    expectedDigest: string,
    signal?: AbortSignal,
  ): Promise<RevisionPreview> {
    if (this.closed || this.busy)
      throw new Error("Preview runner unavailable or busy");
    this.busy = true;
    const invocation = AbortSignal.any([
      this.lifetime.signal,
      ...(signal ? [signal] : []),
    ]);
    this.done = new Promise((resolve) => {
      this.finishDone = resolve;
    });
    try {
      const { preview, directory, artifact } =
        await this.store.createPreview(id);
      try {
        if (preview.artifactDigest !== expectedDigest)
          throw new Error("Candidate changed after confirmation");
        if (this.closed) throw new Error("Preview runner closed");
        invocation.throwIfAborted();
        const prepared = await this.prepare(
          artifact,
          preview.artifactDigest,
          invocation,
        );
        invocation.throwIfAborted();
        const result = await this.execute(
          {
            artifact: prepared,
            digest: preview.artifactDigest,
            storage: join(directory, "storage"),
          },
          directory,
          invocation,
        );
        Object.assign(preview, result);
      } catch (error) {
        preview.status = "failed";
        preview.detail = String(error).slice(0, 4000);
      }
      await this.store.finishPreview(preview);
      return preview;
    } finally {
      this.busy = false;
      this.child = undefined;
      this.finishDone?.();
    }
  }

  private execute(
    input: { artifact: string; digest: string; storage: string },
    cwd: string,
    signal?: AbortSignal,
  ): Promise<Pick<RevisionPreview, "status" | "detail" | "output">> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [this.worker], {
        cwd,
        windowsHide: true,
        env: {
          ELECTRON_RUN_AS_NODE: "1",
          ...(process.env.SystemRoot
            ? { SystemRoot: process.env.SystemRoot }
            : {}),
          TEMP: cwd,
          TMP: cwd,
          HOME: cwd,
          USERPROFILE: cwd,
        },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
      this.child = child;
      let output = "";
      let result: { passed: boolean; detail?: string } | undefined;
      let failure: string | undefined;
      const cancel = () => {
        failure = "Preview cancelled";
        child.kill();
      };
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
      const timer = setTimeout(() => {
        failure = "Preview timed out";
        child.kill();
      }, this.timeoutMs);
      const capture = (chunk: Buffer) => {
        output = (output + chunk.toString("utf8")).slice(0, 16000);
      };
      child.stdout?.on("data", capture);
      child.stderr?.on("data", capture);
      child.on("message", (message: unknown) => {
        if (
          message &&
          typeof message === "object" &&
          "passed" in message &&
          typeof message.passed === "boolean"
        ) {
          const detail =
            "detail" in message && typeof message.detail === "string"
              ? message.detail.slice(0, 4000)
              : undefined;
          result = { passed: message.passed, ...(detail ? { detail } : {}) };
        }
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        reject(error);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        child.stdout?.destroy();
        child.stderr?.destroy();
        const passed = !failure && !this.closed && code === 0 && result?.passed;
        resolve({
          status: passed ? "passed" : "failed",
          output,
          ...(!passed
            ? {
                detail:
                  failure ??
                  (this.closed
                    ? "Preview cancelled by shutdown"
                    : (result?.detail ??
                      `Preview process exited without success (${code})`)),
              }
            : {}),
        });
      });
      child.send(input, (error) => {
        if (error) {
          failure = String(error);
          child.kill();
        }
      });
    });
  }
}
