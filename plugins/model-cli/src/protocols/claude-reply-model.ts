function modelId(value: unknown) {
  if (typeof value !== "string") return;
  return value.slice(0, 1024).trim().replace(/[\r\n\u2028\u2029]+/gu, " ").slice(0, 120).replace(/[\ud800-\udbff]$/u, "") || undefined;
}

function base(id: string) {
  return id.replace(/\[[^\]]*\]$/u, "").trim().toLowerCase();
}

// A pending prompt has no reply yet, but must not clear the session's selection.
export class ClaudeReplyModel {
  reply: string | null | undefined;
  current: string | undefined;

  constructor(private readonly child = false) {}

  observe(row: Record<string, unknown>) {
    if (!this.child && row.isSidechain === true) return;
    if (row.type === "runtime-config") {
      const configured = modelId(row.model);
      if (configured && configured !== "<synthetic>") this.current = configured;
      return;
    }
    const message = row.message;
    if (!message || typeof message !== "object" || Array.isArray(message)) return;
    if (row.type === "user") {
      const content = "content" in message && message.content;
      if (Array.isArray(content) && content.length && content.every(part => part?.type === "tool_result")) return;
      this.reply = null;
    }
    if (row.type !== "assistant" || !("model" in message)) return;
    const id = modelId(message.model);
    if (!id || id === "<synthetic>") return;
    this.reply = id;
    if (!this.current || base(this.current) !== base(id)) this.current = id;
  }
}

// Claude can omit [1m] on either side. Never equate two explicit window sizes.
export function claudeModelKey(models: readonly string[], id: string | undefined) {
  if (!id) return;
  if (models.includes(id)) return id;
  const bare = base(id);
  const variants = models.filter(model => base(model) === bare);
  if (!bare || variants.length !== 1) return;
  const candidate = variants[0]!;
  const withoutWindow = (model: string) => model.toLowerCase().replace(/\[1m\]$/u, "");
  return withoutWindow(candidate) === withoutWindow(id) ? candidate : undefined;
}

export function claudeContextBudget(usage: Record<string, { contextWindow?: unknown }> | undefined, id: string) {
  if (!usage || typeof usage !== "object") return;
  const key = claudeModelKey(Object.keys(usage), id);
  if (!key) return;
  const budget = usage[key]?.contextWindow;
  return typeof budget === "number" && Number.isSafeInteger(budget) && budget > 0 ? budget : undefined;
}
