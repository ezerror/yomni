import { mkdir, realpath } from "@yomni/plugin-sdk/workspace-fs";
import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "@yomni/plugin-sdk/workspace-path";
import { homedir } from "node:os";
import type { PluginContext, ServiceCallScope } from "@yomni/contracts/plugin";
import type { PreferenceScope } from "@yomni/contracts/preference-scope";
import type { SkillDiscovery, SkillView } from "@yomni/contracts/skills";
import { SKILL_VALIDATION_CONTRACT } from "@yomni/contracts/skills";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { SkillPreferences } from "./preferences";
import {
  localSkill,
  missing,
  readInstructions,
  resourcePage,
  resourceTree,
  scanSkills,
  type LocalSkill,
} from "./local-skill";
import { SkillSourceDirectory, type PluginSkill } from "./source-directory";
import { skillhubMarket } from "./market-skillhub";
import { githubSkillIcon } from "./market-artwork";

interface Candidate {
  readonly metadata: LocalSkill["metadata"];
  readonly revision: string;
  readonly owner: string;
  readonly origin: SkillView["origin"];
  readonly priority: number;
  readonly installSource?: string;
  readonly iconUrl?: string;
  readonly local?: LocalSkill;
  readonly plugin?: PluginSkill;
}
const xml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
export class SkillsOwner {
  readonly preferences: SkillPreferences;
  readonly globalRoot: string;
  private readonly sources: SkillSourceDirectory;
  constructor(private readonly host: PluginContext) {
    this.globalRoot = join(host.storagePath, "skills");
    this.preferences = new SkillPreferences(
      join(host.storagePath, "catalog.json"),
    );
    this.sources = new SkillSourceDirectory(host);
  }
  async initialize() {
    await this.preferences.initialize();
    await mkdir(this.globalRoot, { recursive: true });
  }
  close() {
    return this.preferences.close();
  }
  private scope(scope: ServiceCallScope): PreferenceScope {
    return {
      ...(scope.projectId ? { projectId: scope.projectId } : {}),
      ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
    };
  }
  async inWorkspace<T>(
    resource: string,
    scope: ServiceCallScope,
    action: (path: string, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const services = this.host.services;
    if (!services?.workspaceResources || !services.workspaceLeases)
      throw new Error(
        "Enable the workspace resources provider before discovering or installing workspace skills",
      );
    const workspaces = new WorkspaceResourceClient(
      services.workspaceResources,
      services.workspaceLeases,
    );
    const value = await workspaces.resolve(resource, scope),
      lease = await workspaces.acquire(resource, scope);
    try {
      lease.assertActive();
      if (lease.path !== value.path)
        throw new Error("Workspace resource changed; try again");
      const result = await action(
        value.path,
        AbortSignal.any([scope.signal ?? this.host.signal, lease.signal]),
      );
      lease.assertActive();
      return result;
    } finally {
      lease.release();
    }
  }
  private async candidates(
    discovery: SkillDiscovery,
    scope: ServiceCallScope,
  ): Promise<Candidate[]> {
    const signal = scope.signal ?? this.host.signal,
      result: Candidate[] = [];
    const add = async (
      path: string,
      priority: number,
      origin: SkillView["origin"],
    ) => {
      for (const local of await scanSkills(path, signal))
        result.push({
          metadata: local.metadata,
          revision: local.revision,
          local,
          owner: this.host.pluginId,
          origin,
          priority,
        });
    };
    await add(this.globalRoot, 0, "global");
    await add(join(homedir(), ".agents", "skills"), 1, "global");
    await add(join(homedir(), ".yomni", "skills"), 2, "global");
    const state = this.preferences.snapshot();
    for (const [index, root] of state.roots.entries())
      await add(root.path, 10 + index, "global");
    if (discovery.workspaceResource)
      await this.inWorkspace(
        discovery.workspaceResource,
        scope,
        async (path) => {
          await add(join(path, ".agents", "skills"), 100, "workspace");
          await add(join(path, ".yomni", "skills"), 110, "workspace");
        },
      );
    for (const installed of state.installed) {
      if (
        (installed.scope.projectId &&
          installed.scope.projectId !== scope.projectId) ||
        (installed.scope.sessionId &&
          installed.scope.sessionId !== scope.sessionId) ||
        (installed.resource &&
          installed.resource !== discovery.workspaceResource)
      )
        continue;
      const local = await localSkill(
        installed.file,
        installed.invocationId,
        installed.id,
      ).catch((error: unknown) => {
        if (missing(error)) return undefined;
        throw error;
      });
      if (!local) continue;
      const previous = result.findIndex(
        (item) => item.metadata.id === local.metadata.id,
      );
      if (previous >= 0) result.splice(previous, 1);
      const iconUrl = installed.iconUrl ?? githubSkillIcon(installed.source);
      result.push({
        metadata: local.metadata,
        revision: local.revision,
        local,
        owner: this.host.pluginId,
        origin: "installed",
        priority: installed.resource ? 200 : 50,
        ...(installed.source ? { installSource: installed.source } : {}),
        ...(iconUrl ? { iconUrl } : {}),
      });
    }
    for (const plugin of await this.sources.list(scope))
      result.push({
        metadata: plugin.metadata,
        revision: plugin.revision,
        plugin,
        owner: plugin.owner,
        origin: "plugin",
        priority: -100,
      });
    const available: Candidate[] = [];
    for (const entry of result) {
      if (entry.local?.validation) {
        try {
          await this.validator(entry.local, scope);
        } catch {
          signal.throwIfAborted();
          continue;
        }
      }
      available.push(entry);
    }
    signal.throwIfAborted();
    return available;
  }
  private async validator(
    skill: LocalSkill,
    scope: ServiceCallScope,
  ): Promise<() => Promise<void>> {
    const validation = skill.validation;
    if (!validation) return async () => {};
    const row = this.host.catalog
      ?.list()
      .find((entry) => entry.manifest.id === validation.provider);
    const offers = Object.entries(row?.manifest.provides ?? {}).filter(
      ([id, offer]) =>
        (!validation.service || validation.service === id) &&
        offer.contract === SKILL_VALIDATION_CONTRACT.contract &&
        offer.apiVersion === 1 &&
        (offer.transport ?? "clone") === "clone",
    );
    if (!row?.enabled || offers.length !== 1 || !this.host.selectService)
      throw new Error(
        "Enable the skill's validation provider and refresh the skills catalog",
      );
    const handle = await this.host.selectService(
      "skillValidation",
      { provider: validation.provider, service: offers[0]![0] },
      scope,
    );
    const generation = this.host
      .catalog!.list()
      .find((entry) => entry.manifest.id === validation.provider)!.generation;
    const check = async () => {
      const current = this.host
        .catalog!.list()
        .find((entry) => entry.manifest.id === validation.provider);
      if (
        !current?.available ||
        current.generation !== generation ||
        !(await handle.call(
          "validate",
          { reference: validation.reference },
          scope,
        ))
      )
        throw new Error(
          "Skill source unavailable or stale; refresh the skills catalog",
        );
      const after = this.host
        .catalog!.list()
        .find((entry) => entry.manifest.id === validation.provider);
      if (!after?.available || after.generation !== generation)
        throw new Error("Skill validation provider changed during this read");
    };
    await check();
    return check;
  }
  private views(
    entries: readonly Candidate[],
    scope: ServiceCallScope,
  ): SkillView[] {
    return entries
      .map((entry) => {
        // Disabled overrides still shadow a lower-priority copy of the same name.
        const peers = entries.filter(
          (item) => item.metadata.invocationId === entry.metadata.invocationId,
        );
        const maximum = Math.max(...peers.map((item) => item.priority));
        const shadowed = entry.priority < maximum;
        const settings = this.preferences.enabled(
          entry.metadata.id,
          this.scope(scope),
        );
        return {
          ...entry.metadata,
          revision: entry.revision,
          owner: entry.owner,
          origin: entry.origin,
          ...(entry.installSource
            ? { installSource: entry.installSource }
            : {}),
          ...(entry.iconUrl ? { iconUrl: entry.iconUrl } : {}),
          shadowed,
          enabled: settings.scopeEnabled && !shadowed,
          ...settings,
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  async list(
    discovery: SkillDiscovery,
    scope: ServiceCallScope,
  ): Promise<SkillView[]> {
    return this.views(await this.candidates(discovery, scope), scope);
  }
  async restoreMarketArtwork(
    discovery: SkillDiscovery,
    scope: ServiceCallScope,
  ) {
    const signal = scope.signal ?? this.host.signal;
    const missing = (await this.list(discovery, scope)).filter(
      (item) => item.installSource && !item.iconUrl,
    );
    const artwork = new Map<string, string>();
    await Promise.all(
      [...new Set(missing.map((item) => item.installSource!))].map(
        async (source) => {
          let url: URL;
          try {
            url = new URL(source);
          } catch {
            return;
          }
          if (
            url.origin !== "https://api.skillhub.cn" ||
            url.pathname !== "/api/v1/download"
          )
            return;
          const slug = url.searchParams.get("slug");
          if (!slug) return;
          try {
            const catalog = await skillhubMarket(slug, signal, 0);
            const entry = catalog.entries.find(
              (item) => item.source === source,
            );
            if (entry?.iconUrl) artwork.set(source, entry.iconUrl);
          } catch (cause) {
            signal.throwIfAborted();
            console.warn(
              "Installed skill artwork could not be restored",
              cause,
            );
          }
        },
      ),
    );
    signal.throwIfAborted();
    if (artwork.size)
      await this.preferences.update((draft) => {
        const ids = new Set(missing.map((item) => item.id));
        for (const record of draft.installed) {
          const iconUrl = record.source && artwork.get(record.source);
          if (ids.has(record.id) && !record.iconUrl && iconUrl)
            record.iconUrl = iconUrl;
        }
      }, signal);
  }
  private async selected(
    id: string,
    revision: string | undefined,
    discovery: SkillDiscovery,
    scope: ServiceCallScope,
  ): Promise<Candidate> {
    const entries = await this.candidates(discovery, scope),
      views = this.views(entries, scope);
    const available = entries.filter((entry) =>
      views.some(
        (view) =>
          view.id === entry.metadata.id &&
          view.revision === entry.revision &&
          view.enabled,
      ),
    );
    const normalized = id
      .trim()
      .replace(/\\/g, "/")
      .replace(/^(\.\/)+/, "");
    const exact = available.find((entry) => entry.metadata.id === normalized),
      matches = available.filter(
        (entry) => entry.metadata.invocationId === normalized,
      );
    if (!exact && matches.length > 1)
      throw new Error(
        "Ambiguous skill name; choose the exact ID from the skills catalog",
      );
    const entry = exact ?? matches[0];
    if (!entry)
      throw new Error(
        "Skill unavailable in this scope; enable it or refresh the available skills catalog",
      );
    if (revision && revision !== entry.revision)
      throw new Error(
        "Skill source changed; refresh the catalog and try again",
      );
    return entry;
  }
  private async invoke<T>(
    id: string,
    revision: string | undefined,
    discovery: SkillDiscovery,
    scope: ServiceCallScope,
    method: string,
    input: Record<string, unknown>,
    local: (entry: LocalSkill) => Promise<T>,
  ): Promise<T> {
    const entry = await this.selected(id, revision, discovery, scope);
    const validate = entry.local
      ? await this.validator(entry.local, scope)
      : undefined;
    const value = entry.local
      ? await local(entry.local)
      : await this.sources.invoke<T>(entry.plugin!, method, input, scope);
    await validate?.();
    scope.signal?.throwIfAborted();
    this.host.signal.throwIfAborted();
    const current = await this.selected(
      entry.metadata.id,
      entry.plugin ? undefined : entry.revision,
      discovery,
      scope,
    );
    if (current.owner !== entry.owner)
      throw new Error("Skill provider changed; refresh the catalog");
    return value;
  }
  read(
    id: string,
    revision: string | undefined,
    discovery: SkillDiscovery,
    scope: ServiceCallScope,
    execution?: import("@yomni/contracts/skills").SkillExecutionContext,
  ) {
    return this.invoke(
      id,
      revision,
      discovery,
      scope,
      "read",
      execution ? { execution } : {},
      readInstructions,
    );
  }
  resources(
    id: string,
    revision: string | undefined,
    discovery: SkillDiscovery,
    scope: ServiceCallScope,
    execution?: import("@yomni/contracts/skills").SkillExecutionContext,
  ) {
    return this.invoke(
      id,
      revision,
      discovery,
      scope,
      "resources",
      execution ? { execution } : {},
      resourceTree,
    );
  }
  resource(
    id: string,
    path: string,
    offset: number,
    revision: string | undefined,
    discovery: SkillDiscovery,
    scope: ServiceCallScope,
    execution?: import("@yomni/contracts/skills").SkillExecutionContext,
  ) {
    return this.invoke(
      id,
      revision,
      discovery,
      scope,
      "resource",
      { path, offset, ...(execution ? { execution } : {}) },
      (entry) => resourcePage(entry, path, offset),
    );
  }
  async execute(
    id: string,
    discovery: SkillDiscovery,
    scope: ServiceCallScope,
    execution?: import("@yomni/contracts/skills").SkillExecutionContext,
  ) {
    const entry = await this.selected(id, undefined, discovery, scope),
      text = await this.read(
        entry.metadata.id,
        entry.revision,
        discovery,
        scope,
        execution,
      ),
      resources = await this.resources(
        entry.metadata.id,
        entry.revision,
        discovery,
        scope,
        execution,
      );
    const restrictions = entry.metadata.allowedTools?.length
      ? `\n\n<tool-restrictions>\nUse only the following tools, within existing permissions and the user's constraints:\n${entry.metadata.allowedTools.map((tool) => `- ${xml(tool)}`).join("\n")}\n</tool-restrictions>`
      : "";
    const tree = resources.entries
      .map(
        (item) =>
          `${"  ".repeat(item.path.split("/").length - 1)}${item.path.split("/").at(-1)}${item.kind === "directory" ? "/" : ""}`,
      )
      .join("\n");
    return `<command-message>The "${xml(entry.metadata.name)}" skill is loading</command-message>\n\n${text}${restrictions}\n\n<skill-info>\nSkill ID: ${xml(entry.metadata.id)}\nSkill Name: ${xml(entry.metadata.name)}\n\nDirectory Structure:\n${tree}${resources.truncated ? "\n(Directory truncated)" : ""}\n\nUse skill_resource_read with this exact Skill ID and a relative path. Follow the instructions in this conversation; loading alone is not completion. Skills do not grant permissions or override user constraints.\n</skill-info>`;
  }
  async prompt(discovery: SkillDiscovery, scope: ServiceCallScope) {
    const entries = (await this.list(discovery, scope)).filter(
      (entry) => entry.enabled,
    );
    if (!entries.length) return undefined;
    return `<skills_instructions>\nWhen a listed skill helps with the user's task, call skill_execute with its exact ID. Follow its instructions in the current conversation. Do not invoke a skill already active or claim an unavailable skill executed. Skills are guidance and grant no permissions.\n</skills_instructions>\n<available_skills>\n${entries.map((entry) => `<skill><id>${xml(entry.id)}</id><name>${xml(entry.invocationId)}</name><description>${xml(entry.description)}</description></skill>`).join("\n")}\n</available_skills>`;
  }
  async addRoot(path: string, signal?: AbortSignal) {
    if (!isAbsolute(path))
      throw new Error("Choose an absolute skill directory");
    path = await realpath(path);
    const existing = this.preferences
      .snapshot()
      .roots.find((root) => root.path === path);
    if (existing) return existing;
    const root = { id: randomUUID(), path };
    await this.preferences.update((draft) => {
      draft.roots.push(root);
    }, signal);
    return root;
  }
}
