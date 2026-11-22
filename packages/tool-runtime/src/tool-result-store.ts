import { randomUUID } from "node:crypto";
import { countTextTokens } from "@yomni/model-catalog/token-counter";
import { serializeToolResult } from "./tool-result";
import type { ToolContext, ToolDefinition } from "@yomni/contracts";

const defaultPageCharacters = 128_000;

export const resultReadDefinition: ToolDefinition = {
  id: "tool_result_read",
  title: "读取工具完整结果",
  description:
    "Read a retained oversized tool result by resultRef. Omit length to read a large page within the current context budget; request a small length only for a targeted excerpt, not for repeated tiny sequential reads. Returns the original JSON or plain text, possibly in fragments. Offsets and lengths are UTF-16 characters. Continue from nextOffset only when the needed content is missing and hasMore is true. References follow their owner and are scoped to the current conversation and project.",
  requiredPermissions: [],
  concurrency: "independent-read",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["resultRef"],
    properties: {
      resultRef: { type: "string" },
      offset: { type: "integer", minimum: 0 },
      length: {
        type: "integer",
        minimum: 1,
        default: defaultPageCharacters,
      },
    },
  },
};

interface Entry {
  text: string;
  sessionId: string;
  projectId: string | undefined;
  expires: number;
  available: (context: ToolContext) => boolean;
  verify?: (context: ToolContext) => Promise<boolean>;
}

