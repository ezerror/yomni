import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { findCli, withCliVersion } from "./discovery";
import { npmInstaller, npmRegistry } from "./npm-cli-maintenance";
import { runCli } from "./transport/probe";

const packages = new Map<string, { name: string; major?: number }>([
  ["codex", { name: "@openai/codex" }],
  // The existing OpenCode adapter uses the first-generation CLI's ACP command.
  ["opencode", { name: "opencode-ai", major: 1 }],
  ["pi", { name: "@earendil-works/pi-coding-agent", major: 1 }],
]);

export type AgentInstallPhase = "installing" | "verifying";

export class AgentInstallation {
  constructor(private readonly root: string) {}

  supports(id: string) {
    return packages.has(id);
  }

  private directory(id: string) {
    return join(this.root, "installed-clis", id);
  }

  private bin(id: string) {
    const prefix = this.directory(id);
    return process.platform === "win32" ? prefix : join(prefix, "bin");
  }

  discoveryEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const directories = [...packages.keys()]
      .filter((id) => existsSync(join(this.directory(id), ".ready")))
      .map((id) => this.bin(id));
    if (!directories.length) return env;
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
    return { ...env, [pathKey]: [env[pathKey], ...directories].filter(Boolean).join(delimiter) };
  }

  async install(
    id: string,
    executable: string,
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
    report: (phase: AgentInstallPhase) => void,
  ) {
    const entry = packages.get(id);
    if (!entry) throw new Error("This agent does not support automatic installation");
    signal.throwIfAborted();
    report("installing");
    const installer = await npmInstaller(env);
    if (!installer) throw new Error("Node.js with npm is required to install this agent");
    const directory = this.directory(id);
    await mkdir(directory, { recursive: true });
    // The desktop's npm run dev disables its own lifecycle scripts. The selected
    // CLI package may need its install hook to prepare its platform binary.
    const options = [
      "--global", "--prefix", directory, "--registry", npmRegistry,
      "--ignore-scripts=false", "--no-audit", "--no-fund",
    ];
    const specifier = entry.major ? `${entry.name}@${entry.major}` : entry.name;
    const result = await runCli(installer, [
      "install", ...options, specifier,
    ], env, 180_000, signal);
    if (result.code !== 0) throw new Error("The CLI installer failed");
    const check = () => {
      signal.throwIfAborted();
      report("verifying");
      return withCliVersion(findCli(id, join(this.bin(id), executable), env), env);
    };
    let installed = await check();
    if (!installed.version) {
      // npm can consider an earlier partial installation up to date on retry.
      report("installing");
      const rebuild = await runCli(installer, ["rebuild", ...options, entry.name], env, 30_000, signal);
      if (rebuild.code === 0) installed = await check();
      if (!installed.version) throw new Error("The installed CLI could not be started");
    }
    signal.throwIfAborted();
    await writeFile(join(directory, ".ready"), "");
    return installed.version;
  }
}
