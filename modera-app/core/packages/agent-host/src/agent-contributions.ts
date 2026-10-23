import { isDeepStrictEqual } from "node:util";
import type {
  ToolContext,
  ToolContribution,
  PluginContributions,
} from "@modera/contracts";
import {
  cancellable,
  type PluginRuntimeEntry,
  type PluginRuntimeExtension,
} from "@modera/plugin-host";
import { ToolRegistry } from "./tool-registry";
import { SkillRegistry } from "./skill-registry";
import { ContextRegistry } from "./context-registry";
import { PromptSectionRegistry } from "./prompt-section-registry";
import { PromptDocumentRegistry } from "./prompt-document-registry";
import { RunChangesRegistry } from "./run-changes-registry";
interface Entry extends PluginRuntimeEntry {
  validateSkillSource?: NonNullable<
    import("@modera/contracts").PluginContributions["validateSkillSource"]
  >;
  sessionDeleted?: NonNullable<
    import("@modera/contracts").PluginContributions["sessionDeleted"]
  >;
  runCompleted?: NonNullable<
    import("@modera/contracts").PluginContributions["runCompleted"]
  >;
  observationSchedule?: NonNullable<
    import("@modera/contracts").PluginContributions["observationSchedule"]
  >;
}

export class AgentContributions implements PluginRuntimeExtension {
  readonly contributionKeys = [
    "runChanges",
    "tools",
    "skills",
    "contextProviders",
    "promptSections",
    "promptPolicy",
    "promptEditor",
    "runCompleted",
    "observationSchedule",
    "sessionDeleted",
    "validateSkillSource",
    "toolHooks",
  ];
  private readonly entries = new Map<string, Entry>();
  private taskSequence = 0;
  private readonly background = new Map<
    string,
    {
      task: import("@modera/contracts").BackgroundTask;
      signal: AbortSignal;
    }
  >();
  readonly skills: SkillRegistry;
  readonly contextRegistry: ContextRegistry;
  readonly promptSections: PromptSectionRegistry;
  readonly promptDocuments: PromptDocumentRegistry;
  readonly runChanges: RunChangesRegistry;
  constructor(
    private readonly tools: ToolRegistry,
    private readonly isAvailable: (id: string, projectId?: string) => boolean,
    private readonly enabled: (id: string, projectId?: string) => boolean,
    private readonly changed: (
      event: import("@modera/contracts").PluginUiChange,
    ) => void,
    private readonly history?: import("@modera/contracts").PluginHistoryHost,
    private readonly requestObservation?: (
      owner: string,
      context: ToolContext,
      selection: import("@modera/contracts").ModelSelection,
    ) => Promise<void>,
    runChangeCommands?: (
      owner: string,
      context: import("@modera/contracts").RunChangesContext,
    ) => NonNullable<import("@modera/contracts").RunChangesContext["command"]>,
    runChangeScopeSignal?: (owner: string, projectId: string) => AbortSignal,
  ) {
    this.runChanges = new RunChangesRegistry(
      isAvailable,
      runChangeCommands,
      runChangeScopeSignal,
    );
    this.contextRegistry = new ContextRegistry(isAvailable);
    this.promptSections = new PromptSectionRegistry(
      isAvailable,
      (id, request) => tools.enabled(id, request),
    );
    this.promptDocuments = new PromptDocumentRegistry(isAvailable);
    this.skills = new SkillRegistry(
      tools,
      (id, project) => this.isAvailable(id, project),
      async (source, context) => {
        const entry = this.entries.get(source.pluginId);
        if (
          !entry?.validateSkillSource ||
          !this.isAvailable(source.pluginId, context.projectId)
        )
          return false;
        const signal = AbortSignal.any([
          context.signal,
          entry.controller!.signal,
          AbortSignal.timeout(1500),
        ]);
        return cancellable(
          entry.validateSkillSource(source.reference, {
            ...context,
            signal,
            toolVersions: this.toolVersions(context.projectId),
          }),
          signal,
        );
      },
    );
  }
  backgroundTasks(): readonly import("@modera/contracts").BackgroundTask[] {
    return [...this.background.values()].map(({ task, signal }) => ({
      ...task,
      stopping: signal.aborted,
    }));
  }
  add(entry: PluginRuntimeEntry): void {
    this.entries.set(entry.source.manifest.id, entry);
  }
  remove(id: string): void {
    this.entries.delete(id);
  }
  available(id: string): boolean {
    return !this.cleanupPending.has(id);
  }
  contextData(projectId?: string) {
    return { toolVersions: this.toolVersions(projectId) };
  }
  metadata(entry: PluginRuntimeEntry) {
    const id = entry.source.manifest.id;
    const tools = this.tools
      .entries()
      .filter((tool) => tool.ownerPluginId === id);
    return {
      toolDefinitions:
        entry.source.manifest.tools ??
        tools.map((tool) => tool.contribution.definition),
      skills: entry.source.manifest.skills ?? this.skills.metadata(id),
      tools: tools.map((tool) => tool.contribution.definition.id),
    };
  }
  private cleanupPending = new Set<string>();
  setCleanupPending(owners: readonly string[]): void {
    this.cleanupPending = new Set(owners);
    for (const [owner, entry] of this.entries) {
      if (this.cleanupPending.has(owner))
        for (const call of entry.calls) call.controller.abort();
    }
  }
  sessionCleanupOwners(): string[] {
    return [...this.entries]
      .filter(([, entry]) =>
        entry.source.manifest.permissions.includes("pal.runs.observe"),
      )
      .map(([id]) => id);
  }

