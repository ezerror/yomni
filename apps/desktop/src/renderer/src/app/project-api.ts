import {
  unwrapHostResult,
  type DesktopApi,
  type HostResult,
} from "@anypal/contracts";
import { discardProjectComposerDrafts } from "./composer-draft-store";

type Projects = DesktopApi["projects"];
const unwrap = async <T>(promise: Promise<HostResult<T>>): Promise<T> =>
  unwrapHostResult(await promise);

/** Preserve typed project errors after Electron contextBridge serialization. */
export const projectApi = {
  select: (...args: Parameters<Projects["select"]>) =>
    unwrap(window.pal.projects.select(...args)),
  rename: (...args: Parameters<Projects["rename"]>) =>
    unwrap(window.pal.projects.rename(...args)),
  remove: async (...args: Parameters<Projects["remove"]>) => {
    await unwrap(window.pal.projects.remove(...args));
    discardProjectComposerDrafts(args[0]);
  },
};
