import {
  promptBlockKey,
  type PromptDocumentBlock,
  type PromptDocumentEditor,
  type PromptDocumentEdit,
  type PromptSectionRequest,
} from "@anypal/contracts";
import { cancellable } from "@anypal/plugin-host";

/** Optional editors are scope checked and fail closed to the original policy. */
export class PromptDocumentRegistry {
  private readonly policies = new Map<string, { id: string; text: string }>();
  private readonly editors = new Map<string, PromptDocumentEditor>();
  preview?: (request: {
    projectId?: string;
    signal: AbortSignal;
  }) => Promise<readonly PromptDocumentBlock[]>;

  constructor(
    private readonly available: (owner: string, projectId?: string) => boolean,
  ) {}

  registerPolicy(
    owner: string,
    policy: { id: string; text: string },
  ): () => void {
    if (
      !policy.id ||
      typeof policy.text !== "string" ||
      !policy.text.trim() ||
      policy.text.length > 32_000 ||
      this.policies.has(owner)
    )
      throw new Error("Invalid prompt policy");
    this.policies.set(owner, policy);
    return () => {
      if (this.policies.get(owner) === policy) this.policies.delete(owner);
    };
  }

  policy(owner: string, projectId?: string): PromptDocumentBlock | undefined {
    const policy = this.available(owner, projectId)
      ? this.policies.get(owner)
      : undefined;
    return policy ? { ...policy, owner, kind: "base" } : undefined;
  }

  registerEditor(owner: string, editor: PromptDocumentEditor): () => void {
    if (this.editors.has(owner) || typeof editor.edits !== "function")
      throw new Error("Invalid prompt editor");
    this.editors.set(owner, editor);
    return () => {
      if (this.editors.get(owner) === editor) this.editors.delete(owner);
    };
  }

  hasEditor(projectId?: string): boolean {
    return [...this.editors.keys()].some((owner) =>
      this.available(owner, projectId),
    );
  }

  async transform(
    blocks: readonly PromptDocumentBlock[],
    request: Pick<PromptSectionRequest, "projectId" | "signal">,
  ): Promise<readonly PromptDocumentBlock[]> {
    request.signal.throwIfAborted();
    let result = blocks.map((block) => ({ ...block }));
    for (const [owner, editor] of this.editors) {
      if (!this.available(owner, request.projectId)) continue;
      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(1500),
      ]);
      try {
        const edits = await cancellable(
          editor.edits({ ...request, signal }),
          signal,
        );
        request.signal.throwIfAborted();
        if (
          !this.available(owner, request.projectId) ||
          this.editors.get(owner) !== editor
        )
          continue;
        if (!Array.isArray(edits) || edits.length > 80)
          throw new Error("Too many prompt edits");
        const byKey = new Map<string, PromptDocumentEdit>();
        let size = 0;
        for (const edit of edits) {
          if (
            !edit ||
            typeof edit.owner !== "string" ||
            typeof edit.id !== "string" ||
            typeof edit.text !== "string" ||
            edit.text.length > 32_000 ||
            (edit.disabled !== undefined && typeof edit.disabled !== "boolean")
          )
            throw new Error("Invalid prompt edit");
          size += edit.text.length;
          if (size > 64_000) throw new Error("Prompt edits too large");
          const key = promptBlockKey(edit);
          if (byKey.has(key)) throw new Error("Duplicate prompt edit");
          byKey.set(key, edit);
        }
        result = result.map((block) => {
          // Runtime roles and execution-mode instructions retain host ownership.
          if (block.kind === "runtime") return block;
          const edit = byKey.get(promptBlockKey(block));
          return edit
            ? { ...block, text: edit.disabled ? "" : edit.text }
            : block;
        });
      } catch (error) {
        request.signal.throwIfAborted();
        console.warn(
          "Prompt editor unavailable; using original policy",
          owner,
          error instanceof Error ? error.name : "Error",
        );
      }
    }
    return result;
  }
}
