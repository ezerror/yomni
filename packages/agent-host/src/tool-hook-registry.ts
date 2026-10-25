import type {
  ToolContext,
  ToolHookContribution,
  ToolHookRequest,
  ToolHookResult,
} from "@anypal/contracts";

export interface RegisteredToolHook {
  readonly owner: string;
  readonly hook: ToolHookContribution;
  readonly signal: AbortSignal;
  readonly available: (projectId?: string) => boolean;
}

/** Owned registrations are removed by activation rollback and plugin disposal. */
export class ToolHookRegistry {
  private readonly entries = new Map<string, RegisteredToolHook>();
  register(
    owner: string,
    hooks: readonly ToolHookContribution[],
    signal: AbortSignal,
    available: (projectId?: string) => boolean,
  ): () => void {
    const local = new Set<string>();
    if (hooks.length > 64) throw new Error("Too many tool hooks");
    for (const hook of hooks) {
      if (
        Object.keys(hook).some(
          (key) =>
            !["id", "order", "toolNames", "guard", "result"].includes(key),
        )
      )
        throw new Error("Unsupported tool hook field");
      if (
        !/^[a-zA-Z0-9._-]{1,100}$/.test(hook.id) ||
        local.has(hook.id) ||
        this.entries.has(`${owner}:${hook.id}`)
      )
        throw new Error("Invalid or duplicate tool hook ID");
      if (
        hook.order !== undefined &&
        (!Number.isSafeInteger(hook.order) || Math.abs(hook.order) > 10000)
      )
        throw new Error("Invalid tool hook order");
      if (
        hook.toolNames &&
        (!hook.toolNames.length ||
          hook.toolNames.some((name) => !/^[a-zA-Z0-9_]{1,64}$/.test(name)))
      )
        throw new Error("Invalid tool hook targets");
      if (
        ![hook.guard, hook.result].some(Boolean) ||
        [hook.guard, hook.result].some(
          (value) => value !== undefined && typeof value !== "function",
        )
      )
        throw new Error("Invalid tool hook callback");
      local.add(hook.id);
    }
    const registered = hooks.map((hook): RegisteredToolHook => {
      const entry: RegisteredToolHook = {
        owner,
        hook: Object.freeze({
          ...hook,
          ...(hook.toolNames
            ? { toolNames: Object.freeze([...hook.toolNames]) }
            : {}),
        }),
        signal,
        available: (projectId) =>
          this.entries.get(`${owner}:${entry.hook.id}`) === entry &&
          available(projectId),
      };
      return entry;
    });
    for (const entry of registered)
      this.entries.set(`${owner}:${entry.hook.id}`, entry);
    return () => {
      for (const entry of registered)
        if (this.entries.get(`${owner}:${entry.hook.id}`) === entry)
          this.entries.delete(`${owner}:${entry.hook.id}`);
    };
  }
  list(name: string, context: ToolContext): readonly RegisteredToolHook[] {
    return [...this.entries.values()]
      .filter(
        (entry) =>
          !entry.signal.aborted &&
          entry.available(context.projectId) &&
          (!entry.hook.toolNames || entry.hook.toolNames.includes(name)),
      )
      .sort(
        (a, b) =>
          (a.hook.order ?? 0) - (b.hook.order ?? 0) ||
          a.owner.localeCompare(b.owner) ||
          a.hook.id.localeCompare(b.hook.id),
      );
  }
}

export function toolHookRequest(
  entry: RegisteredToolHook,
  request: ToolHookRequest,
): ToolHookRequest {
  if (entry.signal.aborted || !entry.available(request.context.projectId))
    throw new Error("TOOL_HOOK_UNAVAILABLE");
  return {
    call: structuredClone(request.call),
    context: {
      ...request.context,
      signal: AbortSignal.any([
        request.context.signal,
        entry.signal,
        AbortSignal.timeout(60000),
      ]),
    },
  };
}

export async function observeToolResult(
  entries: readonly RegisteredToolHook[],
  result: ToolHookResult,
): Promise<void> {
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.hook.result) return;
      try {
        const request = toolHookRequest(entry, result);
        const signal = AbortSignal.any([
          request.context.signal,
          AbortSignal.timeout(30_000),
        ]);
        await hookAbortable(
          entry.hook.result({
            ...request,
            context: { ...request.context, signal },
            content: result.content,
          }),
          signal,
        );
      } catch {
        /* Observers cannot alter the final result. */
      }
    }),
  );
}

export async function hookAbortable<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) void operation.catch(() => {});
  signal.throwIfAborted();
  let listener!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    listener = () => reject(signal.reason);
    signal.addEventListener("abort", listener, { once: true });
  });
  try {
    return await Promise.race([operation, aborted]);
  } finally {
    signal.removeEventListener("abort", listener);
  }
}
