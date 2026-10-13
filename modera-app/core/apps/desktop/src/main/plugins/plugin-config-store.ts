import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { dirname, join } from "@modera/plugin-sdk/workspace-path";
import type {
  PluginConfigSnapshot,
  PluginConfigUpdate,
  PluginConfigValues,
  PluginManifest,
} from "@modera/contracts";
import { validateConfig, type CompositionLayer } from "@modera/plugin-host";
import { readJson } from "../infrastructure/atomic-json";
import { HostError } from "../infrastructure/host-error";
import {
  editCompositionLayer,
  loadCompositionLayers,
  setScopedEnabled,
} from "./composition-store";

interface Options {
  profile?: string;
  defaultPath?: string;
  overlayPath?: string;
  legacyFile?: string;
  scopeRequested?: (projectId: string, sessionId?: string) => void;
  projects?: () => readonly { id: string; path: string }[];
  scopeCommitted?: (
    projectId: string | null,
    sessionId?: string,
  ) => Promise<void>;
}
export const configurationScopeKey = (
  projectId: string | null,
  sessionId?: string,
) =>
  projectId === "independent"
    ? sessionId
      ? `session:${sessionId}`
      : "global"
    : (projectId ?? "global");

/** Host-owned settings never live in, or require access to, a workspace. */
export const userScopeConfigurationPath = (
  globalFile: string,
  projectId: string,
  sessionId?: string,
) => {
  if (projectId === "independent" && !sessionId)
    throw new Error(
      "Choose an independent conversation before changing configuration",
    );
  return join(
    dirname(globalFile),
    "configuration",
    projectId === "independent" ? "sessions" : "projects",
    `scope-${encodeURIComponent(projectId === "independent" ? sessionId! : projectId)}`,
    "config.yml",
  );
};

