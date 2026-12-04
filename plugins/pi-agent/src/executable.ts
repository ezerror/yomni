import type {
  AgentLaunchCatalog,
  CliInstallation,
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts";
import { consoleNodeExecutable } from "@yomni/plugin-sdk/workspace-process";

export const piUnavailable =
  "Install Pi or set its executable in Agent Launch settings, then retry.";

export async function findPi(
  host: PluginContext,
  context: Pick<ServiceCallContext, "signal" | "sessionId" | "projectId">,
): Promise<string | undefined> {
  const connections = host.services?.connections;
  if (!connections) return undefined;
  const signal = context.signal;
  const catalog = (await connections.call("launchCatalog", {}, { signal })) as AgentLaunchCatalog;
  const pi = catalog.agents.find(({ id }) => id === "pi");
  if (!pi?.enabled) return undefined;
  const installations = (await connections.call(
    "discover",
    { adapterId: "pi", executable: pi.executable, version: false },
    { signal },
  )) as readonly CliInstallation[];
  return installations.find(({ adapterId }) => adapterId === "pi")?.executable;
}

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