/** Operation-owned result retention; capacity and expiry are opt-in. */
export class ToolResultStore {
  format(
    value: unknown,
    context: ToolContext,
    available: Entry["available"],
    maxBytes?: number,
    format?: "text",
    maxTokens?: number,
    verify?: Entry["verify"],
    retained?: (ref: string, text: string) => void,
  ): string {
    if (format === "text" && typeof value !== "string")
      throw new Error("INVALID_TEXT_TOOL_RESULT");
    const serialized =
      format === "text" ? (value as string) : (JSON.stringify(value) ?? "null");
    const byteLimit =
      maxBytes === undefined ? undefined : Math.max(768, Math.floor(maxBytes));
    if (
      maxTokens !== undefined
        ? countTextTokens(serialized) <= maxTokens &&
          (byteLimit === undefined ||
            Buffer.byteLength(serialized, "utf8") <= byteLimit)
        : byteLimit === undefined
          ? format === "text" || serialized.length <= 24000
          : Buffer.byteLength(serialized, "utf8") <= byteLimit
    )
      return serialized;
    // Leave room for the reference envelope without displacing the structured preview.
    let preview =
      format === "text"
        ? serializeToolResult(
            {
              truncated: true,
              originalCharacters: serialized.length,
              preview: serialized,
              message:
                "Incomplete instructions. Read the full result using resultRef before following this skill.",
            },
            byteLimit === undefined ? 24000 : Math.min(24000, byteLimit - 256),
            byteLimit !== undefined,
          )
        : byteLimit === undefined
          ? serializeToolResult(value)
          : serializeToolResult(value, Math.min(24000, byteLimit - 256), true);
    if (maxTokens !== undefined) {
      let previewBytes = Math.min(24000, byteLimit ?? 24000);
      while (
        countTextTokens(preview) > Math.max(128, maxTokens - 128) &&
        previewBytes > 256
      ) {
        previewBytes = Math.max(256, Math.floor(previewBytes * 0.7));
        preview = serializeToolResult(
          format === "text" ? { truncated: true, preview: serialized } : value,
          previewBytes,
          true,
        );
      }
    }
    const resultRef = this.put(serialized, context, available, verify);
    if (resultRef) retained?.(resultRef, serialized);
    return JSON.stringify({
      ...JSON.parse(preview),
      ...(resultRef
        ? { resultRef, readTool: resultReadDefinition.id }
        : {
            retention:
              "Result exceeds retention capacity; narrow the original query.",
          }),
    });
  }
  private readonly entries = new Map<string, Entry>();
  private size = 0;
  constructor(
    private readonly maxCharacters = Infinity,
    private readonly ttlMs = Infinity,
  ) {}
  private remove(id: string, item: Entry) {
    this.entries.delete(id);
    this.size -= item.text.length;
  }
  private prune() {
    for (const [id, item] of this.entries)
      if (Date.now() >= item.expires) this.remove(id, item);
  }
  has(context: ToolContext): boolean {
    this.prune();
    return [...this.entries.values()].some((item) =>
      this.allowed(item, context),
    );
  }
  knows(id: string) {
    return this.entries.has(id);
  }
  private allowed(item: Entry, context: ToolContext) {
    return (
      item.sessionId === context.sessionId &&
      item.projectId === context.projectId &&
      item.available(context)
    );
  }
  put(
    text: string,
    context: ToolContext,
    available: Entry["available"],
    verify?: Entry["verify"],
    id = randomUUID() as string,
  ): string | undefined {
    this.prune();
    if (text.length > this.maxCharacters) return undefined;
    while (this.size + text.length > this.maxCharacters) {
      const [id, item] = this.entries.entries().next().value!;
      this.remove(id, item);
    }
    this.entries.set(id, {
      text,
      sessionId: context.sessionId,
      projectId: context.projectId,
      expires: Date.now() + this.ttlMs,
      available,
      ...(verify ? { verify } : {}),
    });
    this.size += text.length;
    return id;
  }
  async read(
    input: unknown,
    context: ToolContext,
    maxBytes?: number,
    maxTokens?: number,
  ): Promise<unknown> {
    this.prune();
    context.signal.throwIfAborted();
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("INVALID_RESULT_READ_INPUT");
    const data = input as Record<string, unknown>;
    const { resultRef, offset = 0, length = defaultPageCharacters } = data;
    if (
      Object.keys(data).some(
        (key) => !["resultRef", "offset", "length"].includes(key),
      ) ||
      typeof resultRef !== "string" ||
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      typeof length !== "number" ||
      !Number.isSafeInteger(length) ||
      length < 1
    )
      throw new Error("INVALID_RESULT_READ_INPUT");
    const item = this.entries.get(resultRef);
    if (!item || !this.allowed(item, context))
      throw new Error("RESULT_REFERENCE_UNAVAILABLE");
    if (item.verify) {
      let verified = false;
      try {
        verified = await item.verify(context);
      } catch {
        context.signal.throwIfAborted();
      }
      context.signal.throwIfAborted();
      if (
        !verified ||
        this.entries.get(resultRef) !== item ||
        Date.now() >= item.expires ||
        !this.allowed(item, context)
      )
        throw new Error("RESULT_REFERENCE_UNAVAILABLE");
    }
    if (offset > item.text.length)
      throw new Error("RESULT_OFFSET_OUT_OF_RANGE");
    let end = Math.min(item.text.length, offset + length);
    const page = () => ({
      resultRef,
      offset,
      nextOffset: end,
      hasMore: end < item.text.length,
      totalCharacters: item.text.length,
      content: item.text.slice(offset, end),
    });
    if (maxBytes !== undefined || maxTokens !== undefined) {
      // Page offsets reflect the actual returned text; never truncate an envelope.
      const fits = () => {
        const serialized = JSON.stringify(page());
        return (
          (maxBytes === undefined ||
            Buffer.byteLength(serialized, "utf8") <= Math.max(768, maxBytes)) &&
          (maxTokens === undefined || countTextTokens(serialized) <= maxTokens)
        );
      };
      if (!fits()) {
        let low = offset,
          high = end;
        while (low < high) {
          end = Math.ceil((low + high) / 2);
          if (fits()) low = end;
          else high = end - 1;
        }
        end = low;
        if (end === offset) throw new Error("RESULT_PAGE_BUDGET_TOO_SMALL");
      }
    }
    return page();
  }
}