  async cleanupSession(
    owner: string,
    event: import("@modera/contracts").SessionDeletedEvent,
    shutdown: AbortSignal,
  ): Promise<boolean> {
    const entry = this.entries.get(owner);
    // Disabled or removed plugins keep their durable delivery pending for reactivation/reinstall.
    if (
      !entry ||
      entry.state !== "active" ||
      !this.enabled(owner, event.projectId)
    )
      return false;
    if (!entry.sessionDeleted) return true;
    const controller = new AbortController();
    const call = { context: event, controller };
    entry.calls.add(call);
    const signal = AbortSignal.any([
      shutdown,
      entry.controller!.signal,
      controller.signal,
      AbortSignal.timeout(15_000),
    ]);
    try {
      signal.throwIfAborted();
      await cancellable(entry.sessionDeleted(event, signal), signal);
      return true;
    } finally {
      controller.abort();
      entry.calls.delete(call);
    }
  }
  async observeRun(
    event: import("@modera/contracts").CompletedRunObservation,
    generate: import("@modera/contracts").ObservationGenerator,
    sourceSignal?: AbortSignal,
    owner?: string,
  ): Promise<"done" | "retry"> {
    const results = await Promise.allSettled(
      [...this.entries].map(async ([id, entry]) => {
        if (owner && owner !== id) return;
        if (this.cleanupPending.has(id))
          throw new Error("Plugin session cleanup pending");
        if (!entry.runCompleted || !this.isAvailable(id, event.projectId))
          return;
        if (entry.calls.size >= 32)
          throw new Error("Plugin task limit reached");
        const cancellation = new AbortController();
        const call = { context: event, controller: cancellation };
        entry.calls.add(call);
        const signal = AbortSignal.any([
          entry.controller!.signal,
          cancellation.signal,
          AbortSignal.timeout(90_000),
          ...(sourceSignal ? [sourceSignal] : []),
        ]);
        const taskId = `${id}:observation:${++this.taskSequence}`;
        this.background.set(taskId, {
          signal,
          task: {
            id: taskId,
            owner: id,
            sessionId: event.sessionId,
            projectId: event.projectId,
            label: "Processing completed run",
            startedAt: Date.now(),
            stopping: false,
          },
        });
        this.changed({ owner: id, sessionId: event.sessionId });
        let generated = false;
        try {
          signal.throwIfAborted();
          await cancellable(
            entry.runCompleted(event, {
              signal,
              generate: async (instructions, onUsage) => {
                signal.throwIfAborted();
                if (
                  !this.isAvailable(id, event.projectId) ||
                  !entry.source.manifest.permissions.includes(
                    "pal.models.generate",
                  )
                )
                  throw new Error("Model capability unavailable");
                if (generated || instructions.length > 16000)
                  throw new Error("Observation model budget exceeded");
                generated = true;
                return generate(instructions, signal, onUsage);
              },
            }),
            signal,
          );
        } finally {
          cancellation.abort();
          entry.calls.delete(call);
          this.background.delete(taskId);
          this.changed({ owner: id, sessionId: event.sessionId });
        }
      }),
    );
    return results.some((result) => result.status === "rejected")
      ? "retry"
      : "done";
  }
  observationSchedule(
    items: readonly { projectId: string; queuedAt: number; checkAt?: number }[],
  ): void {
    for (const [id, entry] of this.entries) {
      if (!entry.observationSchedule) continue;
      try {
        entry.observationSchedule(
          items.filter((item) => this.isAvailable(id, item.projectId)),
        );
      } catch {
        /* UI feedback must not interrupt scheduling. */
      }
    }
  }
  private toolVersions(projectId?: string): Record<string, string> {
    return Object.fromEntries(
      this.tools
        .entries()
        .filter(
          (tool) =>
            tool.version &&
            this.tools.enabled(tool.contribution.definition.id) &&
            this.isAvailable(tool.ownerPluginId, projectId),
        )
        .map((tool) => [
          tool.contribution.definition.id,
          `${tool.ownerPluginId}@${tool.version}`,
        ]),
    );
  }

