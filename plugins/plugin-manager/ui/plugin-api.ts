import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { useMemo } from "react";
import type { ApplicationPlatform } from "@anypal/contracts/platform-window";
import type {
  PluginConfigUpdate,
  PluginMarketSource,
  RevisionFiles,
} from "@anypal/contracts";
import { applicationServices } from "@anypal/plugin-sdk/application-clients";

export function usePluginActions() {
  const platform = useApplicationPlatform();
  return useMemo(() => createPluginActions(platform), [platform]);
}
function createPluginActions(platform: ApplicationPlatform) {
  const services = applicationServices(platform);
  const pluginApi = {
    async importSkill(
      source?: string,
      selection: { projectId: string | null; sessionId?: string } = {
        projectId: null,
      },
    ) {
      const chosen =
        source ?? (await platform.dialogs.pickPaths({ kind: "directory" }))[0];
      if (!chosen) return;
      const skills = services.skills;
      const resolved = await skills.resolve({ source: chosen });
      if (!resolved.plans?.length)
        throw new Error(
          resolved.message ?? "Choose a folder containing a skill.",
        );
      for (const plan of resolved.plans)
        await skills.install(plan.id, {
          activation: "disabled",
        });
    },
    config: (id: string) => services.plugins.config({ id }),
    saveConfig: (update: PluginConfigUpdate) =>
      services.plugins.saveConfig(update),
    prepareEnable: (id: string, enabled: boolean) =>
      services.plugins.prepareEnable({ id, enabled }),
    setEnabled: (id: string, enabled: boolean, token?: string) =>
      services.plugins.setEnabled({
        id,
        enabled,
        ...(token ? { token } : {}),
      }),
    importDirectory: () => services.plugins.importDirectory(),
    remove: (id: string, clearData = false) =>
      services.plugins.remove({ id, clearData }),
    reimportChangedId: (id: string) =>
      services.plugins.reimportChangedId({ id }),
  };

  const pluginMarketApi = {
    discardInstallPlan: (token: string) =>
      services.plugins.discardInstallPlan({ token }),
    planInstall: (id: string, digest: string) =>
      services.plugins.planInstall({ id, digest }),
    confirmInstall: (token: string) =>
      services.plugins.confirmInstall({ token }),
    addPackage: (selector: string) => services.plugins.addPackage({ selector }),
    checkUpdates: () => services.plugins.checkUpdates(),
    cancelPending: () => services.plugins.cancelPending(),
    applyPendingNow: () => services.plugins.applyPendingNow(),
    importPackage: () => services.plugins.importPackage(),
    packagePreparation: () => services.plugins.packagePreparation(),
    cancelPackagePreparation: () => services.plugins.cancelPackagePreparation(),
    versions: (id: string) => services.plugins.versions({ id }),
    configure: (input: PluginMarketSource) =>
      services.plugins.configureMarket(input),
    rollback: (id: string, digest: string) =>
      services.plugins.rollback({ id, digest }),
  };

  const pluginRevisionApi = {
    list: (id: string) => services.plugins.revisions({ id }),
    previews: (id: string) => services.plugins.revisionPreviews({ id }),
    prepare: (sources: RevisionFiles, parent?: string) =>
      services.plugins.prepareRevision({
        sources,
        ...(parent ? { parent } : {}),
      }),
    install: (id: string) => services.plugins.installRevision({ id }),
    replace: (id: string) => services.plugins.replaceRevision({ id }),
    preview: (id: string) => services.plugins.previewRevision({ id }),
  };

  return { pluginApi, pluginMarketApi, pluginRevisionApi };
}
