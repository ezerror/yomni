import type {
  PromptSection,
  PromptSectionDeclaration,
  PromptSectionContribution,
  PromptSectionRequest,
} from "@anypal/contracts";

/** Host-owned caps: project material is background convention, not an unbounded dump. */
const MAX_CHARS = 16000;
const MAX_SECTIONS = 32;
const DEADLINE_MS = 1500;

/** Owner-scoped, disposable project material appended to the system policy. */
export class PromptSectionRegistry {
  private readonly entries = new Map<
    string,
    {
      declarations: readonly PromptSectionDeclaration[];
      handlers: readonly PromptSectionContribution[];
      available: (owner: string, projectId?: string) => boolean;
    }
  >();
  constructor(
    private readonly available: (owner: string, projectId?: string) => boolean,
    private readonly toolAvailable: (
      id: string,
      request: PromptSectionRequest,
    ) => boolean = () => false,
  ) {}

  register(
    owner: string,
    declarations: readonly PromptSectionDeclaration[],
    handlers: readonly PromptSectionContribution[] = [],
    available = this.available,
  ): () => void {
    if (this.entries.has(owner))
      throw new Error(`Duplicate prompt section owner: ${owner}`);
    const entry = {
      declarations: structuredClone(declarations),
      handlers,
      available,
    };
    this.entries.set(owner, entry);
    return () => {
      if (this.entries.get(owner) === entry) this.entries.delete(owner);
    };
  }

  /** One shared deadline, a hard character cap, and per-contribution failure isolation. */
  async collect(
    request: PromptSectionRequest,
  ): Promise<readonly (PromptSection & { owner: string })[]> {
    request.signal.throwIfAborted();
    const toolIds = request.availableToolIds
      ? new Set(request.availableToolIds)
      : undefined;
    const toolAvailable = (id: string) =>
      (!toolIds || toolIds.has(id)) && this.toolAvailable(id, request);
    const deadline = performance.now() + DEADLINE_MS;
    let remaining = MAX_CHARS;
    const result: (PromptSection & { owner: string })[] = [];
    const snapshot = new Map(this.entries);
    for (const [owner, entry] of snapshot) {
      if (
        !remaining ||
        result.length >= MAX_SECTIONS ||
        !entry.available(owner, request.projectId)
      )
        continue;
      for (const declaration of entry.declarations) {
        if (!remaining || result.length >= MAX_SECTIONS) break;
        if (declaration.mode === "dynamic" && performance.now() >= deadline)
          continue;
        if (
          declaration.when &&
          !declaration.when.anyToolAvailable.some((id) => toolAvailable(id))
        )
          continue;
        request.signal.throwIfAborted();
        const contribution = entry.handlers.find(
          (handler) => handler.id === declaration.id,
        );
        const controller = new AbortController();
        const abort = () => controller.abort(request.signal.reason);
        request.signal.addEventListener("abort", abort, { once: true });
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const text = await Promise.race([
            declaration.mode === "static"
              ? Promise.resolve(declaration.text)
              : contribution!.provide({
                  ...request,
                  signal: controller.signal,
                }),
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
          request.signal.throwIfAborted();
          if (
            !entry.available(owner, request.projectId) ||
            this.entries.get(owner) !== entry ||
            (declaration.when &&
              !declaration.when.anyToolAvailable.some((id) =>
                toolAvailable(id),
              ))
          )
            continue;
          if (typeof text === "string" && text.trim()) {
            const bounded = text.slice(0, Math.min(4000, remaining));
            result.push({
              owner,
              id: declaration.id,
              source: declaration.description,
              ...(declaration.purpose ? { purpose: declaration.purpose } : {}),
              text: bounded,
              ...(declaration.contextCategory
                ? { contextCategory: declaration.contextCategory }
                : {}),
            });
            remaining -= bounded.length;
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
    return result.filter((section) => {
      const entry = snapshot.get(section.owner);
      const declaration = entry?.declarations.find(
        (item) => item.id === section.id,
      );
      return (
        entry &&
        this.entries.get(section.owner) === entry &&
        entry.available(section.owner, request.projectId) &&
        (!declaration?.when ||
          declaration.when.anyToolAvailable.some(toolAvailable))
      );
    });
  }
}
