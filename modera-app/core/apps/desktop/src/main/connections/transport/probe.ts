import { spawnCli } from "./launch";
/** A bounded read-only probe. stderr is deliberately not returned (may contain credentials). */
export function probeCli(
  executable: string,
  args: readonly string[],
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnCli(executable, args);
    let stdout = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("CLI inspection timed out"));
    }, 10_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 1_000_000) {
        child.kill();
        reject(new Error("CLI inspection exceeds limit"));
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
