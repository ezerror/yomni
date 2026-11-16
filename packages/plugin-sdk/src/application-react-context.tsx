import * as React from "react";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import { applicationPlatform } from "./application.js";

type RendererBridge = {
  applicationContext?: React.Context<ApplicationPlatform | undefined>;
};

/** One context identity per renderer, with a separate value for every mounted contribution. */
function context() {
  const global = globalThis as typeof globalThis & {
    __yomniTrustedRenderer?: RendererBridge;
  };
  const shared = (global.__yomniTrustedRenderer ??= {});
  return (shared.applicationContext ??=
    React.createContext<ApplicationPlatform | undefined>(undefined));
}

export function ApplicationPlatformProvider({
  platform,
  children,
}: React.PropsWithChildren<{ platform: ApplicationPlatform }>) {
  const Provider = context().Provider;
  return <Provider value={platform}>{children}</Provider>;
}

export function useApplicationPlatform(): ApplicationPlatform {
  return React.useContext(context()) ?? applicationPlatform();
}