  context(
    entry: PluginRuntimeEntry,
  ): Partial<import("@modera/contracts").PluginContext> {
    const id = entry.source.manifest.id;
    const controller = entry.controller!;
    return {
      ...(entry.source.manifest.permissions.includes("pal.prompts.read")
        ? {
            promptDocuments: {
              inspect: async (request: {
                projectId?: string;
                signal: AbortSignal;
              }) => {
                if (
                  !this.isAvailable(id, request.projectId) ||
                  controller.signal.aborted
                )
                  throw new Error("Prompt inspection unavailable");
                if (!this.promptDocuments.preview)
                  throw new Error("Prompt inspection host unavailable");
                const signal = AbortSignal.any([
                  request.signal,
                  controller.signal,
                  AbortSignal.timeout(5000),
                ]);
                const result = await cancellable(
                  this.promptDocuments.preview({ ...request, signal }),
                  signal,
                );
                if (!this.isAvailable(id, request.projectId))
                  throw new Error("Prompt inspection unavailable");
                return result;
              },
            },
          }
        : {}),
      ...(this.requestObservation &&
      entry.source.manifest.permissions.includes("pal.runs.observe") &&
      entry.source.manifest.permissions.includes("pal.models.generate")
        ? {
            requestObservation: async (
              context: ToolContext,
              selection: import("@modera/contracts").ModelSelection,
            ) => {
              if (!this.isAvailable(id, context.projectId))
                throw new Error("Observation capability unavailable");
              context.signal.throwIfAborted();
              await this.requestObservation!(id, context, selection);
            },
          }
        : {}),
      ...(this.history &&
      entry.source.manifest.permissions.includes("pal.history.read")
        ? {
            history: {
              execute: async (
                command: import("@modera/contracts").HistoryCommand,
                context: ToolContext,
              ) => {
                if (!this.isAvailable(id, context.projectId))
                  throw new Error("History capability unavailable");
                if (
                  command.action === "material" &&
                  (!entry.source.manifest.permissions.includes(
                    "pal.storage.read",
                  ) ||
                    !this.history!.executeOwned)
                )
                  throw new Error("Material history capability unavailable");
                const cancellation = new AbortController();
                const call = { context, controller: cancellation };
                entry.calls.add(call);
                const signal = AbortSignal.any([
                  context.signal,
                  controller.signal,
                  cancellation.signal,
                  AbortSignal.timeout(10_000),
                ]);
                try {
                  signal.throwIfAborted();
                  const result = await cancellable(
                    command.action === "material"
                      ? this.history!.executeOwned!(id, command, {
                          ...context,
                          signal,
                        })
                      : this.history!.execute(command, { ...context, signal }),
                    signal,
                  );
                  signal.throwIfAborted();
                  if (!this.isAvailable(id, context.projectId))
                    throw new Error("History capability unavailable");
                  return result;
                } finally {
                  entry.calls.delete(call);
                }
              },
            },
          }
        : {}),
    };
  }
  activate(
    source: PluginRuntimeEntry,
    contributions: PluginContributions | void,
  ): void {
    const entry = source as Entry;
    const id = entry.source.manifest.id;
    const controller = entry.controller!;
    const declaredSkills = entry.source.manifest.skills ?? [];
    if (contributions?.toolHooks?.length) {
      if (!entry.source.manifest.contributions?.includes("toolHooks"))
        throw new Error("Undeclared contribution: toolHooks");
      if (
        contributions.toolHooks.some((hook) => hook.guard) &&
        !entry.source.manifest.permissions.includes("pal.tools.intercept")
      )
        throw new Error("Tool guards require tools.intercept");
      if (
        contributions.toolHooks.some((hook) => hook.result) &&
        !entry.source.manifest.permissions.includes("pal.runs.observe")
      )
        throw new Error("Tool result observation requires runs.observe");
      entry.disposers.push(
        this.tools.hooks.register(
          id,
          contributions.toolHooks,
          controller.signal,
          (projectId) => this.isAvailable(id, projectId),
        ),
      );
    }
    const activeSkills = contributions?.skills ?? [];
    if (
      declaredSkills.length !== activeSkills.length ||
      declaredSkills.some((declared) => {
        const matches = activeSkills.filter(
          (skill) => skill.id === declared.id,
        );
        if (matches.length !== 1) return true;
        const { read: _read, ...definition } = matches[0]!;
        return !isDeepStrictEqual(definition, declared);
      })
    )
      throw new Error("Activated skills differ from manifest declarations");
    if (contributions?.promptPolicy)
      entry.disposers.push(
        this.promptDocuments.registerPolicy(id, contributions.promptPolicy),
      );
    if (contributions?.promptEditor) {
      if (!entry.source.manifest.permissions.includes("pal.prompts.write"))
        throw new Error("Prompt editing requires prompts.write");
      entry.disposers.push(
        this.promptDocuments.registerEditor(id, contributions.promptEditor),
      );
    }
    if (contributions?.runChanges) {
      if (
        !entry.source.manifest.permissions.some(
          (p) => p === "pal.fs.read" || p === "pal.fs.read",
        )
      )
        throw new Error("Run changes require workspace.read");
      entry.disposers.push(
        this.runChanges.register(
          id,
          contributions.runChanges,
          controller.signal,
        ),
      );
    }
    for (const ui of contributions?.ui ?? []) {
      if (
        (ui.slot === "pal.tool.result" || ui.slot === "pal.tool.approval") &&
        (!ui.toolNames?.length ||
          !ui.toolNames.every((name) =>
            contributions?.tools?.some((tool) => tool.definition.id === name),
          ))
      )
        throw new Error("UI renderer must target plugin-owned tools");
    }
    if ((contributions?.tools?.length ?? 0) > 100)
      throw new Error("Too many plugin tools");
    for (const tool of contributions?.tools ?? [])
      if (
        !tool.definition.requiredPermissions.every((permission) =>
          entry.source.manifest.permissions.includes(permission),
        )
      )
        throw new Error("Undeclared tool permission");
    const declaredTools = entry.source.manifest.tools ?? [];
    const activeTools = contributions?.tools ?? [];
    if (
      declaredTools.length !== activeTools.length ||
      declaredTools.some((declared) => {
        const matches = activeTools.filter(
          (tool) => tool.definition.id === declared.id,
        );
        return (
          matches.length !== 1 ||
          !isDeepStrictEqual(matches[0]!.definition, declared)
        );
      })
    )
      throw new Error("Activated tools differ from manifest declarations");
    if (contributions?.runCompleted) {
      if (!entry.source.manifest.permissions.includes("pal.runs.observe"))
        throw new Error("Undeclared run observation permission");
      entry.runCompleted = contributions.runCompleted;
      entry.disposers.push(() => {
        delete entry.runCompleted;
      });
    }
    if (
      contributions?.observationSchedule &&
      entry.source.manifest.permissions.includes("pal.runs.observe")
    ) {
      entry.observationSchedule = contributions.observationSchedule;
      entry.disposers.push(() => {
        delete entry.observationSchedule;
      });
    }
    if (contributions?.validateSkillSource) {
      entry.validateSkillSource = contributions.validateSkillSource;
      entry.disposers.push(() => {
        delete entry.validateSkillSource;
      });
    }
    if (contributions?.sessionDeleted) {
      if (!entry.source.manifest.permissions.includes("pal.runs.observe"))
        throw new Error("Undeclared session lifecycle permission");
      entry.sessionDeleted = contributions.sessionDeleted;
      entry.disposers.push(() => {
        delete entry.sessionDeleted;
      });
    }
    for (const tool of contributions?.tools ?? []) {
      if (
        !/^[a-zA-Z0-9_]{1,64}$/.test(tool.definition.id) ||
        typeof tool.execute !== "function"
      )
        throw new Error("Invalid tool contribution");
      if (
        !tool.definition.requiredPermissions.every((permission) =>
          entry.source.manifest.permissions.includes(permission),
        )
      )
        throw new Error("Undeclared tool permission");
      const wrapped: ToolContribution = {
        ...(tool.observeInputDelta
          ? {
              observeInputDelta: (delta, context) => {
                if (
                  !this.isAvailable(id, context.projectId) ||
                  controller.signal.aborted
                )
                  return undefined;
                return tool.observeInputDelta!(delta, {
                  ...context,
                  signal: AbortSignal.any([context.signal, controller.signal]),
                });
              },
            }
          : {}),
        ...(tool.clearInputPreview
          ? {
              clearInputPreview: (context) => {
                if (!controller.signal.aborted)
                  tool.clearInputPreview!(context);
              },
            }
          : {}),
        ...(tool.hasWorkspaceEffects
          ? {
              hasWorkspaceEffects: (
                input: unknown,
                context: import("@modera/contracts").ToolContext,
              ) => {
                controller.signal.throwIfAborted();
                if (!this.isAvailable(id, context.projectId)) return true;
                return tool.hasWorkspaceEffects!(input, context);
              },
            }
          : {}),
        ...(tool.prepare
          ? {
              prepare: async (
                input: unknown,
                context: import("@modera/contracts").ToolContext,
              ) => {
                if (!this.isAvailable(id, context.projectId))
                  throw new Error("PLUGIN_DISABLED");
                const cancellation = new AbortController();
                const call = { context, controller: cancellation };
                entry.calls.add(call);
                const signal = AbortSignal.any([
                  context.signal,
                  controller.signal,
                  cancellation.signal,
                ]);
                try {
                  const prepared = await tool.prepare!(input, {
                    ...context,
                    signal,
                  });
                  if (signal.aborted) {
                    prepared.dispose?.();
                    signal.throwIfAborted();
                  }
                  return prepared;
                } finally {
                  entry.calls.delete(call);
                }
              },
            }
          : {}),
        definition: tool.definition,
        isAvailable: (context) =>
          this.isAvailable(id, context.projectId) &&
          (!tool.isAvailable || tool.isAvailable(context)),
        execute: async (input, context) => {
          if (!this.isAvailable(id, context.projectId))
            throw new Error("PLUGIN_DISABLED");
          const cancellation = new AbortController();
          const call = { context, controller: cancellation };
          entry.calls.add(call);
          const signal = AbortSignal.any([
            context.signal,
            controller.signal,
            cancellation.signal,
          ]);
          try {
            return await cancellable(
              tool.execute(input, { ...context, signal }),
              signal,
            );
          } finally {
            entry.calls.delete(call);
            this.changed({ owner: id, sessionId: context.sessionId });
          }
        },
      };
      entry.disposers.push(
        this.tools.register(
          id,
          {
            ...wrapped,
            execute: (input, context) =>
              wrapped.execute(input, {
                ...context,
                toolVersions: this.toolVersions(context.projectId),
              }),
          },
          entry.source.manifest.version,
        ),
      );
    }
    if (contributions?.contextProviders?.length) {
      if (
        contributions.contextProviders.length > 4 ||
        contributions.contextProviders.some(
          (item) => typeof item.provide !== "function",
        )
      )
        throw new Error("Invalid context contributions");
      entry.disposers.push(
        this.contextRegistry.register(
          id,
          contributions.contextProviders.map((provider) => ({
            provide: async (request) => {
              if (!this.isAvailable(id, request.projectId)) return [];
              const cancellation = new AbortController();
              const call = { context: request, controller: cancellation };
              entry.calls.add(call);
              const signal = AbortSignal.any([
                request.signal,
                controller.signal,
                cancellation.signal,
              ]);
              try {
                return await cancellable(
                  provider.provide({
                    ...request,
                    signal,
                    toolVersions: this.toolVersions(request.projectId),
                  }),
                  signal,
                );
              } finally {
                entry.calls.delete(call);
              }
            },
          })),
        ),
      );
    }
    if (entry.source.manifest.promptSections?.length)
      entry.disposers.push(
        this.promptSections.register(
          id,
          entry.source.manifest.promptSections,
          contributions?.promptSections ?? [],
        ),
      );
    for (const skill of contributions?.skills ?? [])
      entry.disposers.push(this.skills.register(id, skill));
  }
}
