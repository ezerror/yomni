type ResponseContent = {
  readonly type?: string;
  readonly refusal?: string;
};

type ResponseItem = {
  readonly type?: string;
  readonly content?: readonly ResponseContent[];
};

type ProviderEvent = {
  readonly type?: string;
  readonly choices?: readonly { readonly delta?: { readonly refusal?: string } }[];
  readonly output_index?: number;
  readonly content_index?: number;
  readonly delta?: string;
  readonly refusal?: string;
  readonly part?: ResponseContent;
  readonly item?: ResponseItem;
  readonly response?: { readonly output?: readonly ResponseItem[] };
};

type RefusalPart = { text: string; forwarded: string; final?: string };

function validIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Capture structured fields before Pi discards Chat refusals or emits them as Responses text. */
export class OpenAiRefusal {
  private chatText = "";
  private readonly parts = new Map<string, RefusalPart>();
  private readonly messageItems = new Set<number>();

  constructor(private readonly protocol: "chat" | "responses") {}

  observe(value: unknown): void {
    if (!value || typeof value !== "object") return;
    const event = value as ProviderEvent;
    if (this.protocol === "chat") {
      const refusal = Array.isArray(event.choices)
        ? event.choices[0]?.delta?.refusal
        : undefined;
      if (typeof refusal === "string") this.chatText += refusal;
      return;
    }
    const output = event.output_index;
    switch (event.type) {
      case "response.output_item.added":
        if (validIndex(output) && event.item?.type === "message")
          this.messageItems.add(output);
        break;
      case "response.output_item.done":
        if (validIndex(output)) this.messageItems.delete(output);
        this.observeItem(output, event.item);
        break;
      case "response.content_part.added":
      case "response.content_part.done":
        if (event.part?.type === "refusal")
          this.observeFinal(output, event.content_index, event.part.refusal);
        break;
      case "response.refusal.delta": {
        if (typeof event.delta !== "string" || !validIndex(output)) break;
        const part = this.part(output, event.content_index);
        if (!part) break;
        part.text += event.delta;
        // Pi emits this delta when the provider has opened an assistant message slot.
        if (this.messageItems.has(output)) part.forwarded += event.delta;
        break;
      }
      case "response.refusal.done":
        this.observeFinal(output, event.content_index, event.refusal);
        break;
      case "response.completed":
      case "response.incomplete":
      case "response.failed":
        if (Array.isArray(event.response?.output))
          event.response.output.forEach((item, index) =>
            this.observeItem(index, item),
          );
        break;
    }
  }

  get detected(): boolean {
    return !!this.chatText || this.parts.size > 0;
  }

  /** Add only the refusal text the normal stream did not already deliver. */
  remainingText(): string {
    if (this.protocol === "chat") return this.chatText;
    return [...this.parts.values()]
      .map(({ text, final, forwarded }) => {
        const refusal = final ?? text;
        return refusal.startsWith(forwarded)
          ? refusal.slice(forwarded.length)
          : refusal;
      })
      .join("");
  }

  private part(
    output: number | undefined,
    content: number | undefined,
  ): RefusalPart | undefined {
    if (!validIndex(output) || !validIndex(content)) return;
    const key = `${output}:${content}`;
    let part = this.parts.get(key);
    if (!part) {
      part = { text: "", forwarded: "" };
      this.parts.set(key, part);
    }
    return part;
  }

  private observeFinal(
    output: number | undefined,
    content: number | undefined,
    text: unknown,
  ): void {
    if (typeof text !== "string") return;
    const part = this.part(output, content);
    if (part && text) part.final = text;
  }

  private observeItem(
    output: number | undefined,
    item: ResponseItem | undefined,
  ): void {
    if (item?.type !== "message" || !Array.isArray(item.content)) return;
    item.content.forEach((part, index) => {
      if (part?.type === "refusal") this.observeFinal(output, index, part.refusal);
    });
  }
}