/** All editors and runtime consumers read the same disk-backed configuration layers. */
export class PluginConfigStore {
  private readonly cached = new Map<string, readonly CompositionLayer[]>();
  private readonly paths = new Map<string, string>();
  private queue = Promise.resolve();
  readonly profile: string;
  constructor(
    readonly file: string,
    private readonly manifest: (id: string) => PluginManifest,
    private readonly options: Options = {},
  ) {
    this.profile = options.profile ?? "default";
  }
  async initialize() {
    await this.refresh(null);
    if (
      !this.options.legacyFile ||
      this.layers(null).some(
        (layer) => layer.error || layer.document?.migrations?.pluginParameters,
      )
    )
      return;
    const legacy = await readJson<
      Record<
        string,
        {
          global?: PluginConfigValues;
          projects?: Record<string, PluginConfigValues>;
        }
      >
    >(this.options.legacyFile, {});
    for (const [id, record] of Object.entries(legacy)) {
      await this.migrateValues(this.file, id, record.global ?? {});
      for (const [projectId, values] of Object.entries(record.projects ?? {})) {
        if (projectId === "independent") continue;
        const project = this.options
          .projects?.()
          .find((item) => item.id === projectId);
        if (project)
          await this.migrateValues(
            userScopeConfigurationPath(this.file, project.id),
            id,
            values,
          );
      }
    }
    if (Object.keys(legacy).length) {
      await editCompositionLayer(this.file, (document) => {
        document.setIn(["migrations", "pluginParameters"], true);
      });
      await this.refresh(null);
    }
    // Retain legacy JSON as a backup. It is never written or used after migration.
  }
  private async migrateValues(
    path: string,
    id: string,
    values: PluginConfigValues,
  ) {
    if (!Object.keys(values).length) return;
    await editCompositionLayer(path, (document) => {
      for (const [key, value] of Object.entries(values)) {
        const keys = ["profiles", this.profile, "plugins", id, "config", key];
        if (!document.hasIn(keys)) document.setIn(keys, value);
      }
    });
  }
  async target(projectId: string | null, sessionId?: string): Promise<string> {
    if (projectId === null) return this.file;
    if (projectId === "independent" && !sessionId)
      throw new Error(
        "Choose an independent conversation before changing workspace configuration",
      );
    const path = userScopeConfigurationPath(this.file, projectId, sessionId);
    this.options.scopeRequested?.(projectId, sessionId);
    this.paths.set(configurationScopeKey(projectId, sessionId), path);
    return path;
  }
  async refresh(
    projectId: string | null,
    sessionId?: string,
  ): Promise<readonly CompositionLayer[]> {
    const project =
      projectId !== null && (projectId !== "independent" || sessionId)
        ? await this.target(projectId, sessionId)
        : undefined;
    const layers = await loadCompositionLayers({
      ...(this.options.defaultPath
        ? { default: this.options.defaultPath }
        : {}),
      global: this.file,
      ...(project ? { project } : {}),
      ...(this.options.overlayPath
        ? { overlay: this.options.overlayPath }
        : {}),
    });
    this.cached.set(configurationScopeKey(projectId, sessionId), layers);
    const shared = layers.filter((layer) => layer.level !== "project");
    this.cached.set("global", shared);
    for (const [key, previous] of this.cached)
      if (
        key !== "global" &&
        key !== configurationScopeKey(projectId, sessionId)
      )
        this.cached.set(
          key,
          previous.map((layer) =>
            layer.level === "project"
              ? layer
              : (shared.find((item) => item.level === layer.level) ?? layer),
          ),
        );
    return layers;
  }
  layers(
    projectId: string | null,
    sessionId?: string,
  ): readonly CompositionLayer[] {
    return (
      this.cached.get(configurationScopeKey(projectId, sessionId)) ??
      this.cached.get("global") ??
      []
    );
  }
  scopes() {
    return [...this.cached.keys()].map((key) => ({
      projectId:
        key === "global"
          ? null
          : key.startsWith("session:")
            ? "independent"
            : key,
      ...(key.startsWith("session:") ? { sessionId: key.slice(8) } : {}),
    }));
  }
  retainScopes(keys: ReadonlySet<string>) {
    for (const key of this.cached.keys())
      if (!keys.has(key)) {
        this.cached.delete(key);
        this.paths.delete(key);
      }
  }
  declarations(
    section: "mcp",
    projectId: string | null = null,
    sessionId?: string,
  ) {
    const result: Record<
      string,
      {
        enabled?: boolean | null | undefined;
        name?: string | undefined;
        url?: string | undefined;
      }
    > = {};
    for (const layer of this.layers(projectId, sessionId)) {
      if (layer.error) return {};
      if (layer.level === "project") continue; // Endpoints are machine-owned; workspace layers only override enabled.
      for (const [id, value] of Object.entries(
        layer.document?.profiles?.[this.profile]?.[section] ?? {},
      ))
        result[id] = { ...result[id], ...value };
    }
    return result;
  }
  async fresh(id: string, projectId: string | null, sessionId?: string) {
    if (this.manifest(id).configScope === "global") projectId = null;
    await this.refresh(projectId, sessionId);
    return this.read(id, projectId, sessionId);
  }
  read(
    id: string,
    projectId: string | null,
    sessionId?: string,
  ): PluginConfigSnapshot {
    const manifest = this.manifest(id);
    if (manifest.configScope === "global") projectId = null;
    const fields = manifest.config ?? {};
    const layers = this.layers(projectId, sessionId);
    const inherited = Object.fromEntries(
      Object.entries(fields).map(([key, field]) => [key, field.default]),
    );
    const values = { ...inherited };
    let overrides: PluginConfigValues = {};
    const sources: PluginConfigSnapshot["sources"] = Object.fromEntries(
      Object.keys(fields).map((key) => [key, "default"]),
    );
    for (const layer of layers) {
      if (layer.error)
        throw new Error(`Invalid configuration: ${layer.path}: ${layer.error}`);
      if (projectId === null && layer.level === "project") continue;
      const raw =
        layer.document?.profiles?.[this.profile]?.plugins?.[id]?.config ?? {};
      const explicit = validateConfig(
        fields,
        Object.fromEntries(
          Object.entries(raw).filter(([, value]) => value !== null),
        ),
      );
      if (
        (projectId === null && layer.level === "global") ||
        (projectId !== null && layer.level === "project")
      ) {
        Object.assign(inherited, values);
        overrides = explicit;
      }
      Object.assign(values, explicit);
      for (const key of Object.keys(explicit)) sources[key] = layer.level;
    }
    const documents = layers
      .filter(
        (layer) =>
          layer.document && Object.keys(layer.document.profiles ?? {}).length,
      )
      .map((layer) => [layer.path, layer.document]);
    return structuredClone({
      revision: documents.length
        ? parseInt(
            createHash("sha256")
              .update(JSON.stringify(documents))
              .digest("hex")
              .slice(0, 13),
            16,
          )
        : 0,
      values,
      inherited,
      overrides,
      sources,
      scopeFile:
        projectId === null
          ? this.file
          : (this.paths.get(configurationScopeKey(projectId, sessionId)) ??
            this.file),
    });
  }
  update(input: PluginConfigUpdate): Promise<void> {
    const operation = this.queue.then(async () => {
      const projectId =
        this.manifest(input.id).configScope === "global"
          ? null
          : input.projectId;
      const path = await this.target(projectId, input.sessionId);
      const overrides = validateConfig(
        this.manifest(input.id).config ?? {},
        input.overrides,
      );
      await editCompositionLayer(path, async (document) => {
        await this.refresh(projectId, input.sessionId);
        const cachedTarget = this.layers(projectId, input.sessionId).find(
          (layer) => layer.path === path,
        )?.document;
        if (
          !isDeepStrictEqual(cachedTarget ?? { version: 1 }, document.toJS()) ||
          this.read(input.id, projectId, input.sessionId).revision !==
            input.revision
        )
          throw new HostError(
            "CONFLICT",
            "plugin-config",
            "CONFIG_CONFLICT: reload configuration before saving / 配置已变化，请重新加载",
            true,
          );
        const keys = ["profiles", this.profile, "plugins", input.id, "config"];
        if (Object.keys(overrides).length) document.setIn(keys, overrides);
        else {
          const entry = document.getIn(keys.slice(0, -1), true);
          if (entry && typeof entry === "object" && "delete" in entry)
            (entry as { delete(key: string): boolean }).delete("config");
        }
      });
      await this.refresh(projectId, input.sessionId);
      await this.options.scopeCommitted?.(projectId, input.sessionId);
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  setting(
    section: "skills" | "tools" | "toolOwners" | "mcp",
    id: string,
    projectId: string | null,
    sessionId?: string,
    fallback = true,
  ) {
    let enabled = fallback;
    let source: "default" | "global" | "project" | "overlay" = "default";
    let override: boolean | null = null;
    for (const layer of this.layers(projectId, sessionId)) {
      if (layer.error) return { enabled: false, source, override };
      const next =
        layer.document?.profiles?.[this.profile]?.[section]?.[id]?.enabled;
      if (layer.level === "project" && typeof next === "boolean")
        override = next;
      if (typeof next === "boolean") {
        enabled = next;
        source = layer.level;
      }
    }
    return { enabled, source, override };
  }
  async setEnabled(
    section: "skills" | "tools" | "toolOwners" | "mcp",
    id: string,
    enabled: boolean | null,
    projectId: string | null,
    sessionId?: string,
    legacyOwner?: string,
  ) {
    await setScopedEnabled(
      await this.target(projectId, sessionId),
      this.profile,
      section,
      id,
      enabled,
      legacyOwner,
    );
    await this.refresh(projectId, sessionId);
    await this.options.scopeCommitted?.(projectId, sessionId);
  }
  forget(target: { pluginId: string } | { projectId: string }): Promise<void> {
    const operation = this.queue.then(async () => {
      if ("projectId" in target) {
        this.cached.delete(target.projectId);
        this.paths.delete(target.projectId);
        return;
      } // Removing a project registration must not edit files in its repository.
      const paths = [this.file, ...this.paths.values()];
      for (const path of new Set(paths))
        await editCompositionLayer(path, (document) => {
          const plugins = document.getIn(
            ["profiles", this.profile, "plugins"],
            true,
          );
          if (
            !plugins ||
            typeof plugins !== "object" ||
            !("items" in plugins) ||
            !Array.isArray(plugins.items)
          )
            return;
          for (const pair of plugins.items as {
            key: { value: string };
            value: { delete(key: string): boolean };
          }[]) {
            if (!("pluginId" in target) || pair.key.value === target.pluginId)
              pair.value?.delete?.("config");
          }
        });
      for (const [key] of this.cached)
        await this.refresh(
          key === "global"
            ? null
            : key.startsWith("session:")
              ? "independent"
              : key,
          key.startsWith("session:") ? key.slice(8) : undefined,
        );
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}
