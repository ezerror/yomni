import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { stat } from "@yomni/plugin-sdk/workspace-fs";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import type { PluginContext } from "@yomni/plugin-sdk";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { gitRunner, type Commands } from "./git";
import { repositoryScripts, type ProjectScript } from "./scripts";

const key = (value: string) => createHash("sha256").update(value).digest("hex");
const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT";

/** Approvals belong to the project. Completion belongs to this particular Git worktree. */
export class WorktreeSetup {
  private active = new Map<string, Promise<string | void>>();
  constructor(private readonly storage: string) {}

  private approvals(project: string) {
    return join(this.storage, "worktree-setup", key(project), "enabled");
  }

  async enabled(project: string) {
    try {
      return new Set(await readdir(this.approvals(project)));
    } catch (error) {
      if (missing(error)) return new Set<string>();
      throw error;
    }
  }

  async select(
    project: string,
    script: ProjectScript,
    enabled: boolean,
    locale: string,
  ) {
    if (!script.runOnWorktreeCreate || !/^repo-[a-f0-9]{64}$/.test(script.id))
      throw new Error("Select a current repository setup script.");
    const folder = this.approvals(project);
    await mkdir(folder, { recursive: true });
    const file = join(folder, script.id);
    if (enabled) await writeFile(file, locale.startsWith("zh") ? "zh" : "en");
    else await rm(file, { force: true });
  }

  async prepare(
    host: PluginContext,
    context: ToolContext,
  ): Promise<string | void> {
    const { projectId, workspacePath: root, signal } = context;
    if (!root || !projectId || !host.command || isRemotePath(root)) return;
    const enabled = await this.enabled(projectId);
    if (!enabled.size) return;
    const gitFile = await stat(join(root, ".git")).catch((error) => {
      if (!missing(error)) throw error;
    });
    if (!gitFile?.isFile()) return;
    const commands = host.command(context);
    const git = gitRunner(commands, root, signal);
    const [directory, common] = (
      await git([
        "rev-parse",
        "--path-format=absolute",
        "--git-dir",
        "--git-common-dir",
      ])
    )
      .trimEnd()
      .split(/\r?\n/);
    if (!directory || !common || resolve(directory) === resolve(common)) return;
    const scripts = (await repositoryScripts(root)).filter((item) =>
      enabled.has(item.id),
    );
    if (!scripts.length) return;
    const identity = key(
      JSON.stringify([resolve(directory), gitFile.birthtimeMs]),
    );
    const receipt = join(
      this.storage,
      "worktree-setup",
      key(projectId),
      "completed",
      identity,
    );
    const pending = this.active.get(receipt);
    if (pending) return pending;
    const job = this.execute(commands, context, projectId, receipt, scripts);
    this.active.set(receipt, job);
    try {
      return await job;
    } finally {
      this.active.delete(receipt);
    }
  }

  private async execute(
    commands: Commands,
    context: ToolContext,
    project: string,
    receipt: string,
    scripts: ProjectScript[],
  ) {
    await mkdir(receipt, { recursive: true });
    for (const script of scripts) {
      context.signal.throwIfAborted();
      const marker = join(receipt, script.id);
      if (
        await stat(marker).catch((error) => {
          if (!missing(error)) throw error;
        })
      )
        continue;
      const language = await readFile(
        join(this.approvals(project), script.id),
        "utf8",
      ).catch((error) => {
        if (!missing(error)) throw error;
      });
      if (!language) continue;
      const windows = process.platform === "win32";
      const opened = (await commands.execute("yomni.terminal.open", {
        cwd: context.workspacePath,
        shellPath: windows ? "powershell.exe" : "/bin/sh",
      })) as { tabId: string };
      const tab = { tabId: opened.tabId };
      try {
        // Send one complete PowerShell command even when a checked-in script
        // contains line breaks. The repository's text is parsed by its shell once.
        const literal = script.command
          .split(/\r?\n/)
          .map((line) => "'" + line.replaceAll("'", "''") + "'")
          .join(" + [Environment]::NewLine + ");
        const input = windows
          ? `try { & ([ScriptBlock]::Create(${literal} + [Environment]::NewLine + 'if ($?) { exit 0 }; exit 1')) } catch { Write-Output $_; exit 1 }`
          : `exec /bin/sh -c '${script.command.replaceAll("'", "'\\''")}'`;
        await commands.execute("yomni.terminal.send", { ...tab, input });
        for (;;) {
          context.signal.throwIfAborted();
          const result = (await commands.execute("yomni.terminal.wait", {
            ...tab,
            idleMs: 1000,
            timeoutMs: 2000,
          })) as { alive: boolean; exitCode: number | null };
          if (result.alive) continue;
          if (result.exitCode !== 0)
            return language === "zh"
              ? `工作树初始化「${script.name}」失败。请查看终端输出，修正后重新发送。`
              : `Worktree setup “${script.name}” failed. Check the terminal output, fix the issue, and resend.`;
          break;
        }
        await writeFile(marker, "");
      } catch (error) {
        await commands.execute("yomni.terminal.close", tab).catch(() => {});
        throw error;
      }
    }
  }
}
