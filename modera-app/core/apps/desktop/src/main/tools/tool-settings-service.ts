import type {
  ToolSettingsSnapshot,
  ConfigurationScope,
} from "@modera/contracts";
import type { PluginConfigStore } from "../plugins/plugin-config-store";
import type { ToolRegistry } from "@modera/agent-host";
/** Host-owned scope and user preferences; provider implementations never own global settings. */
export class ToolSettingsService {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly configuration: PluginConfigStore,
  ) {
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
        return {
          owner: ownerPluginId,
          definition: contribution.definition,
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
      tools,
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
}
