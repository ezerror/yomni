import { promisify } from "node:util";
import { execFile } from "@yomni/plugin-sdk/workspace-process";
import { remoteCliArgs } from "./launch";

const exec = promisify(execFile);

export async function prepareRemoteCli(
  executable: "codex" | "claude",
  cwd: string,
  signal?: AbortSignal,
): Promise<string> {
  const options = { cwd, signal, timeout: 12_000 };
  try {
    await exec("sh", remoteCliArgs(executable, ["--version"]), options);
  } catch (error) {
    signal?.throwIfAborted();
    const code = (error as { code?: number }).code;
    if (code === 127 || code === 126)
      throw new Error(
        executable === "codex" ? "SSH_CODEX_NOT_FOUND" : "SSH_CLAUDE_NOT_FOUND",
      );
    throw new Error("SSH_CLI_WORKSPACE_UNAVAILABLE", { cause: error });
  }
  if (executable === "claude") {
    const status = await exec(
      "sh",
      remoteCliArgs(executable, ["auth", "status", "--json"]),
      options,
    ).catch((error) => {
      signal?.throwIfAborted();
      if (error.code === 1 && typeof error.stdout === "string")
        return { stdout: error.stdout };
      throw new Error("SSH_CLI_WORKSPACE_UNAVAILABLE", { cause: error });
    });
    let loggedIn: unknown;
    try {
      loggedIn = JSON.parse(status.stdout).loggedIn;
    } catch (error) {
      throw new Error("SSH_CLI_WORKSPACE_UNAVAILABLE", { cause: error });
    }
    if (loggedIn === false) throw new Error("SSH_CLAUDE_LOGIN_REQUIRED");
  }
  return executable;
}
