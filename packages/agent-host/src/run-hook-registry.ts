import type {
  PromptHookRequest,
  RunFinishedHookEvent,
  RunHookContribution,
  SessionCreatedHookEvent,
} from "@anypal/contracts";
import { hookAbortable } from "./tool-hook-registry";

interface RegisteredRunHook {
  readonly owner: string;
  readonly hook: RunHookContribution;
  readonly signal: AbortSignal;
  readonly available: (projectId: string) => boolean;
}

export class RunHookDeniedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "RunHookDeniedError";
  }
}

/** Owned registrations follow plugin activation and project availability. */
export class RunHookRegistry {
  private readonly entries = new Map<string, RegisteredRunHook>();

  register(
    owner: string,
    hooks: readonly RunHookContribution[],
    signal: AbortSignal,
    available: (projectId: string) => boolean,
  ): () => void {
    if (hooks.length > 64) throw new Error("Too many run hooks");
    const local = new Set<string>();
    for (const hook of hooks) {
      if (
        Object.keys(hook).some(
          (key) =>
            ![
              "id",
              "order",
              "beforePrompt",
              "sessionCreated",
              "runFinished",
            ].includes(key),
        ) ||
        !/^[a-zA-Z0-9._-]{1,100}$/.test(hook.id) ||
        local.has(hook.id) ||
        this.entries.has(`${owner}:${hook.id}`) ||
        (hook.order !== undefined &&
          (!Number.isSafeInteger(hook.order) ||
            Math.abs(hook.order) > 10000)) ||
        ![hook.beforePrompt, hook.sessionCreated, hook.runFinished].some(
          Boolean,
        ) ||
        [hook.beforePrompt, hook.sessionCreated, hook.runFinished].some(
          (value) => value !== undefined && typeof value !== "function",
        )
      )
        throw new Error("Invalid run hook contribution");
      local.add(hook.id);
    }
    const registered = hooks.map((hook): RegisteredRunHook => {
      const entry: RegisteredRunHook = {
        owner,
        hook: Object.freeze({ ...hook }),
        signal,
        available: (projectId) =>
          this.entries.get(`${owner}:${hook.id}`) === entry &&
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

  private list(projectId: string): RegisteredRunHook[] {
    return [...this.entries.values()]
      .filter((entry) => !entry.signal.aborted && entry.available(projectId))
      .sort(
        (a, b) =>
          (a.hook.order ?? 0) - (b.hook.order ?? 0) ||
          a.owner.localeCompare(b.owner) ||
          a.hook.id.localeCompare(b.hook.id),
      );
  }

  async beforePrompt(request: PromptHookRequest): Promise<void> {
    for (const entry of this.list(request.projectId)) {
      if (!entry.hook.beforePrompt) continue;
      const signal = AbortSignal.any([
        request.signal,
        entry.signal,
        AbortSignal.timeout(60_000),
      ]);
      const decision = await hookAbortable(
        entry.hook.beforePrompt({ ...request, signal }),
        signal,
      );
      signal.throwIfAborted();
      if (!entry.available(request.projectId))
        throw new Error("RUN_HOOK_UNAVAILABLE");
      if (
        decision !== undefined &&
        typeof decision !== "boolean" &&
        typeof decision !== "string"
      )
        throw new Error("INVALID_RUN_HOOK_DECISION");
      if (decision === false || typeof decision === "string")
        throw new RunHookDeniedError(
          typeof decision === "string" && decision.trim()
            ? decision.slice(0, 1000)
            : "消息已被钩子阻止，请检查钩子设置后重试。",
        );
    }
  }

  async sessionCreated(event: SessionCreatedHookEvent): Promise<void> {
    await this.observe(event, "sessionCreated");
  }

  async runFinished(event: RunFinishedHookEvent): Promise<void> {
    await this.observe(event, "runFinished");
  }

  private async observe(
    event: SessionCreatedHookEvent | RunFinishedHookEvent,
    kind: "sessionCreated" | "runFinished",
  ): Promise<void> {
    await Promise.allSettled(
      this.list(event.projectId).map(async (entry) => {
        const callback = entry.hook[kind] as
          | ((value: typeof event) => Promise<void>)
          | undefined;
        if (!callback) return;
        const signal = AbortSignal.any([
          event.signal,
          entry.signal,
          AbortSignal.timeout(30_000),
        ]);
        await hookAbortable(callback({ ...event, signal }), signal);
      }),
    );
  }
}
