import { resolveLaunch } from "../src/transport/launch.ts";
export { parseWindowsCmdShim } from "../src/transport/windows-cli-shim.ts";

// Map only the launch result shape. Yomni rejects unsupported wrappers instead
// of asking cmd.exe to interpret them.
export function resolveWindowsCmdShim(path, env) {
  try {
    const launch = resolveLaunch(path, env);
    return {
      program: launch.executable,
      prefixArgs: launch.args,
      ...(launch.nodePath && { env: { NODE_PATH: launch.env.NODE_PATH } }),
    };
  } catch (error) {
    if (error.message.startsWith("Unsupported CLI wrapper")) return null;
    throw error;
  }
}
