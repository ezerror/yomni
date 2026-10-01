import type {
  PluginConfigSnapshot,
  PluginConfigUpdate,
  PluginConfigValues,
  PluginManifest,
} from "@modera/contracts";
import { validateConfig } from "@modera/plugin-host";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { HostError } from "../infrastructure/host-error";

interface RecordData {
  revision: number;
  global: PluginConfigValues;
  projects: Record<string, PluginConfigValues>;
}
export class PluginConfigStore {
  private data: Record<string, RecordData> = {};
  private queue = Promise.resolve();
  constructor(
    private readonly file: string,
    private readonly manifest: (id: string) => PluginManifest,
  ) {}
  async initialize() {
    this.data = await readJson(this.file, {});
  }
  /**
   * Stored values for one scope, per plugin, without defaults applied.
   * Composition reads these so scoped config keeps a single resolution path
   * while this store remains the revision-checked editor.
   */
  scope(projectId: string | null): Record<string, PluginConfigValues> {
    const result: Record<string, PluginConfigValues> = {};
    for (const [id, record] of Object.entries(this.data)) {
      const values =
        projectId === null ? record.global : record.projects[projectId];
      if (values && Object.keys(values).length) result[id] = { ...values };
    }
    return result;
  }
  read(id: string, projectId: string | null): PluginConfigSnapshot {
    if (this.manifest(id).configScope === "global") projectId = null;
    const fields = this.manifest(id).config ?? {};
    const record = this.data[id] ?? { revision: 0, global: {}, projects: {} };
    const defaults = Object.fromEntries(
      Object.entries(fields).map(([key, field]) => [key, field.default]),
    );
    const global = validateConfig(fields, record.global);
    const overrides =
      projectId === null
        ? global
        : validateConfig(fields, record.projects[projectId] ?? {});
    const inherited =
      projectId === null ? defaults : { ...defaults, ...global };
    const values = { ...inherited, ...overrides };
    return structuredClone({
      revision: record.revision,
      values,
      inherited,
      overrides,
      sources: Object.fromEntries(
        Object.keys(fields).map((key) => [
          key,
          projectId !== null && Object.hasOwn(overrides, key)
            ? "project"
            : Object.hasOwn(global, key)
              ? "global"
              : "default",
        ]),
      ),
    });
  }
  update(input: PluginConfigUpdate): Promise<void> {
    const result = this.queue.then(async () => {
      const current = this.read(input.id, input.projectId);
      // One owner revision also protects project editors against changed inherited globals.
      if (current.revision !== input.revision)
        throw new HostError(
          "CONFLICT",
          "plugin-config",
          "CONFIG_CONFLICT: reload configuration before saving / 配置已变化，请取消并重新编辑",
          true,
        );
      const overrides = validateConfig(
        this.manifest(input.id).config ?? {},
        input.overrides,
      );
      const next = structuredClone(this.data);
      const record = (next[input.id] ??= {
        revision: 0,
        global: {},
        projects: {},
      });
      if (
        input.projectId === null ||
        this.manifest(input.id).configScope === "global"
      )
        record.global = overrides;
      else record.projects[input.projectId] = overrides;
      record.revision++;
      await writeJson(this.file, next);
      this.data = next;
    });
    this.queue = result.catch(() => {});
    return result;
  }
  forget(target: { pluginId: string } | { projectId: string }): Promise<void> {
    const result = this.queue.then(async () => {
      const next = structuredClone(this.data);
      if ("pluginId" in target) delete next[target.pluginId];
      else
        for (const record of Object.values(next)) {
          if (Object.hasOwn(record.projects, target.projectId)) {
            delete record.projects[target.projectId];
            record.revision++;
          }
        }
      await writeJson(this.file, next);
      this.data = next;
    });
    this.queue = result.catch(() => {});
    return result;
  }
}
