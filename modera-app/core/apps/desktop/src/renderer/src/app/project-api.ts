import {
  unwrapHostResult,
  type DesktopApi,
  type HostResult,
} from "@modera/contracts";

type Projects = DesktopApi["projects"];
const unwrap = async <T>(promise: Promise<HostResult<T>>): Promise<T> =>
  unwrapHostResult(await promise);

/** Preserve typed project errors after Electron contextBridge serialization. */
export const projectApi = {
  select: (...args: Parameters<Projects["select"]>) =>
    unwrap(window.modera.projects.select(...args)),
  rename: (...args: Parameters<Projects["rename"]>) =>
    unwrap(window.modera.projects.rename(...args)),
  remove: (...args: Parameters<Projects["remove"]>) =>
    unwrap(window.modera.projects.remove(...args)),
};
