import type {
  ToolSettingsSnapshot,
  ConfigurationScope,
} from "@modera/contracts";
import type { PluginConfigStore } from "../plugins/plugin-config-store";
import { editCompositionLayer } from "../plugins/composition-store";
import type { ToolRegistry } from "@modera/agent-host";
import { readJson, writeJson } from "../infrastructure/atomic-json";

interface Settings {
  disabledTools: string[];
  disabledOwners: string[];
}
/** Host-owned scope and user preferences; provider implementations never own global settings. */
export class ToolSettingsService {
  private value: Settings = { disabledTools: [], disabledOwners: [] };
  private queue = Promise.resolve();
  private configuration?: PluginConfigStore;
  useConfiguration(configuration: PluginConfigStore) {
    this.configuration = configuration;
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
  constructor(
    private readonly path: string,
    private readonly registry: ToolRegistry,
  ) {}
  async initialize(): Promise<void> {
    this.value = await readJson(this.path, this.value);
    if (this.configuration) {
      const config = this.configuration;
      await config.refresh(null);
      if (config.layers(null).some((layer) => layer.error)) return;
      if (
        !config
          .layers(null)
          .some((layer) => layer.document?.migrations?.toolSettings) &&
        (this.value.disabledTools.length || this.value.disabledOwners.length)
      ) {
        await editCompositionLayer(config.file, (document) => {
          for (const [section, ids] of [
            ["tools", this.value.disabledTools],
            ["toolOwners", this.value.disabledOwners],
          ] as const)
            for (const id of ids) {
              const keys = ["profiles", config.profile, section, id, "enabled"];
              if (!document.hasIn(keys)) document.setIn(keys, false);
            }
          document.setIn(["migrations", "toolSettings"], true);
        });
        await config.refresh(null);
      }
      return;
    }
    for (const id of this.value.disabledTools)
      this.registry.setEnabled(id, false);
    for (const id of this.value.disabledOwners)
      this.registry.setEnabled(id, false, true);
  }
  async settings(
    scope: ConfigurationScope = { projectId: null },
  ): Promise<ToolSettingsSnapshot> {
    if (this.configuration) {
      await this.configuration.refresh(scope.projectId, scope.sessionId);
      const tools = this.registry
        .entries()
        .map(({ ownerPluginId, contribution }) => {
          const setting = this.configuration!.setting(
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
              this.configuration!.setting(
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
            !this.configuration!.setting(
              "toolOwners",
              id,
              scope.projectId,
              scope.sessionId,
            ).enabled,
        ),
      };
    }
    return {
      ...this.value,
      tools: this.registry.entries().map(({ ownerPluginId, contribution }) => ({
        owner: ownerPluginId,
        definition: contribution.definition,
        enabled: this.registry.enabled(contribution.definition.id),
      })),
    };
  }
  setEnabled(
    ids: readonly string[],
    enabled: boolean | null,
    owner: boolean,
    scope: ConfigurationScope = { projectId: null },
  ): Promise<void> {
    if (this.configuration)
      return (async () => {
        for (const id of ids)
          await this.configuration!.setEnabled(
            owner ? "toolOwners" : "tools",
            id,
            enabled,
            scope.projectId,
            scope.sessionId,
          );
      })();
    if (enabled === null) enabled = true;
    return this.update(
      (value) => {
        const key = owner ? "disabledOwners" : "disabledTools";
        const disabled = new Set(value[key]);
        for (const id of ids) {
          if (enabled) disabled.delete(id);
          else disabled.add(id);
        }
        return { ...value, [key]: [...disabled] };
      },
      () => ids.forEach((id) => this.registry.setEnabled(id, enabled, owner)),
    );
  }
  private update(
    change: (value: Settings) => Settings,
    after = () => {},
  ): Promise<void> {
    const result = this.queue.then(async () => {
      const next = change(this.value);
      await writeJson(this.path, next);
      this.value = next;
      after();
    });
    this.queue = result.catch(() => {});
    return result;
  }
}
