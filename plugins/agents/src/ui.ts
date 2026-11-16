import type {
  PluginContext,
  PluginCommandContribution,
} from "@yomni/contracts";
import type { RunDelegationOptions } from "@yomni/contracts/run-execution";
import { AgentStore, type Profile } from "./store.ts";
import {
  isSelectionAvailable,
  MODEL_SELECTION_UNAVAILABLE_MESSAGE,
} from "./model-selection.ts";
import { delegation } from "./delegation.ts";
import { agentErrorMessage, agentText } from "./localization.ts";

type DomainPluginContext = PluginContext;

export type SettingsOptions = RunDelegationOptions;
export interface SettingsSnapshot {
  revision: number;
  rows: (Profile & { scope: "personal" | "project" })[];
  options: SettingsOptions;
  projectId: string | null;
}
export type SaveInput = {
  revision: number;
  scope: "personal" | "project";
  profile: Profile;
};
export type MutateInput = {
  revision: number;
  scope: "personal" | "project";
  id: string;
  operation: "copy" | "archive" | "override" | "reset";
};

/** Settings commands share the public registry and never fabricate a live tool call. */
export function settingsCommands(
  host: DomainPluginContext,
  store: AgentStore,
  definitions: readonly Omit<PluginCommandContribution, "run">[],
): PluginCommandContribution[] {
  return definitions.map((definition) => ({
    ...definition,
    async run(input, execution): Promise<SettingsSnapshot> {
      const projectId = execution.context.projectId ?? null;
      const locale = execution.request?.locale ?? "en";
      try {
        // Resolve metadata before committing, so a metadata failure never makes a saved edit look failed.
        const options = await delegation(host, execution.context).options(
          projectId ?? undefined,
        );
        execution.context.signal.throwIfAborted();
        if (definition.id === "yomni.agents.settings.save") {
          const value = input as SaveInput;
          if (
            value.profile.selection &&
            !isSelectionAvailable(options, value.profile.selection)
          )
            throw new Error(MODEL_SELECTION_UNAVAILABLE_MESSAGE);
          await store.save(
            projectId,
            value.scope,
            value.revision,
            value.profile,
          );
        } else if (definition.id === "yomni.agents.settings.mutate") {
          const value = input as MutateInput;
          await store.mutate(
            projectId,
            value.scope,
            value.revision,
            value.id,
            value.operation,
            locale,
          );
        }
        if (definition.id !== "yomni.agents.settings.read") host.invalidateUi?.();
        return { ...store.snapshot(projectId), options, projectId };
      } catch (error) {
        console.warn("Agent settings operation failed", error);
        if (execution.context.signal.aborted)
          throw new Error(
            agentText(
              locale,
              "This operation was cancelled. Reopen agent settings and retry.",
            ),
          );
        throw new Error(agentErrorMessage(error, locale));
      }
    },
  }));
}
