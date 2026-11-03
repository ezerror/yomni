import * as React from "react";
import { useTranslation } from "react-i18next";
import { createSlotsApi } from "@anypal/plugin-sdk/slots";
import { useSlots } from "@anypal/plugin-sdk/slot-react";
import { observePluginChanges } from "@anypal/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import type { PluginSlotItem } from "@anypal/contracts";
import { loadContributionComponent } from "./contribution-platform";

export interface ApplicationContributionProps {
  slot: string;
  context?: Readonly<Record<string, unknown>>;
  contributionId?: string | undefined;
  select?: ((item: PluginSlotItem) => boolean) | undefined;
  ownerProps?: Readonly<Record<string, unknown>> | undefined;
  fallback?: React.ReactNode;
  active?: boolean;
}
export function useApplicationContributions({
  slot,
  context = {},
  contributionId,
  select,
  active = true,
}: ApplicationContributionProps) {
  const platform = useApplicationPlatform();
  const { i18n } = useTranslation();
  const projectId =
    typeof context.projectId === "string" ? context.projectId : undefined;
  const sessionId =
    typeof context.sessionId === "string" ? context.sessionId : undefined;
  const api = React.useMemo(
    () => ({
      slots: createSlotsApi(
        (request) =>
          platform.ui.slotCall({
            slot,
            projectId,
            sessionId,
            locale: i18n.language,
            request,
          }),
        (listener) => observePluginChanges(() => listener(), platform),
        (source, name, own) =>
          loadContributionComponent(source, name, platform, own),
      ),
    }),
    [platform, slot, projectId, sessionId, i18n.language],
  );
  const state = useSlots({ api, slot, context, active });
  const items = state.contributions.filter(
    (item) =>
      (!contributionId || item.id === contributionId) &&
      (!select || select(item)),
  );
  return {
    ...state,
    items,
    render: (
      selected: readonly PluginSlotItem[] = items,
      ownerProps?: Readonly<Record<string, unknown>>,
    ) => state.render(selected, ownerProps),
  };
}
export function ApplicationContribution(props: ApplicationContributionProps) {
  const state = useApplicationContributions(props);
  return (
    <>
      {state.items.length
        ? state.render(state.items, props.ownerProps)
        : state.ready || state.error
          ? (props.fallback ?? null)
          : null}
    </>
  );
}
