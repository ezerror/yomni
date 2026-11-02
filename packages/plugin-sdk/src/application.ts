import type { ApplicationPlatform } from "@anypal/contracts/platform-window";

/** Available in a frontend selected for a native application window. */
export function applicationPlatform(): ApplicationPlatform {
  const platform = (globalThis as { palPlatform?: ApplicationPlatform })
    .palPlatform;
  if (!platform) throw new Error("Application platform is unavailable");
  return platform;
}
