import { access } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { spawn } from "node:child_process";
import type { PluginModule, ProjectOpenerContribution } from "@modera/plugin-sdk";

/** Explicit GUI executable allowlist. Never execute caller-provided paths or commands. */
interface Candidate {
  readonly id: string;
  readonly label: string;
  readonly paths: readonly (string | undefined)[];
}

const local = process.env.LOCALAPPDATA;
const system = process.env.ProgramFiles;

/** Windows install locations. Other platforms add their own candidates here. */
const candidates: readonly Candidate[] =
  process.platform === "win32"
    ? [
        {
          id: "vscode",
          label: "Visual Studio Code",
          paths: [
            local && join(local, "Programs", "Microsoft VS Code", "Code.exe"),
            system && join(system, "Microsoft VS Code", "Code.exe"),
          ],
        },
        {
          id: "cursor",
          label: "Cursor",
          paths: [
            local && join(local, "Programs", "cursor", "Cursor.exe"),
            system && join(system, "Cursor", "Cursor.exe"),
          ],
        },
        {
          id: "windsurf",
          label: "Windsurf",
          paths: [
            local && join(local, "Programs", "Windsurf", "Windsurf.exe"),
          ],
        },
      ]
    : [];

async function locate(candidate: Candidate): Promise<string | undefined> {
  for (const path of candidate.paths) {
    if (!path) continue;
    try {
      await access(path);
      return path;
    } catch {
      /* not installed */
    }
  }
  return undefined;
}

const openers: readonly ProjectOpenerContribution[] = candidates.map(
  (candidate) => ({
    id: `modera.openers.${candidate.id}`,
    label: candidate.label,
    available: async () => (await locate(candidate)) !== undefined,
    async open(directory, signal) {
      signal.throwIfAborted();
      if (!isAbsolute(directory))
        throw new Error("Opener requires an absolute project directory");
      const executable = await locate(candidate);
      if (!executable) throw new Error("Editor unavailable");
      signal.throwIfAborted();
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.NODE_OPTIONS;
      await new Promise<void>((resolve, reject) => {
        const child = spawn(executable, [directory], {
          env,
          shell: false,
          stdio: "ignore",
          detached: true,
        });
        child.once("error", reject);
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
      });
    },
  }),
);

export const activate: PluginModule["activate"] = async () => ({ openers });
