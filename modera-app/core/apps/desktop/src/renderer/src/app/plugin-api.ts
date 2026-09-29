import {
  unwrapHostResult,
  type DesktopApi,
  type HostResult,
} from "@modera/contracts";

type Plugins = DesktopApi["plugins"];
const unwrap = async <T>(promise: Promise<HostResult<T>>): Promise<T> =>
  unwrapHostResult(await promise);

/** Keep plugin lifecycle error codes intact after Electron IPC. */
export const pluginApi = {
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
};
