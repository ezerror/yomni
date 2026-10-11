import type {
  ContextContribution,
  ContextRequest,
  ContextSnippet,
} from "@modera/contracts";

/** Owner-scoped, disposable context. Content remains historical data, never policy. */
export class ContextRegistry {
  private readonly entries = new Map<string, readonly ContextContribution[]>();
  constructor(
    private readonly available: (owner: string, projectId?: string) => boolean,
  ) {}

  register(
    owner: string,
    contributions: readonly ContextContribution[],
  ): () => void {
    if (this.entries.has(owner))
      throw new Error(`Duplicate context owner: ${owner}`);
    this.entries.set(owner, contributions);
    return () => {
      if (this.entries.get(owner) === contributions) this.entries.delete(owner);
    };
  }

  async collect(request: ContextRequest): Promise<readonly ContextSnippet[]> {
    request.signal.throwIfAborted();
    const deadline = performance.now() + 1500;
    if (!Number.isFinite(request.maxChars)) return [];
    let remaining = Math.max(0, Math.min(8000, Math.floor(request.maxChars)));
    const result: ContextSnippet[] = [];
    for (const [owner, contributions] of this.entries) {
      if (!remaining || !this.available(owner, request.projectId)) continue;
      for (const contribution of contributions) {
        if (!remaining || result.length >= 24 || performance.now() >= deadline)
          break;
        request.signal.throwIfAborted();
        const controller = new AbortController();
        const abort = () => controller.abort(request.signal.reason);
        request.signal.addEventListener("abort", abort, { once: true });
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const snippets = await Promise.race([
            contribution.provide({
              ...request,
              maxChars: remaining,
              signal: controller.signal,
            }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => {
                  controller.abort();
                  reject(new Error("Context timeout"));
                },
                Math.max(1, deadline - performance.now()),
              );
              controller.signal.addEventListener(
                "abort",
                () => reject(new Error("Context cancelled")),
                { once: true },
              );
            }),
          ]);
          if (
            !this.available(owner, request.projectId) ||
            this.entries.get(owner) !== contributions
          )
            continue;
          for (const snippet of snippets) {
            if (!remaining || result.length >= 24) break;
            if (
              !snippet ||
              typeof snippet.id !== "string" ||
              snippet.id.length > 200 ||
              typeof snippet.text !== "string" ||
              !snippet.text.trim()
            )
              continue;
            const text = snippet.text.slice(0, remaining);
            result.push({
              owner,
              id: snippet.id,
              text,
              ...(snippet.revision === undefined
                ? {}
                : { revision: snippet.revision }),
            });
            remaining -= text.length;
          }
        } catch {
          request.signal.throwIfAborted();
          // Optional context failure must not prevent ordinary conversation.
        } finally {
          clearTimeout(timer);
          request.signal.removeEventListener("abort", abort);
        }
      }
    }
    return result;
  }
}
