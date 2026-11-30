import type {
  AgentConnection,
  CliVersionStatus,
} from "@yomni/contracts/model-cli";
import { findCli, withCliVersion } from "./discovery";
import { runCli } from "./transport/probe";

export interface CliUpgradePlan {
  installKey: string;
  executable: string;
  args: readonly string[];
}

export interface CliVersionMaintenanceDefinition {
  releasesUrl: string;
  latestVersion(signal: AbortSignal): Promise<string | undefined>;
  upgradePlan(input: {
    executable: string;
    installedVersion: string;
    latestVersion: string;
    env: NodeJS.ProcessEnv;
  }): Promise<CliUpgradePlan | undefined>;
}

const versionPattern =
  /(?:^|\s)v?(\d+\.\d+\.\d+(?:-[\dA-Za-z.-]+)?)(?:\+[\dA-Za-z.-]+)?(?=\s|$)/;

function isNewer(latest: string, installed: string) {
  const [current, prerelease] = installed.split("-", 2);
  const series = current!.split(".").map(Number);
  const available = latest.split(".").map(Number);
  const mismatch = available.findIndex(
    (value, index) => value !== series[index],
  );
  return mismatch === -1
    ? Boolean(prerelease)
    : available[mismatch]! > series[mismatch]!;
}

export class CliMaintenance {
  private readonly updating = new Set<string>();

  private async inspect(
    connection: AgentConnection,
    definition: CliVersionMaintenanceDefinition,
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
  ) {
    const installation = findCli(
      connection.adapterId,
      connection.executable,
      env,
    );
    const base = { canUpgrade: false, releasesUrl: definition.releasesUrl };
    if (!installation.executable)
      return {
        status: { ...base, state: "not-installed" } satisfies CliVersionStatus,
      };
    const executable = installation.executable;
    const local = await withCliVersion(installation, env);
    signal.throwIfAborted();
    const installedVersion = local.version?.match(versionPattern)?.[1];
    if (!installedVersion)
      return {
        status: { ...base, state: "unavailable" } satisfies CliVersionStatus,
      };
    let latestVersion: string | undefined;
    try {
      latestVersion = await definition.latestVersion(
        AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
      );
    } catch {
      signal.throwIfAborted();
    }
    if (!latestVersion || !/^\d+\.\d+\.\d+$/.test(latestVersion))
      return {
        status: {
          ...base,
          installedVersion,
          state: "unavailable",
        } satisfies CliVersionStatus,
      };
    const outdated = isNewer(latestVersion, installedVersion);
    const installer = outdated
      ? await definition.upgradePlan({
          executable,
          installedVersion,
          latestVersion,
          env,
        })
      : undefined;
    return {
      status: {
        ...base,
        installedVersion,
        latestVersion,
        state: outdated ? "update-available" : "current",
        canUpgrade: !!installer,
      } satisfies CliVersionStatus,
      executable,
      installer,
    };
  }

  async check(
    connection: AgentConnection,
    definition: CliVersionMaintenanceDefinition,
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
  ): Promise<CliVersionStatus> {
    return (await this.inspect(connection, definition, env, signal)).status;
  }

  async upgrade(
    connection: AgentConnection,
    definition: CliVersionMaintenanceDefinition,
    expected: { installedVersion: string; latestVersion: string },
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
    isCurrent: () => Promise<boolean>,
  ): Promise<CliVersionStatus> {
    const { status, installer, executable } = await this.inspect(
      connection,
      definition,
      env,
      signal,
    );
    if (
      !executable ||
      !installer ||
      status.installedVersion !== expected.installedVersion ||
      status.latestVersion !== expected.latestVersion ||
      !(await isCurrent()) ||
      this.updating.has(installer.installKey)
    )
      throw new Error("Recheck the CLI version before upgrading");
    signal.throwIfAborted();
    this.updating.add(installer.installKey);
    try {
      const result = await runCli(
        installer.executable,
        installer.args,
        env,
        150_000,
      );
      if (result.code !== 0) throw new Error("The CLI installer failed");
      const verified = await withCliVersion(
        { adapterId: connection.adapterId, executable },
        env,
      );
      const installedVersion = verified.version?.match(versionPattern)?.[1];
      if (installedVersion !== expected.latestVersion)
        throw new Error("The upgraded CLI version could not be verified");
      return {
        ...status,
        installedVersion,
        state: "current",
        canUpgrade: false,
      };
    } finally {
      this.updating.delete(installer.installKey);
    }
  }
}
