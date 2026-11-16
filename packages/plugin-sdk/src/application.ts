import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import { bridgeErrorApi } from "./bridge-errors";

/** Available in a frontend selected for a native application window. */
export function applicationPlatform(): ApplicationPlatform {
  const platform = (globalThis as { yomniPlatform?: ApplicationPlatform })
    .yomniPlatform;
  if (!platform) throw new Error("Application platform is unavailable");
  return bridgeErrorApi(platform);
}
