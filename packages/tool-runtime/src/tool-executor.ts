import Ajv from "ajv";
import Ajv2019 from "ajv/dist/2019.js";
import Ajv2020 from "ajv/dist/2020.js";
import type {
  AgentToolExecutor,
  PluginPermission,
  ToolCall,
  ToolContext,
  ToolContribution,
} from "@yomni/contracts";
import { ToolRegistry, type RegisteredTool } from "./tool-registry";
import { ToolResultStore, resultReadDefinition } from "./tool-result-store";
import {
  RetainedToolFiles,
  type ToolResultDirectory,
} from "./retained-tool-files";
import {
  hookAbortable,
  observeToolResult,
  toolHookRequest,
} from "./tool-hook-registry";

export type ToolApproval = (
  call: ToolCall,
  context: ToolContext,
  approvalVersion?: string,
  restartSafeApproval?: string,
) => Promise<boolean>;

/** Provider-neutral execution boundary. Never trusts model arguments or tool annotations. */
export class ToolExecutor implements AgentToolExecutor {
  private readonly results = new ToolResultStore();
  private readonly retained?: RetainedToolFiles;
  private readonly declined = new Map<string, Set<string>>();
  private runKey(context: ToolContext) {
    return JSON.stringify([context.sessionId, context.runId]);
  }
  private refusalKey(name: string) {
    const tool = this.registry.get(name);
    return tool?.contribution.definition.approvalGroup
      ? JSON.stringify([
          tool.ownerPluginId,
          tool.contribution.definition.approvalGroup,
        ])
      : name;
  }
  private wasDeclined(name: string, context: ToolContext) {
    return (
      this.declined.get(this.runKey(context))?.has(this.refusalKey(name)) ??
      false
    );
  }
  private decline(name: string, context: ToolContext) {
    const key = this.runKey(context);
    const names = this.declined.get(key) ?? new Set<string>();
    names.add(this.refusalKey(name));
    this.declined.set(key, names);
    if (this.declined.size > 64)
      this.declined.delete(this.declined.keys().next().value!);
  }
  private readonly completed = new Map<
    string,
    {
      call: ToolCall;
      content: string;
      at: number;
      toolProvenance?: NonNullable<
        import("@yomni/contracts").ChatMessage["toolProvenance"]
      >;
      attachments?: readonly import("@yomni/contracts").Attachment[];
      images?: readonly import("@yomni/contracts").ToolImage[];
    }
  >();
  completedCall(sessionId: string, callId: string) {
    const item = this.completed.get(JSON.stringify([sessionId, callId]));
    return item && Date.now() - item.at < 30 * 60_000 ? item : undefined;
  }
  private readonly active = new Map<string, ToolCall>();
  private readonly inputPreviews = new Map<
    string,
    { call: ToolCall; at: number }
  >();
  activeCall(sessionId: string, callId: string): ToolCall | undefined {
    return this.active.get(JSON.stringify([sessionId, callId]));
  }
  previewCall(sessionId: string, callId: string): ToolCall | undefined {
    const entry = this.inputPreviews.get(JSON.stringify([sessionId, callId]));
    return entry && Date.now() - entry.at < 10 * 60_000
      ? entry.call
      : undefined;
  }
  ownsActiveCall(owner: string, context: ToolContext): boolean {
    const call =
      context.toolCallId &&
      this.activeCall(context.sessionId, context.toolCallId);
    return !!call && this.registry.get(call.name)?.ownerPluginId === owner;
  }
  ownsTool(owner: string, id: string, context?: ToolContext): boolean {
    if (context)
      return this.registry.withContext(context, () => this.ownsTool(owner, id));
    return this.registry.get(id)?.ownerPluginId === owner;
  }
  /** Conservative metadata evaluation for optional workspace snapshots, independent of grants. */
  hasWorkspaceEffects(
    id: string,
    input: unknown,
    context: ToolContext,
  ): boolean | undefined {
    return this.registry.withContext(context, () => {
      const registered = this.availableInContext(context).find(
        (entry) => entry.contribution.definition.id === id,
      );
      if (!registered) return true;
      const tool = registered.contribution;
      if (tool.definition.workspaceEffects === "none") return false;
      if (tool.definition.workspaceEffects !== "input") return undefined;
      try {
        context.signal.throwIfAborted();
        const result: unknown = tool.hasWorkspaceEffects?.(
          structuredClone(input),
          Object.freeze({ ...context }),
        );
        if (result && typeof result === "object" && "then" in result)
          void Promise.resolve(result).catch(() => {});
        return result !== false;
      } catch {
        return true;
      }
    });
  }
  private readonly validator = new Ajv({
    strict: false,
    allErrors: false,
    validateFormats: false,
  });
  private validator2019?: Ajv2019;
  private validator2020?: Ajv2020;
  // Draft 2020-12 changes tuple semantics and cannot share a compiler with older drafts.
  private inputValidator(
    schema: ToolContribution["definition"]["inputSchema"],
  ) {
    const dialect =
      typeof schema.$schema === "string"
        ? schema.$schema.replace(/#$/, "")
        : "";
    const options = { strict: false, allErrors: false, validateFormats: false };
    if (dialect === "https://json-schema.org/draft/2020-12/schema")
      return (this.validator2020 ??= new Ajv2020(options));
    if (dialect === "https://json-schema.org/draft/2019-09/schema")
      return (this.validator2019 ??= new Ajv2019(options));
    return this.validator;
  }
  private readonly schemas = new WeakMap<
    ToolContribution,
    ReturnType<Ajv["compile"]>
  >();
  constructor(
    private readonly registry: ToolRegistry,
    private readonly approve: ToolApproval,
    private readonly grants:
      | ReadonlySet<PluginPermission>
      | ((
          definition: ToolContribution["definition"],
          context?: ToolContext,
        ) => boolean) = new Set(["yomni.network.fetch"]),
    private readonly verifyRetainedResult?: (
      source: RegisteredTool,
      originalInput: unknown,
      next: ToolContext,
    ) => Promise<boolean>,
    retainedDirectory?: ToolResultDirectory,
    private readonly mayAttachUserFiles?: (source: RegisteredTool) => boolean,
  ) {
    if (retainedDirectory)
      this.retained = new RetainedToolFiles(retainedDirectory);
  }
  async loadResultReferences() {
    await this.retained?.initialize();
  }

  private async restoreResult(input: unknown, context: ToolContext) {
    const ref = (input as { resultRef?: unknown } | null)?.resultRef;
    if (!this.retained || typeof ref !== "string" || this.results.knows(ref))
      return;
    const saved = await this.retained.load(ref);
    if (
      !saved ||
      saved.sessionId !== context.sessionId ||
      saved.projectId !== context.projectId
    )
      return;
    const available = (tool: RegisteredTool, scope: ToolContext) =>
      this.registry.get(saved.name) === tool &&
      tool.ownerPluginId === saved.owner &&
      !this.wasDeclined(saved.name, scope) &&
      this.availableInContext(scope).includes(tool);
    const declared = this.registry.get(saved.name);
    if (!declared || !available(declared, context)) return;
    const tool = await this.registry.resolve(saved.name, context);
    if (
      !tool ||
      this.retained.options.revision(tool) !== saved.revision ||
      !available(tool, context)
    )
      return;
    if (this.results.knows(ref)) return;
    this.results.put(
      saved.text,
      context,
      (next) => available(tool, next),
      async (next) =>
        this.verifyRetainedResult
          ? this.verifyRetainedResult(tool, saved.input, next)
          : (tool.contribution.isResultAvailable?.(saved.input, next) ?? true),
      ref,
    );
  }
  private permitted(
    definition: ToolContribution["definition"],
    context?: ToolContext,
  ): boolean {
    const grants = this.grants;
    return typeof grants === "function"
      ? grants(definition, context)
      : definition.requiredPermissions.every((permission) =>
          grants.has(permission),
        );
  }

  definitions(context?: ToolContext) {
    return context
      ? this.registry.withContext(context, () =>
          this.definitionsInContext(context),
        )
      : this.definitionsInContext();
  }
  private definitionsInContext(context?: ToolContext) {
    const definitions = this.available(context).map((item) => ({
      ...(context && item.contribution.definitionForContext
        ? item.contribution.definitionForContext(context)
        : item.contribution.definition),
      loadingMode: this.registry.loadingMode(
        item.contribution.definition.id,
        context,
      ),
    }));
    return context && (this.results.has(context) || this.retained?.available)
      ? [...definitions, resultReadDefinition]
      : definitions;
  }

  private available(context?: ToolContext) {
    if (context)
      return this.registry.withContext(context, () =>
        this.availableInContext(context),
      );
    return this.availableInContext(context);
  }
  private availableInContext(context?: ToolContext) {
    return this.registry
      .listAvailable(
        typeof this.grants === "function"
          ? (definition) => this.permitted(definition, context)
          : this.grants,
      )
      .filter(
        ({ contribution }) =>
          this.permitted(contribution.definition, context) &&
          (!context ||
            !this.wasDeclined(contribution.definition.id, context)) &&
          (!contribution.isAvailable ||
            (context && contribution.isAvailable(context))),
      );
  }

  title(name: string): string {
    if (name === resultReadDefinition.id) return resultReadDefinition.title;
    return (
      this.registry
        .entries()
        .find(
          (entry) =>
            entry.contribution.definition.id ===
            (this.registry.resolveName(name) ?? name),
        )?.contribution.definition.title ?? name
    );
  }

  async observeToolInput(
    call: { id: string; name: string; delta: string; reset?: boolean },
    context: ToolContext,
  ) {
    const tool = this.registry.get(
      this.registry.resolveName(call.name) ?? call.name,
    );
    if (!tool) return undefined;
    try {
      if (call.reset) {
        this.inputPreviews.delete(JSON.stringify([context.sessionId, call.id]));
        tool.contribution.clearInputPreview?.({
          ...context,
          toolCallId: call.id,
        });
        return undefined;
      }
      if (!tool.contribution.observeInputDelta) return undefined;
      const preview = await tool.contribution.observeInputDelta(call.delta, {
        ...context,
        toolCallId: call.id,
      });
      let bounded = preview;
      if (preview?.data) {
        try {
          if (JSON.stringify(preview.data).length > 100_000) {
            const { data: _data, ...rest } = preview;
            bounded = rest;
          }
        } catch {
          const { data: _data, ...rest } = preview;
          bounded = rest;
        }
      }
      if (bounded && Object.keys(bounded).length > 0) {
        const key = JSON.stringify([context.sessionId, call.id]);
        this.inputPreviews.set(key, {
          call: {
            id: call.id,
            name: tool.contribution.definition.id,
            input: { __streamingPreview: bounded },
          },
          at: Date.now(),
        });
        if (this.inputPreviews.size > 128)
          this.inputPreviews.delete(this.inputPreviews.keys().next().value!);
      }
      return bounded;
    } catch {
      // Presentation cannot interrupt model generation or tool execution.
      return undefined;
    }
  }

  async execute(
    call: ToolCall,
    context: ToolContext,
    maxResultBytes?: number,
    maxResultTokens?: number,
  ): Promise<string> {
    this.inputPreviews.delete(JSON.stringify([context.sessionId, call.id]));
    // Bind the authoritative call identity before commands read the async context.
    context = { ...context, toolCallId: call.id };
    return this.registry.withContext(context, () =>
      this.executeInContext(call, context, maxResultBytes, maxResultTokens),
    );
  }
  private async executeInContext(
    call: ToolCall,
    context: ToolContext,
    maxResultBytes?: number,
    maxResultTokens?: number,
  ): Promise<string> {
    call = { ...call, name: this.registry.resolveName(call.name) ?? call.name };
    const key = JSON.stringify([context.sessionId, call.id]);
    let hooks = this.registry.hooks.list(call.name, context);
    let attachments: import("@yomni/contracts").Attachment[] | undefined;
    let images: import("@yomni/contracts").ToolImage[] | undefined;
    let toolProvenance: import("@yomni/contracts").ChatMessage["toolProvenance"];
    const finish = async (content: string) => {
      this.completed.set(key, {
        call,
        content,
        at: Date.now(),
        ...(images ? { images } : {}),
        ...(attachments ? { attachments } : {}),
        ...(toolProvenance ? { toolProvenance } : {}),
      });
      if (this.completed.size > 128)
        this.completed.delete(this.completed.keys().next().value!);
      await observeToolResult(hooks, {
        call,
        context,
        content,
      });
      return content;
    };
    let prepared:
      | Awaited<ReturnType<NonNullable<ToolContribution["prepare"]>>>
      | undefined;
    try {
      context.signal.throwIfAborted();
      if (call.name === resultReadDefinition.id) {
        await this.restoreResult(call.input, context);
        return finish(
          JSON.stringify(
            await this.results.read(
              call.input,
              context,
              maxResultBytes,
              maxResultTokens,
            ),
          ),
        );
      }
      if (this.wasDeclined(call.name, context))
        return finish(
          JSON.stringify({
            error: "PERMISSION_DENIED",
            reason: "user_rejected",
            retryable: false,
            message:
              "The user explicitly declined this tool in this run. Do not retry, rephrase the request, or use another tool to bypass that refusal. Continue without this action or explain the limitation.",
          }),
        );
      const selected = this.registry.get(call.name);
      let tool = selected?.contribution;
      if (!tool) {
        const registered = this.registry
          .entries()
          .some((item) => item.contribution.definition.id === call.name);
        throw new Error(
          registered
            ? `TOOL_UNAVAILABLE: ${call.name} is disabled in tool settings`
            : `TOOL_UNAVAILABLE: unknown or ambiguous tool name ${call.name}; use an exact name from the currently supplied tool definitions`,
        );
      }
      if (tool.isAvailable && !tool.isAvailable(context))
        throw new Error(
          `TOOL_UNAVAILABLE: ${call.name} is not active in this project or its dependency is unavailable`,
        );
      if (!this.permitted(tool.definition, context))
        throw new Error(
          `TOOL_UNAVAILABLE: ${call.name} requires a capability not granted by the host`,
        );
      let validate = this.schemas.get(tool);
      if (!validate) {
        validate = this.inputValidator(tool.definition.inputSchema).compile(
          tool.definition.inputSchema,
        );
        this.schemas.set(tool, validate);
      }
      if (!validate(call.input))
        throw new Error(
          "INVALID_ARGUMENTS: " + this.validator.errorsText(validate.errors),
        );
      const interaction = tool.definition.executionKind === "interaction";
      if (interaction && tool.definition.requiredPermissions.length)
        throw new Error(
          "Interaction tools cannot declare operation permissions",
        );
      if (selected?.activate) {
        const implementation = await abortable(
          this.registry.resolve(call.name, context),
          context.signal,
        );
        context.signal.throwIfAborted();
        if (!implementation)
          throw new Error("TOOL_CHANGED: retry with current tools");
        tool = implementation.contribution;
        if (tool.isAvailable && !tool.isAvailable(context))
          throw new Error(
            `TOOL_UNAVAILABLE: ${call.name} is not active in this project or its dependency is unavailable`,
          );
        if (!this.permitted(tool.definition, context))
          throw new Error(
            `TOOL_UNAVAILABLE: ${call.name} requires a capability not granted by the host`,
          );
      }
      // Demand may have installed guards contributed by this plugin or its providers.
      hooks = this.registry.hooks.list(call.name, context);
      if (tool.prepare) {
        const signal = AbortSignal.any([
          context.signal,
          AbortSignal.timeout(60_000),
        ]);
        prepared = await abortable(
          tool.prepare(call.input, { ...context, signal }).then((value) => {
            if (signal.aborted) {
              value.dispose?.();
              signal.throwIfAborted();
            }
            return value;
          }),
          signal,
        );
      }
      context.signal.throwIfAborted();
      const executionCall = {
        ...call,
        input: prepared ? prepared.input : call.input,
      };
      for (const entry of hooks) {
        if (!entry.hook.guard) continue;
        const request = toolHookRequest(entry, {
          call: executionCall,
          context,
        });
        const decision = await hookAbortable(
          entry.hook.guard(request),
          request.context.signal,
        );
        request.context.signal.throwIfAborted();
        toolHookRequest(entry, { call: executionCall, context });
        if (
          decision !== undefined &&
          typeof decision !== "boolean" &&
          typeof decision !== "string"
        )
          throw new Error("INVALID_TOOL_GUARD_DECISION");
        if (decision === false || typeof decision === "string")
          throw new Error(
            `TOOL_POLICY_DENIED: ${entry.owner}/${entry.hook.id}${typeof decision === "string" ? `: ${decision}` : ""}`,
          );
      }
      if (
        !interaction &&
        !(await this.approve(
          { ...call, approvalPreview: prepared?.preview },
          prepared?.approvalSignal ? {
            ...context,
            signal: AbortSignal.any([context.signal, prepared.approvalSignal]),
          } : context,
          ...(prepared && (prepared.approvalVersion !== undefined ||
            prepared.restartSafeApproval !== undefined)
            ? [prepared.approvalVersion, prepared.restartSafeApproval] as const
            : []),
        ))
      ) {
        context.signal.throwIfAborted();
        prepared?.approvalSignal?.throwIfAborted();
        this.decline(call.name, context);
        return finish(
          JSON.stringify({
            error: "PERMISSION_DENIED",
            reason: "user_rejected",
            retryable: false,
            message:
              "The user explicitly declined this action. Do not retry, rephrase the request, or use another tool to bypass that refusal. Continue without this action or explain the limitation.",
          }),
        );
      }
      context.signal.throwIfAborted();
      prepared?.approvalSignal?.throwIfAborted();
      // Another concurrent approval in this group may have been declined while we waited.
      if (this.wasDeclined(call.name, context))
        return finish(
          JSON.stringify({
            error: "PERMISSION_DENIED",
            reason: "user_rejected",
            retryable: false,
            message:
              "The user declined this group of actions in this run. Continue without this action.",
          }),
        );
      if (
        this.registry.get(call.name)?.contribution !== tool ||
        (tool.isAvailable && !tool.isAvailable(context))
      )
        throw new Error("TOOL_CHANGED: retry with current tools");
      for (const entry of hooks) {
        if (entry.hook.guard)
          toolHookRequest(entry, { call: executionCall, context });
      }
      const budget = prepared?.executionTimeoutMs ?? 60_000;
      if (!Number.isSafeInteger(budget) || budget < 100 || budget > 1_805_000)
        throw new Error("INVALID_EXECUTION_BUDGET");
      const signal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(budget),
      ]);
      this.active.set(key, call);
      const registered = this.registry.get(call.name);
      if (registered?.version)
        toolProvenance = {
          tool: call.name,
          owner: registered.ownerPluginId,
          version: registered.version,
        };
      const result = await abortable(
        tool.execute(prepared ? prepared.input : call.input, {
          ...context,
          signal,
        }),
        signal,
      );
      let output = result;
      if (result && typeof result === "object" && "images" in result) {
        const candidate = result.images;
        const imageLimit =
          call.name === "image_generate" &&
          this.registry.get(call.name)?.ownerPluginId === "yomni.imagegen"
            ? 35_000_000
            : 1_000_000;
        if (
          !Array.isArray(candidate) ||
          candidate.length > 1 ||
          candidate.some(
            (image) =>
              !image ||
              !["image/jpeg", "image/png"].includes(image.mimeType) ||
              typeof image.data !== "string" ||
              image.data.length > imageLimit ||
              !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data),
          )
        )
          throw new Error("INVALID_TOOL_IMAGES");
        images = candidate;
        const { images: _images, ...metadata } = result;
        output = metadata;
      }
      const source = this.registry.get(call.name);
      if (output && typeof output === "object" && "userAttachments" in output &&
          source?.contribution.definition.executionKind === "interaction") {
        const { userAttachments, ...metadata } = output;
        if (registered !== source || !this.mayAttachUserFiles?.(source) ||
            !Array.isArray(userAttachments) || userAttachments.some(file =>
              !file || typeof file.id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(file.id) ||
              typeof file.name !== "string" || !file.name || typeof file.mimeType !== "string" ||
              !Number.isSafeInteger(file.size) || file.size < 0))
          throw new Error("Invalid user-selected tool attachments");
        attachments = userAttachments.map(({id, name, mimeType, size}) => ({id, name, mimeType, size}));
        output = metadata;
      }
      let retained: { ref: string; text: string } | undefined;
      let content = this.results.format(
        output,
        context,
        (next) =>
          !!source &&
          this.registry.get(call.name) === source &&
          !this.wasDeclined(call.name, next) &&
          this.permitted(source.contribution.definition, next) &&
          (!source.contribution.isAvailable ||
            source.contribution.isAvailable(next)) &&
          (!!this.verifyRetainedResult ||
            !source.contribution.isResultAvailable ||
            source.contribution.isResultAvailable(call.input, next)),
        maxResultBytes,
        tool.resultFormat,
        maxResultTokens,
        source && this.verifyRetainedResult
          ? (next) => this.verifyRetainedResult!(source, call.input, next)
          : undefined,
        (ref, text) => {
          retained = { ref, text };
        },
      );
      if (retained && this.retained && source) {
        const revision = this.retained.options.revision(source);
        if (revision !== undefined) {
          try {
            await this.retained.save(retained.ref, {
              sessionId: context.sessionId,
              ...(context.projectId !== undefined
                ? { projectId: context.projectId }
                : {}),
              name: call.name,
              input: call.input,
              owner: source.ownerPluginId,
              revision,
              text: retained.text,
            });
          } catch {
            // The operation already completed. Preserve its output and the live reference.
            content = JSON.stringify({
              ...JSON.parse(content),
              retention: "Available until the application closes.",
            });
          }
        }
      }
      return finish(content);
    } catch (error) {
      attachments = undefined;
      return finish(
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      try {
        this.registry.get(call.name)?.contribution.clearInputPreview?.(context);
      } catch {
        // Preview cleanup cannot alter the tool result.
      }
      this.active.delete(key);
      prepared?.dispose?.();
    }
  }
}

async function abortable<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  let listener: () => void = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    listener = () => reject(signal.reason);
    signal.addEventListener("abort", listener, { once: true });
  });
  try {
    return await Promise.race([operation, cancelled]);
  } finally {
    signal.removeEventListener("abort", listener);
  }
}
