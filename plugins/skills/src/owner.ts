import { mkdir, realpath } from "@yomni/plugin-sdk/workspace-fs";
import { createHash, randomUUID } from "node:crypto";
import { isAbsolute, isRemotePath, join, remotePath, workspaceUri } from "@yomni/plugin-sdk/workspace-path";
import { withWorkspaceOperation } from "@yomni/plugin-sdk/workspace-services";
import { withOptionalRemoteOperations } from "@yomni/plugin-sdk/workspace-transport";
import { homedir } from "node:os";
import type { PluginContext, ServiceCallScope } from "@yomni/contracts/plugin";
import type { PreferenceScope } from "@yomni/contracts/preference-scope";
import type { SkillDiscovery, SkillView } from "@yomni/contracts/skills";
import type { SshProfile } from "@yomni/contracts/ssh";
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
  readonly sshAccount?: string;
}
type WorkspaceDiscovery = SkillDiscovery & {
  readonly activeWorkspace?: () => Promise<string | undefined>;
};
const xml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
export class SkillsOwner {
  private readonly resolvedRemotes = new Map<string, NonNullable<Candidate["metadata"]["remoteSource"]>>();
  private readonly loadedRemotes = new Map<string, string>();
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
    discovery: WorkspaceDiscovery,
    scope: ServiceCallScope,
  ): Promise<Candidate[]> {
    if (discovery.sshWorkspaceOnly && !discovery.activeWorkspace) return [];
    const signal = scope.signal ?? this.host.signal,
      result: Candidate[] = [];
    const add = async (
      path: string,
      priority: number,
      origin: SkillView["origin"],
      target = result,
      workspaceSignal = signal,
      account?: string,
    ) => {
      for (const scanned of await scanSkills(path, workspaceSignal)) {
        const local = account ? {
          ...scanned,
          metadata: {
            ...scanned.metadata,
            id: `yomni.skills.ssh.${createHash("sha256").update(JSON.stringify([account, scanned.metadata.id])).digest("hex").slice(0, 24)}`,
          },
        } : scanned;
        target.push({
          metadata: local.metadata,
          revision: local.revision,
          local,
          owner: this.host.pluginId,
          origin,
          priority,
          ...(account ? { sshAccount: account } : {}),
        });
      }
    };
    await add(this.globalRoot, 0, "global");
    await add(join(homedir(), ".agents", "skills"), 1, "global");
    await add(join(homedir(), ".yomni", "skills"), 2, "global");
    const state = this.preferences.snapshot();
    for (const [index, root] of state.roots.entries())
      await add(root.path, 10 + index, "global");
    const resource = discovery.workspaceResource;
    const registered = resource && discovery.activeWorkspace
      ? await this.registeredWorkspace(resource, scope)
      : undefined;
    const ssh = isRemotePath(registered);
    let workspaceAccount: string | undefined;
    if (ssh && registered && resource) {
      const { profileId } = remotePath(registered);
      const account = await this.sshAccount(profileId, scope);
      if (account) {
        const remote: Candidate[] = [];
        try {
          await this.readSsh(scope, async () => {
            await add(join(registered, ".agents", "skills"), 100, "workspace", remote, signal, account);
            await add(join(registered, ".yomni", "skills"), 110, "workspace", remote, signal, account);
            await add(workspaceUri(profileId, "/~/.agents/skills"), 90, "workspace", remote, signal, account)
              .catch((error: { code?: string }) => {
                if (!["EACCES", "EPERM"].includes(error?.code ?? "")) throw error;
              });
          });
        } catch (error) {
          signal.throwIfAborted();
          if (await this.sshAccount(profileId, scope) === account && (error as { code?: string })?.code !== "SSH_WORKSPACE_OFFLINE") throw error;
          remote.length = 0;
        }
        if (await discovery.activeWorkspace?.() === resource &&
            await this.registeredWorkspace(resource, scope) === registered &&
            await this.sshAccount(profileId, scope) === account) {
          workspaceAccount = account;
          const deduped = new Map<string, Candidate>();
          for (const candidate of remote) {
            const previous = deduped.get(candidate.metadata.id);
            if (!previous || candidate.priority > previous.priority)
              deduped.set(candidate.metadata.id, candidate);
          }
          result.push(...deduped.values());
        }
      }
    } else if (resource && (!discovery.activeWorkspace || registered) && !discovery.sshWorkspaceOnly) {
      await this.inWorkspace(
        resource,
        scope,
        async (path, workspaceSignal) => {
          await add(join(path, ".agents", "skills"), 100, "workspace", result, workspaceSignal);
          await add(join(path, ".yomni", "skills"), 110, "workspace", result, workspaceSignal);
        },
      );
    }
    if (discovery.sshWorkspaceOnly && !ssh) return [];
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
      const installedSsh = ssh && isRemotePath(installed.file);
      if (installedSsh && (!workspaceAccount ||
          remotePath(installed.file).profileId !== remotePath(registered!).profileId)) continue;
      const read = () => localSkill(installed.file, installed.invocationId, installed.id);
      const local = await (installedSsh ? this.readSsh(scope, read) : read()).catch(async (error: unknown) => {
        if (missing(error) || (installedSsh && ((error as { code?: string })?.code === "SSH_WORKSPACE_OFFLINE" ||
            await this.sshAccount(remotePath(installed.file).profileId, scope) !== workspaceAccount))) return undefined;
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
        ...(installedSsh && workspaceAccount ? { sshAccount: workspaceAccount } : {}),
        ...(installed.source ? { installSource: installed.source } : {}),
        ...(iconUrl ? { iconUrl } : {}),
      });
    }
    for (const plugin of await this.sources.list(scope))
      result.push({
        metadata: plugin.metadata,
        revision: plugin.metadata.contentVersion ?? plugin.revision,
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
    if (workspaceAccount && registered && (await discovery.activeWorkspace?.() !== resource ||
        await this.registeredWorkspace(resource!, scope) !== registered ||
        await this.sshAccount(remotePath(registered).profileId, scope) !== workspaceAccount)) {
      return available.filter((entry) => !entry.sshAccount);
    }
    signal.throwIfAborted();
    return available;
  }
  private async registeredWorkspace(resource: string, scope: ServiceCallScope) {
    const resources = this.host.services?.workspaceResources;
    if (!resources) return undefined;
    // resolve() and acquire() can connect to SSH when verifying a directory.
    const registered = await new WorkspaceResourceClient(resources).list(scope);
    return registered.find(({ id }) => id === resource)?.path;
  }
  private readSsh<T>(scope: ServiceCallScope, read: () => Promise<T>) {
    return withWorkspaceOperation(this.host, { ...scope, signal: scope.signal ?? this.host.signal }, () =>
      withOptionalRemoteOperations(read),
    );
  }
  private async sshAccount(profileId: string, scope: ServiceCallScope) {
    try {
      const profiles = await this.host.services?.sshCatalog?.call("list", {}, scope) as readonly SshProfile[] | undefined;
      const profile = profiles?.find((entry) => entry.id === profileId);
      if (profile?.status !== "connected") return;
      return JSON.stringify([profile.id, profile.host, profile.port, profile.username, profile.jumpHost, profile.jumpProfileId]);
    } catch {
      scope.signal?.throwIfAborted();
      return undefined;
    }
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
          enabled: settings.scopeEnabled && !shadowed && !entry.metadata.unavailableReason,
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
    const locator = this.resolvedRemotes.get(JSON.stringify([scope.projectId, scope.sessionId, normalized]));
    const listed = entries.some((item) => item.metadata.id === normalized);
    const lookedUp = !listed && !exact && !matches.length && locator
      ? await this.sources.lookup(locator.id, locator.uri, scope) : undefined;
    const direct = lookedUp && {
      metadata: lookedUp.metadata, plugin: lookedUp, owner: lookedUp.owner,
      origin: "plugin" as const, revision: lookedUp.metadata.contentVersion!, priority: -100,
    };
    const entry = exact ?? matches[0] ??
      (direct && this.views([direct], scope)[0]?.enabled ? direct : undefined);
    if (direct?.metadata.unavailableReason || entry?.metadata.unavailableReason ||
        entries.some((item) => (item.metadata.id === normalized || item.metadata.invocationId === normalized) &&
          item.metadata.unavailableReason))
      throw new Error("This MCP skill does not publish a verifiable resource manifest");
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
      ? entry.sshAccount
        ? await this.readSsh(scope, () => local(entry.local!))
        : await local(entry.local)
      : await this.sources.invoke<T>(entry.plugin!, method, input, scope);
    await validate?.();
    scope.signal?.throwIfAborted();
    this.host.signal.throwIfAborted();
    const current = await this.selected(
      entry.metadata.id,
      entry.plugin && !entry.metadata.contentVersion ? undefined : entry.revision,
      discovery,
      scope,
    );
    if (current.owner !== entry.owner)
      throw new Error("Skill provider changed; refresh the catalog");
    return value;
  }
  async prepareLoad(
    input: { skill?: string; source?: string; uri?: string },
    discovery: SkillDiscovery,
    scope: ServiceCallScope,
  ) {
    let id = input.skill;
    if (input.source || input.uri) {
      if (id || !input.source || !input.uri)
        throw new Error("Choose a skill ID or provide an MCP source and URI");
      const direct = await this.sources.lookup(input.source, input.uri, scope);
      if (!direct?.metadata.remoteSource)
        throw new Error("That skill is unavailable from the selected MCP source");
      id = direct.metadata.id;
      const key = JSON.stringify([scope.projectId, scope.sessionId, id]);
      this.resolvedRemotes.set(key, direct.metadata.remoteSource);
      if (this.resolvedRemotes.size > 500)
        this.resolvedRemotes.delete(this.resolvedRemotes.keys().next().value!);
    }
    if (!id) throw new Error("Choose a skill to load");
    const entry = await this.selected(id, undefined, discovery, scope);
    if (!entry.metadata.contentVersion || !entry.plugin) return { skill: entry.metadata };
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.host.signal]);
    const plugin = entry.plugin;
    let waiting = false;
    const timer = setInterval(() => {
      if (waiting || signal.aborted) return;
      waiting = true;
      void this.sources.currentVersion(plugin, { ...scope, signal }).then((current) => {
        if (!current) controller.abort(new Error("MCP skill changed while waiting for approval"));
      }).catch((cause) => controller.abort(cause)).finally(() => { waiting = false; });
    }, 3_000);
    timer.unref();
    const dispose = () => {
      clearInterval(timer);
      controller.abort();
    };
    signal.addEventListener("abort", () => clearInterval(timer), { once: true });
    return { skill: entry.metadata, approvalSignal: signal, dispose };
  }
  private remoteLoadKey(id: string, scope: ServiceCallScope, runId: string) {
    return JSON.stringify([scope.projectId, scope.sessionId, runId, id]);
  }
  async runResource(
    id: string, path: string, offset: number, discovery: SkillDiscovery,
    scope: ServiceCallScope, runId: string,
  ) {
    const entry = await this.selected(id, undefined, discovery, scope);
    if (entry.metadata.contentVersion &&
        this.loadedRemotes.get(this.remoteLoadKey(entry.metadata.id, scope, runId)) !== entry.metadata.contentVersion)
      throw new Error("Load and approve this version of the MCP skill before reading its files");
    return this.resource(entry.metadata.id, path, offset, entry.revision, discovery, scope, { runId });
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
    approvedVersion?: string,
  ) {
    const entry = await this.selected(id, undefined, discovery, scope);
    if (entry.metadata.contentVersion && entry.metadata.contentVersion !== approvedVersion)
      throw new Error("MCP skill changed. Review and approve its current version.");
    const text = await this.read(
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
    if (entry.metadata.contentVersion && execution?.runId) {
      this.loadedRemotes.set(this.remoteLoadKey(entry.metadata.id, scope, execution.runId), entry.metadata.contentVersion);
      if (this.loadedRemotes.size > 500)
        this.loadedRemotes.delete(this.loadedRemotes.keys().next().value!);
    }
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
