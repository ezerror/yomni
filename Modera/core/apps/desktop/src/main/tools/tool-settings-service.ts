import type { ToolSettingsSnapshot } from "@modera/contracts";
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
  constructor(
    private readonly path: string,
    private readonly registry: ToolRegistry,
  ) {}
  async initialize(): Promise<void> {
    this.value = await readJson(this.path, this.value);
    for (const id of this.value.disabledTools)
      this.registry.setEnabled(id, false);
    for (const id of this.value.disabledOwners)
      this.registry.setEnabled(id, false, true);
  }
  settings(): ToolSettingsSnapshot {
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
    enabled: boolean,
    owner: boolean,
  ): Promise<void> {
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
