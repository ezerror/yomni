import type {
  PromptSection,
  PromptSectionDeclaration,
  PromptSectionContribution,
  PromptSectionRequest,
} from "@anypal/contracts";

import { abortable as cancellable } from "@anypal/plugin-sdk";

/** Owner-scoped, disposable workspace material appended to the system policy. */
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

  /** Collect complete declared guidance with per-contribution failure isolation. */
  async collect(
    request: PromptSectionRequest,
  ): Promise<readonly (PromptSection & { owner: string })[]> {
    request.signal.throwIfAborted();
    const toolIds = request.availableToolIds
      ? new Set(request.availableToolIds)
      : undefined;
    const toolAvailable = (id: string) =>
      (!toolIds || toolIds.has(id)) && this.toolAvailable(id, request);
    const result: (PromptSection & { owner: string })[] = [];
    const snapshot = new Map(this.entries);
    for (const [owner, entry] of snapshot) {
      if (!entry.available(owner, request.projectId)) continue;
      for (const declaration of entry.declarations) {
        if (
          declaration.when &&
          !declaration.when.anyToolAvailable.some((id) => toolAvailable(id))
        )
          continue;
        request.signal.throwIfAborted();
        const contribution = entry.handlers.find(
          (handler) => handler.id === declaration.id,
        );
        try {
          const text = await cancellable(
            declaration.mode === "static"
              ? Promise.resolve(declaration.text)
              : contribution!.provide(request),
            request.signal,
          );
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
            result.push({
              owner,
              id: declaration.id,
              source: declaration.description,
              ...(declaration.purpose ? { purpose: declaration.purpose } : {}),
              text,
              ...(declaration.contextCategory
                ? { contextCategory: declaration.contextCategory }
                : {}),
            });
          }
        } catch {
          request.signal.throwIfAborted();
          // Optional project material must never prevent ordinary conversation.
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
