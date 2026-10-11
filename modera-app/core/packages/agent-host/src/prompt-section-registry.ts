import type {
  PromptSection,
  PromptSectionContribution,
  PromptSectionRequest,
} from "@modera/contracts";

/** Host-owned caps: project material is background convention, not an unbounded dump. */
const MAX_CHARS = 4000;
const MAX_SECTIONS = 8;
const DEADLINE_MS = 1500;

/** Owner-scoped, disposable project material appended to the system policy. */
export class PromptSectionRegistry {
  private readonly entries = new Map<
    string,
    readonly PromptSectionContribution[]
  >();
  constructor(
    private readonly available: (owner: string, projectId?: string) => boolean,
  ) {}

  register(
    owner: string,
    contributions: readonly PromptSectionContribution[],
  ): () => void {
    if (this.entries.has(owner))
      throw new Error(`Duplicate prompt section owner: ${owner}`);
    this.entries.set(owner, contributions);
    return () => {
      if (this.entries.get(owner) === contributions) this.entries.delete(owner);
    };
  }

  /** One shared deadline, a hard character cap, and per-contribution failure isolation. */
  async collect(
    request: PromptSectionRequest,
  ): Promise<readonly (PromptSection & { owner: string })[]> {
    request.signal.throwIfAborted();
    const deadline = performance.now() + DEADLINE_MS;
    let remaining = MAX_CHARS;
    const result: (PromptSection & { owner: string })[] = [];
    for (const [owner, contributions] of this.entries) {
      if (
        !remaining ||
        result.length >= MAX_SECTIONS ||
        !this.available(owner, request.projectId)
      )
        continue;
      for (const contribution of contributions) {
        if (
          !remaining ||
          result.length >= MAX_SECTIONS ||
          performance.now() >= deadline
        )
          break;
        request.signal.throwIfAborted();
        const controller = new AbortController();
        const abort = () => controller.abort(request.signal.reason);
        request.signal.addEventListener("abort", abort, { once: true });
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const sections = await Promise.race([
            contribution.provide({ ...request, signal: controller.signal }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => {
                  controller.abort();
                  reject(new Error("Prompt section timeout"));
                },
                Math.max(1, deadline - performance.now()),
              );
              controller.signal.addEventListener(
                "abort",
                () => reject(new Error("Prompt section cancelled")),
                { once: true },
              );
            }),
          ]);
          if (
            !this.available(owner, request.projectId) ||
            this.entries.get(owner) !== contributions
          )
            continue;
          for (const section of sections) {
            if (!remaining || result.length >= MAX_SECTIONS) break;
            if (
              !section ||
              typeof section.id !== "string" ||
              !section.id ||
              section.id.length > 200
            )
              continue;
            if (typeof section.text !== "string" || !section.text.trim())
              continue;
            const text = section.text.slice(0, remaining);
            const source =
              typeof section.source === "string" && section.source.trim()
                ? section.source.slice(0, 200)
                : undefined;
            result.push({
              owner,
              id: section.id,
              text,
              ...(source === undefined ? {} : { source }),
            });
            remaining -= text.length;
          }
        } catch {
          request.signal.throwIfAborted();
          // Optional project material must never prevent ordinary conversation.
        } finally {
          clearTimeout(timer);
          request.signal.removeEventListener("abort", abort);
        }
      }
    }
    return result;
  }
}
