import { randomUUID } from "node:crypto";
import type {
  PluginContext,
  PluginContributions,
  PluginService,
  PluginServiceMethod,
  ServiceCallContext,
} from "@anypal/contracts/plugin";
import type {
  ToolContext,
  RunChangesCapture,
  RunChangesSummary,
} from "@anypal/contracts/agent";
import type { PromptSectionDeclaration } from "@anypal/contracts";
import {
  AGENT_SUPPORT_PERMISSIONS as permissions,
  AGENT_SUPPORT_PROVIDER_CONTRACTS as contracts,
  agentSupportProviderServiceId,
  type AgentSupportProviderKind,
  type AgentSupportContextRequest,
  type AgentSupportPromptRequest,
  type AgentSupportPromptHookRequest,
  type AgentSupportSessionCreated,
  type AgentSupportRunFinished,
  type AgentSupportChangesContext,
  type AgentSupportSessionDeleted,
  type AgentSupportObservation,
  type AgentSupportObservationGeneration,
  type AgentSupportSchedule,
  type AgentSupportWorkspaceContext,
  type AgentSupportWorkspaceEvent,
} from "@anypal/contracts/agent-support";
import { withPalOperationContext } from "./pal-binding";
import { runObservationGenerator } from "./run-execution";

const copy = <T>(value: T): T => structuredClone(value);
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Agent support requests must be data objects");
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value)
    throw new Error("Choose a current Agent support resource");
  return value;
}
function scoped<
  T extends { readonly projectId?: string; readonly sessionId: string },
>(value: unknown, context: ServiceCallContext): T {
  const data = object(value);
  if (
    (data.projectId ?? undefined) !== context.projectId ||
    data.sessionId !== context.sessionId
  )
    throw new Error("Agent support request does not match its calling scope");
  return copy(data) as T;
}
const scopeKey = (context: {
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly runId?: string;
}) => JSON.stringify([context.projectId, context.sessionId, context.runId]);

interface Capture {
  readonly capture: RunChangesCapture;
  readonly caller: string;
  readonly ownerSignal: AbortSignal;
  readonly key: string;
  readonly request: AgentSupportChangesContext;
  readonly signal: AbortSignal;
  readonly controller: AbortController;
  readonly detach: () => void;
  finished: boolean;
  disposed: boolean;
  finishing?: Promise<unknown>;
  disposal?: Promise<void>;
}

