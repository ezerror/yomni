import * as React from "react";
import type { ApplicationPlatform } from "@anypal/contracts/platform-window";
import type { PluginSlotComponentApi } from "@anypal/contracts";
import { ApplicationPlatformProvider } from "@anypal/plugin-sdk/application-react-context";
import { loadPluginComponent } from "@anypal/ui/plugin-module";

export function contributionPlatform(
  platform: ApplicationPlatform,
  api: PluginSlotComponentApi,
): ApplicationPlatform {
  return {
    ...platform,
    services: api.services,
    ui: { ...platform.ui, slotCall: (input) => api.slots.call(input.request) },
  };
}
export async function loadContributionComponent(
  source: string,
  name: string,
  platform: ApplicationPlatform,
  api: PluginSlotComponentApi,
) {
  const own = contributionPlatform(platform, api);
  const Component = (await loadPluginComponent(
    source,
    name,
    own,
  )) as React.ComponentType<Record<string, unknown>>;
  return function Contribution(props: Record<string, unknown>) {
    return (
      <ApplicationPlatformProvider platform={own}>
        <Component {...props} />
      </ApplicationPlatformProvider>
    );
  };
}
