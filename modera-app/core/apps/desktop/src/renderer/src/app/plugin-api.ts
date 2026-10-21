import {
  unwrapHostResult,
  type DesktopApi,
  type HostResult,
} from "@modera/contracts";

type Plugins = DesktopApi["plugins"];
type Market = Plugins["market"];
type Revisions = Plugins["revisions"];
const unwrap = async <T>(promise: Promise<HostResult<T>>): Promise<T> =>
  unwrapHostResult(await promise);

/** Keep plugin lifecycle error codes intact after Electron IPC. */
export const pluginApi = {
  importSkill: (...args: Parameters<Plugins["importSkill"]>) =>
    unwrap(window.modera.plugins.importSkill(...args)),
  config: (...args: Parameters<Plugins["config"]>) =>
    unwrap(window.modera.plugins.config(...args)),
  prepareEnable: (...args: Parameters<Plugins["prepareEnable"]>) =>
    unwrap(window.modera.plugins.prepareEnable(...args)),
  importDirectory: () => unwrap(window.modera.plugins.importDirectory()),
  saveConfig: (...args: Parameters<Plugins["saveConfig"]>) =>
    unwrap(window.modera.plugins.saveConfig(...args)),
  setEnabled: (...args: Parameters<Plugins["setEnabled"]>) =>
    unwrap(window.modera.plugins.setEnabled(...args)),
  remove: (...args: Parameters<Plugins["remove"]>) =>
    unwrap(window.modera.plugins.remove(...args)),
  reimportChangedId: (...args: Parameters<Plugins["reimportChangedId"]>) =>
    unwrap(window.modera.plugins.reimportChangedId(...args)),
};

/** Market mutations use the same typed error transport as plugin lifecycle. */
export const pluginMarketApi = {
  discardInstallPlan: (...args: Parameters<Market["discardInstallPlan"]>) =>
    unwrap(window.modera.plugins.market.discardInstallPlan(...args)),
  planInstall: (...args: Parameters<Market["planInstall"]>) =>
    unwrap(window.modera.plugins.market.planInstall(...args)),
  confirmInstall: (...args: Parameters<Market["confirmInstall"]>) =>
    unwrap(window.modera.plugins.market.confirmInstall(...args)),
  addPackage: (...args: Parameters<Market["addPackage"]>) =>
    unwrap(window.modera.plugins.market.addPackage(...args)),
  checkUpdates: () => unwrap(window.modera.plugins.market.checkUpdates()),
  cancelPending: () => unwrap(window.modera.plugins.market.cancelPending()),
  importPackage: () => unwrap(window.modera.plugins.market.importPackage()),
  versions: (...args: Parameters<Market["versions"]>) =>
    unwrap(window.modera.plugins.market.versions(...args)),
  configure: (...args: Parameters<Market["configure"]>) =>
    unwrap(window.modera.plugins.market.configure(...args)),
  rollback: (...args: Parameters<Market["rollback"]>) =>
    unwrap(window.modera.plugins.market.rollback(...args)),
};

export const pluginRevisionApi = {
  list: (...args: Parameters<Revisions["list"]>) =>
    unwrap(window.modera.plugins.revisions.list(...args)),
  previews: (...args: Parameters<Revisions["previews"]>) =>
    unwrap(window.modera.plugins.revisions.previews(...args)),
  prepare: (...args: Parameters<Revisions["prepare"]>) =>
    unwrap(window.modera.plugins.revisions.prepare(...args)),
  install: (...args: Parameters<Revisions["install"]>) =>
    unwrap(window.modera.plugins.revisions.install(...args)),
  replace: (...args: Parameters<Revisions["replace"]>) =>
    unwrap(window.modera.plugins.revisions.replace(...args)),
  preview: (...args: Parameters<Revisions["preview"]>) =>
    unwrap(window.modera.plugins.revisions.preview(...args)),
};
