import type {
  ContextContribution,
  ContextRequest,
  ContextSnippet,
} from "@anypal/contracts";
import { abortable as cancellable } from "@anypal/plugin-sdk";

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
    if (!Number.isFinite(request.maxChars)) return [];
    let remaining = Math.max(0, Math.floor(request.maxChars));
    const result: ContextSnippet[] = [];
    for (const [owner, contributions] of this.entries) {
      if (!remaining || !this.available(owner, request.projectId)) continue;
      for (const contribution of contributions) {
        if (!remaining) break;
        request.signal.throwIfAborted();
        try {
          const snippets = await cancellable(
            contribution.provide({
              ...request,
              maxChars: remaining,
            }),
            request.signal,
          );
          if (
            !this.available(owner, request.projectId) ||
            this.entries.get(owner) !== contributions
          )
            continue;
          for (const snippet of snippets) {
            if (!remaining) break;
            if (
              !snippet ||
              typeof snippet.id !== "string" ||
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
        }
      }
    }
    return result;
  }
}
