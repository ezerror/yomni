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
  signal?: AbortSignal,
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawnCli(executable, args, env ? { env } : {});
    const abort = () => terminateTree(child);
    signal?.addEventListener("abort", abort, { once: true });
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
      signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
      if (signal?.aborted) return reject(signal.reason);
      resolve({ code, stdout });
    });
    child.stdin.on("error", () => {});
    child.stdin.end();
  });
}
