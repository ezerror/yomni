import {
  unwrapHostResult,
  type DesktopApi,
  type HostResult,
} from "@anypal/contracts";

type Plugins = DesktopApi["plugins"];
type Market = Plugins["market"];
type Revisions = Plugins["revisions"];
const unwrap = async <T>(promise: Promise<HostResult<T>>): Promise<T> =>
  unwrapHostResult(await promise);

/** Keep plugin lifecycle error codes intact after Electron IPC. */
export const pluginApi = {
  importSkill: (...args: Parameters<Plugins["importSkill"]>) =>
    unwrap(window.pal.plugins.importSkill(...args)),
  config: (...args: Parameters<Plugins["config"]>) =>
    unwrap(window.pal.plugins.config(...args)),
  prepareEnable: (...args: Parameters<Plugins["prepareEnable"]>) =>
    unwrap(window.pal.plugins.prepareEnable(...args)),
  importDirectory: () => unwrap(window.pal.plugins.importDirectory()),
  saveConfig: (...args: Parameters<Plugins["saveConfig"]>) =>
    unwrap(window.pal.plugins.saveConfig(...args)),
  setEnabled: (...args: Parameters<Plugins["setEnabled"]>) =>
    unwrap(window.pal.plugins.setEnabled(...args)),
  remove: (...args: Parameters<Plugins["remove"]>) =>
    unwrap(window.pal.plugins.remove(...args)),
  reimportChangedId: (...args: Parameters<Plugins["reimportChangedId"]>) =>
    unwrap(window.pal.plugins.reimportChangedId(...args)),
};

/** Market mutations use the same typed error transport as plugin lifecycle. */
export const pluginMarketApi = {
  discardInstallPlan: (...args: Parameters<Market["discardInstallPlan"]>) =>
    unwrap(window.pal.plugins.market.discardInstallPlan(...args)),
  planInstall: (...args: Parameters<Market["planInstall"]>) =>
    unwrap(window.pal.plugins.market.planInstall(...args)),
  confirmInstall: (...args: Parameters<Market["confirmInstall"]>) =>
    unwrap(window.pal.plugins.market.confirmInstall(...args)),
  addPackage: (...args: Parameters<Market["addPackage"]>) =>
    unwrap(window.pal.plugins.market.addPackage(...args)),
  checkUpdates: () => unwrap(window.pal.plugins.market.checkUpdates()),
  cancelPending: () => unwrap(window.pal.plugins.market.cancelPending()),
  applyPendingNow: () => unwrap(window.pal.plugins.market.applyPendingNow()),
  importPackage: () => unwrap(window.pal.plugins.market.importPackage()),
  packagePreparation: () => window.pal.plugins.market.packagePreparation(),
  cancelPackagePreparation: () =>
    unwrap(window.pal.plugins.market.cancelPackagePreparation()),
  versions: (...args: Parameters<Market["versions"]>) =>
    unwrap(window.pal.plugins.market.versions(...args)),
  configure: (...args: Parameters<Market["configure"]>) =>
    unwrap(window.pal.plugins.market.configure(...args)),
  rollback: (...args: Parameters<Market["rollback"]>) =>
    unwrap(window.pal.plugins.market.rollback(...args)),
};

export const pluginRevisionApi = {
  list: (...args: Parameters<Revisions["list"]>) =>
    unwrap(window.pal.plugins.revisions.list(...args)),
  previews: (...args: Parameters<Revisions["previews"]>) =>
    unwrap(window.pal.plugins.revisions.previews(...args)),
  prepare: (...args: Parameters<Revisions["prepare"]>) =>
    unwrap(window.pal.plugins.revisions.prepare(...args)),
  install: (...args: Parameters<Revisions["install"]>) =>
    unwrap(window.pal.plugins.revisions.install(...args)),
  replace: (...args: Parameters<Revisions["replace"]>) =>
    unwrap(window.pal.plugins.revisions.replace(...args)),
  preview: (...args: Parameters<Revisions["preview"]>) =>
    unwrap(window.pal.plugins.revisions.preview(...args)),
};
