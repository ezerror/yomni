import { mkdir, realpath, rmdir } from "node:fs/promises";
import { join } from "node:path";
import {
  sanitizeCommandDiagnostic,
  spawn,
  type ChildProcess,
} from "@yomni/plugin-sdk/workspace-process";
import type { PluginContext, TaskHandle } from "@yomni/contracts";
import type {
  ProjectCloneInput,
  ProjectCloneStatus,
} from "@yomni/plugin-sdk/projects";
import type { ProjectService } from "./project-service";

type Progress = { completed: number; total?: number; message?: string };
type CloneFailure =
  | "targetExists"
  | "gitUnavailable"
  | "authenticationFailed"
  | "repositoryUnavailable"
  | "cloneFailed";
class CloneError extends Error {
  constructor(readonly code: CloneFailure) {
    super(code);
  }
}

/** Stop only the process tree created by this clone, including Git's SSH helpers. */
function stopClone(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null) return Promise.resolve();
  if (process.platform !== "win32") {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill();
    }
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const stop = spawn(
      "taskkill.exe",
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore" },
    );
    stop.once("error", () => {
      child.kill();
      resolve();
    });
    stop.once("close", (code) => {
      if (code !== 0 && child.exitCode === null) child.kill();
      resolve();
    });
  });
}

export async function runCloneGit(
  input: ProjectCloneInput,
  path: string,
  signal: AbortSignal,
  update: (progress: Progress) => void,
): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      "git",
      ["clone", "--progress", "--", input.repository.trim(), "."],
      {
        cwd: path,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );
    let diagnosticClipped = false;
    let diagnostic = "",
      pending = "",
      failure: Error | undefined;
    let stopping: Promise<void> | undefined;
    const abort = () => {
      stopping ??= stopClone(child);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    const output = (text: string) => {
      diagnostic += text;
      if (diagnostic.length > 8192) {
        diagnosticClipped = true;
        diagnostic = diagnostic.slice(-8192);
      }
      pending += text;
      const lines = pending.split(/[\r\n]+/);
      pending = (lines.pop() ?? "").slice(-8192);
      for (const line of lines) {
        const match =
          /^(Receiving objects|Resolving deltas|Updating files|Checking out files):\s+(\d+)%/i.exec(
            line.trim(),
          );
        if (match && !signal.aborted)
          update({
            completed: Number(match[2]),
            total: 100,
            message: /^Receiving/i.test(match[1]!)
              ? "receiving"
              : /^Resolving/i.test(match[1]!)
                ? "resolving"
                : "checkout",
          });
      }
    };
    child.stdout?.setEncoding("utf8").on("data", output);
    child.stderr?.setEncoding("utf8").on("data", output);
    child.once("error", (cause) => {
      failure = cause;
    });
    child.once("close", async (code) => {
      signal.removeEventListener("abort", abort);
      await stopping;
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      if (failure) {
        reject(
          (failure as NodeJS.ErrnoException).code === "ENOENT"
            ? new CloneError("gitUnavailable")
            : failure,
        );
        return;
      }
      if (code === 0) {
        resolve();
        return;
      }
      const detail = sanitizeCommandDiagnostic(diagnostic, diagnosticClipped);
      console.warn("Git clone failed", detail);
      reject(
        new CloneError(
          /authentication failed|permission denied|could not read username|terminal prompts disabled/i.test(
            detail,
          )
            ? "authenticationFailed"
            : /repository.*not found|does not exist|not a git repository|could not resolve|unable to access|could not read from remote/i.test(
                  detail,
                )
              ? "repositoryUnavailable"
              : "cloneFailed",
        ),
      );
    });
  });
}

/** This pre-project operation uses the SDK's workspace-process API and a managed task. */
export async function cloneProjectDirectory(
  input: ProjectCloneInput,
  signal: AbortSignal,
  update: (progress: Progress) => void,
  run: typeof runCloneGit = runCloneGit,
): Promise<string> {
  const parent = await realpath(input.parent);
  const path = join(parent, input.name.trim());
  signal.throwIfAborted();
  try {
    await mkdir(path);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "EEXIST")
      throw new CloneError("targetExists");
    throw cause;
  }
  let succeeded = false;
  try {
    update({ completed: 0, message: "starting" });
    await run(input, path, signal, update);
    signal.throwIfAborted();
    succeeded = true;
    return path;
  } finally {
    // Keep any nonempty partial checkout available; never recursively remove user files.
    if (!succeeded) await rmdir(path).catch(() => {});
  }
}

export class ProjectClones {
  private readonly tasks = new Map<
    string,
    { task: TaskHandle; path?: string; project?: import("@yomni/plugin-sdk/projects").ProjectReceipt; error?: CloneFailure }
  >();
  constructor(
    private readonly host: PluginContext,
    private readonly projects: ProjectService,
  ) {}
  start(input: ProjectCloneInput, locale = "en"): Promise<ProjectCloneStatus> {
    if (!this.host.tasks) throw new Error("Project cloning is unavailable");
    if (
      !this.host.grantedPermissions.has("yomni.process.spawn") ||
      !this.host.grantedPermissions.has("yomni.fs.write")
    )
      throw new Error("CLONE_PERMISSION_REQUIRED");
    const entry: { task: TaskHandle; path?: string; project?: import("@yomni/plugin-sdk/projects").ProjectReceipt; error?: CloneFailure } = {
      task: undefined!,
    };
    const task = this.host.tasks.start({
      title: locale.startsWith("zh")
        ? `克隆 ${input.name}`
        : `Clone ${input.name}`,
      scope: "plugin",
      run: async ({ signal, update }) => {
        try {
          const messages: Record<string, string> = locale.startsWith("zh")
            ? {
                starting: "正在连接仓库",
                receiving: "正在接收对象",
                resolving: "正在解析增量",
                checkout: "正在检出文件",
              }
            : {
                starting: "Connecting to repository",
                receiving: "Receiving objects",
                resolving: "Resolving deltas",
                checkout: "Checking out files",
              };
          const path = await cloneProjectDirectory(input, signal, (progress) =>
            update({
              ...progress,
              message: messages[progress.message ?? "starting"],
            }),
          );
          entry.path = path;
          signal.throwIfAborted();
          entry.project = await this.projects.importDirectory(
            path,
            input.name,
            signal,
            input.appearance,
          );
          return { path };
        } catch (cause) {
          console.warn(
            "Project clone task failed",
            cause instanceof Error
              ? sanitizeCommandDiagnostic(cause.message)
              : "Clone failed",
          );
          entry.error =
            cause instanceof CloneError ? cause.code : "cloneFailed";
          throw cause;
        }
      },
    });
    entry.task = task;
    this.tasks.set(task.id, entry);
    void task.result().catch(() => {});
    return this.status(task.id);
  }
  async status(id: string): Promise<ProjectCloneStatus> {
    const entry = this.tasks.get(id);
    if (!entry) throw new Error("Clone task is no longer available");
    const snapshot = await entry.task.snapshot();
    const { error: _error, ...safe } = snapshot;
    return {
      ...safe,
      ...(entry.path ? { path: entry.path } : {}),
      ...(entry.project ? { project:entry.project }:{}),
      ...(entry.error && snapshot.status === "failed"
        ? { failure: entry.error }
        : {}),
    };
  }
  async cancel(id: string): Promise<void> {
    const entry = this.tasks.get(id);
    if (!entry) throw new Error("Clone task is no longer available");
    await entry.task.cancel();
  }
}
