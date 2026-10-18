import type {
  InteractionRecord,
  MessageInput,
  DialogInput,
} from "@modera/contracts";
export interface InteractionSource {
  id: string;
  owner: string;
  label: string;
  projectId?: string | undefined;
  viewId?: string | undefined;
  signal: AbortSignal;
  visible(): boolean;
}
type Entry = {
  record: InteractionRecord;
  source: InteractionSource;
  key?: string;
  resolve?: (value: boolean | string | null) => void;
  dispose: () => void;
};
/** JSON presentation state only; rendering and native picking belong to the desktop adapter. */
export class InteractionService {
  private sequence = 0;
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly changed: () => void) {}
  list(): InteractionRecord[] {
    const entries = [...this.entries.values()];
    const dialog = entries.find(
      (e) =>
        ["alert", "confirm", "prompt", "approval"].includes(e.record.kind) &&
        e.source.visible(),
    );
    return entries
      .filter(
        (e) =>
          !["alert", "confirm", "prompt", "approval"].includes(e.record.kind) ||
          e === dialog,
      )
      .map((e) => structuredClone(e.record));
  }
  private owned(source: InteractionSource, id: string) {
    const e = this.entries.get(id);
    if (!e || e.source.id !== source.id || e.source.owner !== source.owner)
      throw new Error("Interaction unavailable");
    source.signal.throwIfAborted();
    return e;
  }
  show(
    source: InteractionSource,
    kind: "toast" | "message",
    input: MessageInput & { durationMs?: number },
  ): string {
    source.signal.throwIfAborted();
    const old =
      input.key &&
      [...this.entries.values()].find(
        (e) =>
          e.source.id === source.id &&
          e.source.owner === source.owner &&
          e.key === input.key &&
          e.record.kind === kind,
      );
    if (old) {
      this.close(source, old.record.id);
    }
    const same = [...this.entries.values()].filter((e) =>
      kind === "toast"
        ? e.record.kind === kind
        : e.record.kind === kind && e.source.id === source.id,
    );
    if (same.length >= (kind === "toast" ? 3 : 50)) {
      if (kind === "toast") this.remove(same[0]!.record.id, null);
      else throw new Error("Message limit reached");
    }
    const record = this.record(source, kind, input.text);
    record.level = input.level ?? "info";
    if (input.actions) record.actions = structuredClone(input.actions);
    const id = record.id;
    const abort = () => this.remove(id, null);
    source.signal.addEventListener("abort", abort, { once: true });
    const timer =
      kind === "toast"
        ? setTimeout(abort, input.durationMs ?? 3000)
        : undefined;
    this.entries.set(id, {
      record,
      source,
      ...(input.key ? { key: input.key } : {}),
      dispose: () => {
        clearTimeout(timer);
        source.signal.removeEventListener("abort", abort);
      },
    });
    this.changed();
    return id;
  }
  private record(
    source: InteractionSource,
    kind: InteractionRecord["kind"],
    text: string,
  ): InteractionRecord {
    return {
      id: `interaction:${++this.sequence}`,
      source: source.label,
      owner: source.owner,
      kind,
      text,
      ...(source.projectId ? { projectId: source.projectId } : {}),
      ...(source.viewId ? { viewId: source.viewId } : {}),
    };
  }
  update(source: InteractionSource, id: string, patch: Partial<MessageInput>) {
    const e = this.owned(source, id);
    if (e.record.kind !== "message") throw new Error("Message required");
    const { key: _key, ...data } = patch;
    Object.assign(e.record, structuredClone(data));
    this.changed();
  }
  close(source: InteractionSource, id: string) {
    if (!this.entries.has(id)) return;
    this.owned(source, id);
    this.remove(id, null);
  }
  action(
    id: string,
    action: string,
  ): {
    source: InteractionSource;
    action: NonNullable<MessageInput["actions"]>[number];
  } {
    const e = this.entries.get(id);
    const a = e?.record.actions?.find((a) => a.id === action);
    if (!e || !a || !e.source.visible())
      throw new Error("Interaction unavailable");
    e.source.signal.throwIfAborted();
    return { source: e.source, action: structuredClone(a) };
  }
  dialog(
    source: InteractionSource,
    kind: "alert" | "confirm" | "prompt" | "approval",
    input: DialogInput & {
      choices?: readonly import("@modera/contracts").ApprovalChoice[];
    },
  ): Promise<boolean | string | null> {
    source.signal.throwIfAborted();
    if (
      [...this.entries.values()].filter(
        (e) =>
          e.source.id === source.id &&
          ["alert", "confirm", "prompt", "approval"].includes(e.record.kind),
      ).length >= 8
    )
      throw new Error("Dialog queue full");
    return new Promise((resolve) => {
      const record = {
        ...this.record(source, kind, input.content ?? ""),
        ...input,
      };
      const id = record.id;
      const abort = () => this.remove(id, null);
      source.signal.addEventListener("abort", abort, { once: true });
      this.entries.set(id, {
        source,
        record,
        resolve,
        dispose: () => source.signal.removeEventListener("abort", abort),
      });
      this.changed();
    });
  }
  respond(id: string, value: boolean | string | null) {
    const e = this.entries.get(id);
    if (!e) return;
    if (!e.source.visible()) throw new Error("Interaction source inactive");
    const kind = e.record.kind;
    if (
      kind === "approval" &&
      value !== null &&
      !e.record.choices?.some((choice) => choice.id === value)
    )
      throw new Error("Invalid approval result");
    if (kind === "prompt" && value !== null && typeof value !== "string")
      throw new Error("Invalid prompt result");
    if (kind === "confirm" && value !== null && typeof value !== "boolean")
      throw new Error("Invalid confirm result");
    this.remove(id, value);
  }
  private remove(id: string, value: boolean | string | null) {
    const e = this.entries.get(id);
    if (!e) return;
    this.entries.delete(id);
    e.dispose();
    e.resolve?.(value);
    this.changed();
  }
}
