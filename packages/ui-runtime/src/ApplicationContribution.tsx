import * as React from "react";
import { useTranslation } from "react-i18next";
import { createSlotsApi } from "@yomni/plugin-sdk/slots";
import { useSlots } from "@yomni/plugin-sdk/slot-react";
import { observePluginChanges } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import type { PluginSlotItem } from "@yomni/contracts";
import { loadContributionComponent } from "./contribution-platform";
import { usePagePreparation } from "./page-transition";

function PreparedContribution({
  render,
  items,
  ownerProps,
  scope,
}: {
  render: ReturnType<typeof useSlots>["render"];
  items: readonly PluginSlotItem[];
  ownerProps?: Readonly<Record<string, unknown>> | undefined;
  scope: string;
}) {
  const identity = JSON.stringify([scope, items.map((item) => item.handle)]);
  const [preparation, setPreparation] = React.useState<{
    identity: string;
    pending: boolean;
    error?: unknown;
  }>();
  const current = preparation?.identity === identity ? preparation : undefined;
  usePagePreparation(
    items.length > 0 && (current?.pending ?? true),
    current?.error,
  );
  const onPreparation = React.useCallback(
    (pending: boolean, error?: unknown) => {
      setPreparation((previous) =>
        previous?.identity === identity &&
        previous.pending === pending &&
        previous.error === error
          ? previous
          : { identity, pending, error },
      );
    },
    [identity],
  );
  return <>{render(items, ownerProps, { onPreparation })}</>;
}

export interface ApplicationContributionProps {
  slot: string;
  context?: Readonly<Record<string, unknown>>;
  contributionId?: string | undefined;
  select?: ((item: PluginSlotItem) => boolean) | undefined;
  ownerProps?: Readonly<Record<string, unknown>> | undefined;
  fallback?: React.ReactNode;
  active?: boolean;
  preload?: boolean;
}
export function useApplicationContributions({
  slot,
  context = {},
  contributionId,
  select,
  active = true,
  preload = false,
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
        async (request) => {
          const call = () => platform.ui.slotCall({
            slot,
            projectId,
            sessionId,
            locale: i18n.language,
            request,
          });
          if (request.operation === "mount") {
            // Startup may register the slot before its owner is available in this scope.
            for (const delay of [80, 240, 480]) {
              try {
                return await call();
              } catch (error) {
                if (!/(?:^|:\s)(?:Plugin UI slot unavailable|Slot unavailable)$/i.test(String(error))) throw error;
                await new Promise((resolve) => setTimeout(resolve, delay));
              }
            }
          }
          return call();
        },
        (listener) => observePluginChanges(() => listener(), platform),
        (source, name, own) =>
          loadContributionComponent(source, name, platform, own),
      ),
    }),
    [platform, slot, projectId, sessionId, i18n.language],
  );
  const state = useSlots({ api, slot, context, active, preload });
  usePagePreparation(active && !state.ready, state.error || undefined);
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
    ) => (
      <PreparedContribution
        render={state.render}
        items={selected}
        ownerProps={ownerProps}
        scope={JSON.stringify([slot, context])}
      />
    ),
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