/** Convert local callbacks to ordinary, permission-checked data services. No registry crosses the boundary. */
export function agentSupportContributions(
  host: PluginContext,
  value: PluginContributions,
): PluginContributions {
  const {
    contextProviders,
    promptSections,
    promptPolicy,
    promptEditor,
    runHooks,
    runChanges,
    sessionDeleted,
    runCompleted,
    observationSchedule,
    composer,
    ...rest
  } = value;
  const services: Record<string, PluginService> = { ...rest.services };
  const captures = new Map<string, Capture>();
  const pending = new Set<Promise<unknown>>();
  const failures: unknown[] = [];
  const track = <T>(work: Promise<T>): Promise<T> => {
    pending.add(work);
    void work.finally(() => pending.delete(work)).catch(() => {});
    return work;
  };
  const assert = (context: ServiceCallContext) => {
    context.signal.throwIfAborted();
    host.lifetime.revokedSignal.throwIfAborted();
    if (context.finalization) context.finalization.assertActive();
    else {
      host.signal.throwIfAborted();
      if (!context.callerAuthority?.available())
        throw new Error("Calling plugin is no longer available");
    }
  };
  const invoke = <T>(
    context: ServiceCallContext,
    request: ToolContext,
    action: () => T,
  ): T => {
    assert(context);
    if (!host.withCallPolicy)
      throw new Error(
        "Update the plugin platform before using Agent support services",
      );
    return host.withCallPolicy(
      {
        ...(context.callerAuthority?.permissionBudget
          ? { permissionBudget: context.callerAuthority.permissionBudget }
          : {}),
        ...(context.callerAuthority?.readOnly ? { readOnly: true } : {}),
      },
      () => withPalOperationContext(host, request, action),
    );
  };
  const operation = (
    context: ServiceCallContext,
    request: {
      readonly sessionId: string;
      readonly runId: string;
      readonly projectId?: string;
      readonly workspacePath?: string;
    },
  ): ToolContext => ({ ...request, signal: context.signal });
  const add = (
    kind: AgentSupportProviderKind,
    methods: Readonly<Record<string, PluginServiceMethod>>,
  ) => {
    const id = agentSupportProviderServiceId(host.pluginId, kind);
    if (services[id])
      throw new Error("Agent support provider service is already declared");
    services[id] = { ...contracts[kind], methods };
  };
  const method = (
    permission: string,
    call: PluginServiceMethod["call"],
    timeoutMs = 0,
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    timeoutMs,
    call: (input, context) =>
      track(
        Promise.resolve().then(() => {
          assert(context);
          return call(input, context);
        }),
      ),
  });
  const manifest = host.catalog
    ?.list()
    .find((entry) => entry.manifest.id === host.pluginId)?.manifest;
  const declared = (kind: AgentSupportProviderKind) =>
    Object.values(manifest?.provides ?? {}).some(
      (offer) => offer.contract === contracts[kind].contract,
    );
  const declarations = manifest?.promptSections ?? [];
  if (contextProviders?.length || declared("context"))
    add("context", {
      collect: method(
        permissions.read,
        async (input, context) => {
          const request = scoped<AgentSupportContextRequest>(input, context);
          if (!Number.isFinite(request.maxChars)) return [];
          let remaining = Math.max(0, Math.floor(request.maxChars));
          const snippets: import("@anypal/contracts").ContextSnippet[] = [];
          for (const provider of contextProviders ?? []) {
            if (!remaining) break;
            let values: readonly Omit<
              import("@anypal/contracts").ContextSnippet,
              "owner"
            >[];
            try {
              values = await invoke(context, operation(context, request), () =>
                provider.provide({
                  ...request,
                  maxChars: remaining,
                  signal: context.signal,
                }),
              );
            } catch (error) {
              context.signal.throwIfAborted();
              console.warn(
                "Optional context source is unavailable",
                host.pluginId,
                error,
              );
              continue;
            }
            assert(context);
            for (const snippet of values) {
              if (!remaining) break;
              if (
                !snippet ||
                typeof snippet.id !== "string" ||
                typeof snippet.text !== "string" ||
                !snippet.text.trim()
              )
                continue;
              const body = snippet.text.slice(0, remaining);
              snippets.push({ ...snippet, owner: host.pluginId, text: body });
              remaining -= body.length;
            }
          }
          return copy(snippets);
        },
        0,
      ),
    });
  if (declarations.length || promptPolicy || declared("prompts")) {
    const handlers = new Map(
      promptSections?.map((section) => [section.id, section]),
    );
    if (
      handlers.size !== (promptSections?.length ?? 0) ||
      declarations.some(
        (section) => section.mode === "dynamic" && !handlers.has(section.id),
      ) ||
      [...handlers.keys()].some(
        (id) =>
          !declarations.some(
            (section) => section.id === id && section.mode === "dynamic",
          ),
      )
    )
      throw new Error("Prompt sections differ from their public declarations");
    if (
      promptPolicy &&
      (!promptPolicy.id ||
        typeof promptPolicy.text !== "string" ||
        !promptPolicy.text.trim())
    )
      throw new Error("Invalid prompt policy");
    add("prompts", {
      catalog: method(permissions.read, async () =>
        copy({
          declarations,
          ...(promptPolicy ? { policy: promptPolicy } : {}),
        }),
      ),
      provide: method(
        permissions.read,
        async (input, context) => {
          const data = object(input);
          const request = scoped<AgentSupportPromptRequest>(
            data.request,
            context,
          );
          const declaration = declarations.find(
            (section) => section.id === text(data.id),
          );
          if (!declaration) throw new Error("Choose a declared prompt section");
          return declaration.mode === "static"
            ? declaration.text
            : invoke(context, operation(context, request), () =>
                handlers
                  .get(declaration.id)!
                  .provide({ ...request, signal: context.signal }),
              );
        },
        0,
      ),
    });
  }
  if (promptEditor || declared("promptEditor"))
    add("promptEditor", {
      edits: method(
        permissions.intercept,
        async (input, context) => {
          const request = object(input);
          if ((request.projectId ?? undefined) !== context.projectId)
            throw new Error("Prompt editor scope mismatch");
          return invoke(
            context,
            {
              ...(context.projectId ? { projectId: context.projectId } : {}),
              sessionId: context.sessionId ?? "",
              runId: "",
              signal: context.signal,
            },
            () =>
              promptEditor?.edits({
                ...(context.projectId ? { projectId: context.projectId } : {}),
                signal: context.signal,
              }) ?? [],
          );
        },
        0,
      ),
    });
  const hooks = [...(runHooks ?? [])].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id),
  );
  if (
    new Set(hooks.map((hook) => hook.id)).size !== hooks.length ||
    hooks.some(
      (hook) =>
        !/^[a-zA-Z0-9._-]+$/.test(hook.id) ||
        (hook.order !== undefined && !Number.isSafeInteger(hook.order)),
    )
  )
    throw new Error("Invalid run hooks");
  if (hooks.some((hook) => hook.beforePrompt) || declared("hooks"))
    add("hooks", {
      catalog: method(permissions.intercept, async () =>
        hooks
          .filter((hook) => hook.beforePrompt)
          .map(({ id, order }) => ({
            id,
            ...(order === undefined ? {} : { order }),
          })),
      ),
      beforePrompt: method(
        permissions.intercept,
        async (input, context) => {
          const data = object(input);
          const hook = hooks.find((hook) => hook.id === text(data.id));
          if (!hook?.beforePrompt)
            throw new Error("Choose a current prompt hook");
          const request = scoped<AgentSupportPromptHookRequest>(
            data.request,
            context,
          );
          const decision = await invoke(
            context,
            operation(context, request),
            () => hook.beforePrompt!({ ...request, signal: context.signal }),
          );
          assert(context);
          if (
            decision !== undefined &&
            typeof decision !== "boolean" &&
            typeof decision !== "string"
          )
            throw new Error("Invalid prompt hook decision");
          return decision === false || typeof decision === "string"
            ? {
                allowed: false,
                reason:
                  typeof decision === "string" && decision.trim()
                    ? decision
                    : "The prompt was blocked. Review the active hook settings and retry.",
              }
            : { allowed: true };
        },
        0,
      ),
    });
  if (
    hooks.some((hook) => hook.sessionCreated || hook.runFinished) ||
    declared("lifecycle")
  ) {
    const deliver = (kind: "sessionCreated" | "runFinished") =>
      method(
        permissions.observe,
        async (input, context) => {
          const data = object(input);
          const hook = hooks.find((hook) => hook.id === text(data.id));
          const request = scoped<
            AgentSupportSessionCreated | AgentSupportRunFinished
          >(data.event, context);
          const callback = hook?.[kind];
          if (!callback) throw new Error("Choose a current lifecycle observer");
          await invoke(context, operation(context, request), () =>
            (
              callback as (
                event: typeof request & { signal: AbortSignal },
              ) => Promise<void>
            )({ ...request, signal: context.signal }),
          );
        },
        0,
      );
    add("lifecycle", {
      catalog: method(permissions.observe, async () =>
        hooks
          .filter((hook) => hook.sessionCreated || hook.runFinished)
          .map(({ id, order, sessionCreated, runFinished }) => ({
            id,
            ...(order === undefined ? {} : { order }),
            sessionCreated: !!sessionCreated,
            runFinished: !!runFinished,
          })),
      ),
      sessionCreated: deliver("sessionCreated"),
      runFinished: deliver("runFinished"),
    });
  }
  const disposeCapture = (id: string, entry: Capture): Promise<void> => {
    if (entry.disposal) return entry.disposal;
    entry.disposed = true;
    entry.detach();
    entry.controller.abort(new Error("Run changes capture released"));
    captures.delete(id);
    return (entry.disposal = track(
      Promise.resolve().then(async () => {
        await entry.finishing?.catch(() => {});
        await entry.capture.dispose?.();
      }),
    ));
  };
  const captureFor = (input: unknown, context: ServiceCallContext) => {
    const id = text(object(input).id);
    const entry = captures.get(id);
    if (
      !entry ||
      entry.disposed ||
      entry.caller !== context.caller ||
      entry.ownerSignal !== context.ownerSignal ||
      entry.request.projectId !== context.projectId ||
      entry.request.sessionId !== context.sessionId
    )
      throw new Error(
        "Run changes capture is unavailable for this caller and scope",
      );
    entry.signal.throwIfAborted();
    return { id, entry };
  };
  if (runChanges || declared("changes"))
    add("changes", {
      begin: method(
        permissions.manage,
        async (input, context) => {
          const request = scoped<AgentSupportChangesContext>(input, context);
          if (!runChanges) return {};
          if (!context.ownerSignal)
            throw new Error("Run changes require a calling plugin activation");
          const controller = new AbortController();
          const signal = AbortSignal.any([
            host.lifetime.revokedSignal,
            context.ownerSignal,
            controller.signal,
          ]);
          const bound = {
            ...request,
            signal: context.signal,
            lifetimeSignal: signal,
            ...(host.command
              ? { command: host.command(operation(context, request)) }
              : {}),
          };
          const capture = await invoke(
            context,
            operation(context, request),
            () => runChanges.begin(bound),
          );
          if (!capture) return {};
          let accepted = false;
          try {
            assert(context);
            signal.throwIfAborted();
            const id = randomUUID();
            const dispose = () => {
              void disposeCapture(id, entry).catch((error) =>
                failures.push(error),
              );
            };
            const entry: Capture = {
              capture,
              caller: context.caller,
              ownerSignal: context.ownerSignal,
              key: scopeKey(request),
              request,
              signal,
              controller,
              finished: false,
              disposed: false,
              detach: () => signal.removeEventListener("abort", dispose),
            };
            captures.set(id, entry);
            signal.addEventListener("abort", dispose, { once: true });
            signal.throwIfAborted();
            accepted = true;
            return { id };
          } finally {
            if (!accepted) {
              controller.abort();
              await capture.dispose?.();
            }
          }
        },
        0,
      ),
      finish: method(
        permissions.manage,
        async (input, context) => {
          const { entry } = captureFor(input, context);
          if (entry.finished) return undefined;
          entry.finished = true;
          const request = {
            ...entry.request,
            signal: AbortSignal.any([context.signal, entry.signal]),
          };
          const work = Promise.resolve().then(() =>
            invoke(context, request, () =>
              entry.capture.finish(
                request.signal,
                context.finalization ? undefined : host.command?.(request),
              ),
            ),
          );
          entry.finishing = work;
          const result = await work;
          assert(context);
          entry.signal.throwIfAborted();
          return result ? copy(result) : undefined;
        },
        0,
      ),
      dispose: method(permissions.manage, async (input, context) => {
        const { id, entry } = captureFor(input, context);
        await disposeCapture(id, entry);
      }),
    });
  if (sessionDeleted || declared("cleanups"))
    add("cleanups", {
      deliver: method(
        permissions.manage,
        async (input, context) => {
          const event = scoped<AgentSupportSessionDeleted>(input, context);
          if (typeof event.forgetDerivedData !== "boolean")
            throw new Error("Choose a valid conversation cleanup");
          await invoke(
            context,
            { ...event, runId: "", signal: context.signal },
            () => sessionDeleted?.(event, context.signal),
          );
        },
        0,
      ),
    });
  if (runCompleted || observationSchedule || declared("observations"))
    add("observations", {
      catalog: method(permissions.observe, async () => ({
        completed: !!runCompleted,
        schedule: !!observationSchedule,
      })),
      deliver: method(
        permissions.observe,
        async (input, context) => {
          if (!runCompleted) return;
          const data = object(input);
          const event = scoped<AgentSupportObservation>(data.event, context);
          const generation = object(
            data.generation,
          ) as unknown as AgentSupportObservationGeneration;
          await invoke(context, { ...event, signal: context.signal }, () =>
            runCompleted(event, {
              signal: context.signal,
              generate: async (instructions, onUsage) => {
                if (
                  !host.selectService ||
                  typeof generation.token !== "string" ||
                  !generation.binding ||
                  typeof generation.binding.provider !== "string" ||
                  typeof generation.binding.service !== "string"
                )
                  throw new Error(
                    "Connect the execution provider before generating an observation",
                  );
                const handle = await host.selectService(
                  "observationGeneration",
                  generation.binding,
                  context,
                );
                return runObservationGenerator(
                  handle,
                  generation.token,
                  context,
                )(instructions, context.signal, onUsage);
              },
            }),
          );
        },
        0,
      ),
      schedule: method(permissions.observe, async (input, context) => {
        const items = object(input).items;
        if (!Array.isArray(items))
          throw new Error("Choose valid observation schedules");
        await invoke(
          context,
          { sessionId: "", runId: "", signal: context.signal },
          () =>
            observationSchedule?.(
              copy(items) as readonly AgentSupportSchedule[],
            ),
        );
      }),
    });
  const workspace = composer?.filter(
    (contribution) => contribution.workspacePreparation,
  );
  if (workspace?.length || declared("workspace")) {
    const prepare = async (
      input: unknown,
      context: ServiceCallContext,
      report: (update: { label: string; detail?: string }) => Promise<void>,
    ) => {
      const data = object(input);
      const item = workspace?.find((item) => item.id === text(data.id));
      if (!item?.workspacePreparation)
        throw new Error("Choose a current workspace preparation");
      const request = scoped<AgentSupportWorkspaceContext>(
        data.request,
        context,
      );
      return invoke(context, operation(context, request), () =>
        item.workspacePreparation!.prepare(operation(context, request), report),
      );
    };
    add("workspace", {
      plan: method(permissions.manage, async (input, context) => {
        const request = scoped<AgentSupportWorkspaceContext>(input, context);
        for (const item of workspace ?? []) {
          const plan = await invoke(context, operation(context, request), () =>
            item.workspacePreparation!.plan(operation(context, request)),
          );
          if (plan) return copy({ id: item.id, ...plan });
        }
      }),
      prepare: {
        ...method(
          permissions.manage,
          (input, context) => prepare(input, context, async () => {}),
          0,
        ),
        async *stream(
          input,
          context,
        ): AsyncIterable<AgentSupportWorkspaceEvent> {
          const controller = new AbortController();
          const signal = AbortSignal.any([context.signal, controller.signal]);
          const bound = { ...context, signal };
          let pendingEvent: AgentSupportWorkspaceEvent | undefined;
          let wake: (() => void) | undefined;
          let consumed: (() => void) | undefined;
          let done = false;
          let failure: unknown;
          const work = track(
            Promise.resolve()
              .then(() =>
                prepare(input, bound, async (update) => {
                  signal.throwIfAborted();
                  const receipt = new Promise<void>((resolve) => {
                    consumed = resolve;
                  });
                  pendingEvent = { type: "progress", ...copy(update) };
                  wake?.();
                  await receipt;
                  signal.throwIfAborted();
                }),
              )
              .then(
                (result) => {
                  pendingEvent = { type: "result", ...copy(result) };
                },
                (error) => {
                  failure = error;
                },
              )
              .finally(() => {
                done = true;
                wake?.();
              }),
          );
          try {
            while (!done || pendingEvent) {
              if (pendingEvent) {
                const event = pendingEvent;
                pendingEvent = undefined;
                yield event;
                consumed?.();
                consumed = undefined;
              } else
                await new Promise<void>((resolve) => {
                  wake = resolve;
                });
            }
            if (failure !== undefined) throw failure;
          } finally {
            controller.abort();
            consumed?.();
            await work;
          }
        },
      },
    });
  }
  if (captures.size || runChanges) {
    host.lifetime.finalize(async () => {
      while (pending.size) await Promise.allSettled([...pending]);
    });
    host.lifetime.defer(async () => {
      await Promise.allSettled(
        [...captures].map(([id, entry]) => disposeCapture(id, entry)),
      );
      while (pending.size) await Promise.allSettled([...pending]);
      if (failures.length)
        throw new AggregateError(
          failures,
          "Run change resources did not close cleanly",
        );
    });
  }
  const remainingComposer = composer?.flatMap(
    ({ workspacePreparation, ...item }) =>
      workspacePreparation &&
      !item.execute &&
      !item.submit &&
      !item.search &&
      !item.resolve &&
      !item.configurationUiId
        ? []
        : [item],
  );
  return {
    ...rest,
    ...(remainingComposer?.length ? { composer: remainingComposer } : {}),
    ...(Object.keys(services).length ? { services } : {}),
  };
}

export type AgentSupportPromptCatalog = {
  readonly declarations: readonly PromptSectionDeclaration[];
  readonly policy?: { readonly id: string; readonly text: string };
};
export type AgentSupportChangeResult = Omit<
  RunChangesSummary,
  "owner" | "runId"
>;
