import type {
  CliInstallation,
  ConnectionAdapterDescriptor,
} from "@modera/contracts";
import { resolveLaunch } from "./transport/launch";
import { probeCli } from "./transport/probe";

/** No login or model calls. Limit concurrent cold starts on Windows. */
export async function discoverClis(
  descriptors: readonly ConnectionAdapterDescriptor[],
) {
  const results: CliInstallation[] = [];
  const pending = descriptors.filter((item) => item.id !== "custom-acp");
  for (let index = 0; index < pending.length; index += 2) {
    results.push(
      ...(await Promise.all(
        pending.slice(index, index + 2).map(async (descriptor) => {
          try {
            const launch = resolveLaunch(descriptor.executable);
            const executable = launch.args[0] ?? launch.executable;
            const result = await probeCli(executable, ["--version"]);
            if (result.code !== 0) throw new Error("CLI version probe failed");
            return {
              adapterId: descriptor.id,
              executable,
              version:
                result.stdout.trim().split(/\r?\n/)[0]?.slice(0, 200) ?? "",
            };
          } catch (error) {
            return {
              adapterId: descriptor.id,
              error:
                error instanceof Error
                  ? error.message
                  : "CLI inspection failed",
            };
          }
        }),
      )),
    );
  }
  return results;
}
