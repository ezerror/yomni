import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { isRemoteProcess } from "@yomni/plugin-sdk/workspace-process";

/** Stop the CLI and its helpers when the user cancels or the app closes. */
export function terminateTree(child: ChildProcess) {
  if (child.exitCode !== null && child.exitCode !== undefined) return;
  if (isRemoteProcess(child) || !child.pid) {
    child.kill();
    return;
  }
  if (process.platform === "win32") {
    const taskkill = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "taskkill.exe",
    );
    const helper = spawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    helper.on("error", () => child.kill());
    helper.once("exit", (code) => {
      if (code !== 0 && child.exitCode === null && child.signalCode === null)
        child.kill();
    });
    helper.unref();
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill();
    }
  }
}
