import { spawnCli } from "./launch";
import { terminateTree } from "./terminate-tree";
/** A bounded read-only probe. stderr is deliberately not returned (may contain credentials). */
export function probeCli(
  executable: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string }> {
  return runCli(executable, args, env, 10_000);
}

export function runCli(
  executable: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv | undefined,
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnCli(executable, args, env ? { env } : {});
    let stdout = "";
    const timer = setTimeout(() => {
      terminateTree(child);
      reject(new Error("CLI command timed out"));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 1_000_000) {
        terminateTree(child);
        reject(new Error("CLI command exceeds output limit"));
      }
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout });
    });
    child.stdin.on("error", () => {});
    child.stdin.end();
  });
}
