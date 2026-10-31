import type {
  ToolSettingsSnapshot,
  ConfigurationScope,
  ToolLoadingMode,
} from "@anypal/contracts";
import { MAX_RESIDENT_TOOLS } from "@anypal/contracts";
import { resolveToolLoading } from "./tool-loading";
import { HostError } from "../infrastructure/host-error";
import type { PluginConfigStore } from "../plugins/plugin-config-store";
import {
  toolSearchDefinition,
  toolCallDefinition,
  type ToolRegistry,
} from "@anypal/agent-host";
/** Host-owned scope and user preferences; provider implementations never own global settings. */
export class ToolSettingsService {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly configuration: PluginConfigStore,
  ) {
    registry.loadingMode = (id, context) =>
      configuration.toolLoading(
        id,
        context?.projectId ?? null,
        context?.sessionId,
      ).mode === "resident"
        ? "resident"
        : "on-demand";
    this.registry.addAvailabilityFilter(
      (tool, context) =>
        configuration.setting(
          "tools",
          tool.contribution.definition.id,
          context?.projectId ?? null,
          context?.sessionId,
        ).enabled &&
        configuration.setting(
          "toolOwners",
          tool.ownerPluginId,
          context?.projectId ?? null,
          context?.sessionId,
        ).enabled,
    );
  }
  async initialize(): Promise<void> {
    await this.configuration.refresh(null);
  }
  async settings(
    scope: ConfigurationScope = { projectId: null },
  ): Promise<ToolSettingsSnapshot> {
    await this.configuration.refresh(scope.projectId, scope.sessionId);
    const tools = this.registry
      .entries()
      .map(({ ownerPluginId, contribution }) => {
        const setting = this.configuration.setting(
          "tools",
          contribution.definition.id,
          scope.projectId,
          scope.sessionId,
        );
        const loading = this.configuration.toolLoading(
          contribution.definition.id,
          scope.projectId,
          scope.sessionId,
        );
        return {
          owner: ownerPluginId,
          definition: contribution.definition,
          loadingMode: loading.mode,
          loadingOverride: loading.override,
          enabled:
            setting.enabled &&
            this.configuration.setting(
              "toolOwners",
              ownerPluginId,
              scope.projectId,
              scope.sessionId,
            ).enabled,
          source: setting.source,
          override: setting.override,
        };
      });
    return {
      tools: [
        ...tools,
        ...[toolSearchDefinition, toolCallDefinition].map((definition) => ({
          owner: "pal.host",
          enabled: true,
          managed: true,
          definition,
        })),
      ],
      residentCount: tools.filter((tool) => tool.loadingMode === "resident")
        .length,
      residentLimit: MAX_RESIDENT_TOOLS,
      disabledTools: tools
        .filter((tool) => !tool.enabled)
        .map((tool) => tool.definition.id),
      disabledOwners: [...new Set(tools.map((tool) => tool.owner))].filter(
        (id) =>
          !this.configuration.setting(
            "toolOwners",
            id,
            scope.projectId,
            scope.sessionId,
          ).enabled,
      ),
    };
  }
  setEnabled(
    ids: readonly string[],
    enabled: boolean | null,
    owner: boolean,
    scope: ConfigurationScope = { projectId: null },
  ): Promise<void> {
    if (!owner)
      return this.setLoadingMode(
        ids,
        enabled === null ? null : enabled ? "on-demand" : "off",
        scope,
      );
    return (async () => {
      for (const id of ids)
        await this.configuration.setEnabled(
          owner ? "toolOwners" : "tools",
          id,
          enabled,
          scope.projectId,
          scope.sessionId,
        );
    })();
  }
  setLoadingMode(
    ids: readonly string[],
    mode: ToolLoadingMode | null,
    scope: ConfigurationScope = { projectId: null },
  ): Promise<void> {
    return this.configuration.setToolLoadingModes(
      ids,
      mode,
      scope.projectId,
      scope.sessionId,
      (layers, previous) => {
        const countResidents = (items: typeof layers) =>
          this.registry
            .entries()
            .filter(
              ({ contribution }) =>
                resolveToolLoading(
                  items,
                  this.configuration.profile,
                  contribution.definition.id,
                ).mode === "resident",
            ).length;
        const count = countResidents(layers);
        if (count > MAX_RESIDENT_TOOLS && count > countResidents(previous))
          throw new HostError(
            "INVALID_STATE",
            "tool-settings",
            `TOOL_RESIDENT_LIMIT: At most ${MAX_RESIDENT_TOOLS} resident tools. Set other tools to On demand first.`,
            false,
          );
      },
    );
  }
}
