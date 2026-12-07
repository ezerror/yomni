import { consoleNodeExecutable } from "@yomni/plugin-sdk/workspace-process";

export const piUnavailable =
  "Install Pi or set its executable in Agent Launch settings, then retry.";

export function piProgram(path: string, terminal = false) {
  if (!/\.[cm]?js$/i.test(path))
    return { executable: path, args: [], env: {} };
  const runtime = terminal
    ? consoleNodeExecutable()
    : { executable: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } };
  if (!runtime)
    throw new Error("Repair the Yomni console runtime before opening Pi.");
  return { ...runtime, env: runtime.env ?? {}, args: [path] };
}
