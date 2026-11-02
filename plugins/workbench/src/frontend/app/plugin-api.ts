import { applicationPlatform } from "@anypal/plugin-sdk/application";
import type {
  PluginConfigUpdate,
  PluginMarketSource,
  RevisionFiles,
  SessionId,
} from "@anypal/contracts";
import { workbenchServices } from "../services";
import { domainProjectId } from "./project-scope";

/** Page actions consume the declared plugin management and skill services. */
export const pluginApi = {
  async importSkill(
    source?: string,
    selection: { projectId: string | null; sessionId?: string } = {
      projectId: null,
    },
  ) {
    const chosen =
      source ??
      (await applicationPlatform().dialogs.pickPaths({ kind: "directory" }))[0];
    if (!chosen) return;
    const services = workbenchServices();
    const projectId = domainProjectId(selection.projectId);
    let workspaceResource: string | undefined;
    if (selection.projectId !== null) {
      workspaceResource = selection.sessionId
        ? (await services.conversations.get(selection.sessionId as SessionId))
            ?.workspaceBinding?.resourceId
        : projectId
          ? (await services.projects.get(projectId))?.resourceId
          : undefined;
      if (!workspaceResource)
        throw new Error("Choose a workspace or import the skill globally.");
    }
    const skills = services.skills.withScope({
      ...(projectId ? { projectId } : {}),
      ...(selection.sessionId ? { sessionId: selection.sessionId } : {}),
    });
    const resolved = await skills.resolve({ source: chosen });
    if (!resolved.plans?.length)
      throw new Error(
        resolved.message ?? "Choose a folder containing a skill.",
      );
    for (const plan of resolved.plans)
      await skills.install(plan.id, {
        ...(workspaceResource ? { workspaceResource } : {}),
        activation: "disabled",
      });
  },
  config: (id: string) => workbenchServices().plugins.config({ id }),
  saveConfig: (update: PluginConfigUpdate) =>
    workbenchServices().plugins.saveConfig(update),
  prepareEnable: (id: string, enabled: boolean) =>
    workbenchServices().plugins.prepareEnable({ id, enabled }),
  setEnabled: (id: string, enabled: boolean, token?: string) =>
    workbenchServices().plugins.setEnabled({
      id,
      enabled,
      ...(token ? { token } : {}),
    }),
  importDirectory: () => workbenchServices().plugins.importDirectory(),
  remove: (id: string) => workbenchServices().plugins.remove({ id }),
  reimportChangedId: (id: string) =>
    workbenchServices().plugins.reimportChangedId({ id }),
};

export const pluginMarketApi = {
  discardInstallPlan: (token: string) =>
    workbenchServices().plugins.discardInstallPlan({ token }),
  planInstall: (id: string, digest: string) =>
    workbenchServices().plugins.planInstall({ id, digest }),
  confirmInstall: (token: string) =>
    workbenchServices().plugins.confirmInstall({ token }),
  addPackage: (selector: string) =>
    workbenchServices().plugins.addPackage({ selector }),
  checkUpdates: () => workbenchServices().plugins.checkUpdates(),
  cancelPending: () => workbenchServices().plugins.cancelPending(),
  applyPendingNow: () => workbenchServices().plugins.applyPendingNow(),
  importPackage: () => workbenchServices().plugins.importPackage(),
  packagePreparation: () => workbenchServices().plugins.packagePreparation(),
  cancelPackagePreparation: () =>
    workbenchServices().plugins.cancelPackagePreparation(),
  versions: (id: string) => workbenchServices().plugins.versions({ id }),
  configure: (input: PluginMarketSource) =>
    workbenchServices().plugins.configureMarket(input),
  rollback: (id: string, digest: string) =>
    workbenchServices().plugins.rollback({ id, digest }),
};

export const pluginRevisionApi = {
  list: (id: string) => workbenchServices().plugins.revisions({ id }),
  previews: (id: string) =>
    workbenchServices().plugins.revisionPreviews({ id }),
  prepare: (sources: RevisionFiles, parent?: string) =>
    workbenchServices().plugins.prepareRevision({
      sources,
      ...(parent ? { parent } : {}),
    }),
  install: (id: string) => workbenchServices().plugins.installRevision({ id }),
  replace: (id: string) => workbenchServices().plugins.replaceRevision({ id }),
  preview: (id: string) => workbenchServices().plugins.previewRevision({ id }),
};
