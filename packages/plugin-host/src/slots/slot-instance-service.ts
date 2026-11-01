import { cancellable } from "../lifecycle";
import { randomUUID } from "node:crypto";
import type {
  PluginSlotRequest,
  PluginSlotSnapshot,
  PluginUiRequest,
  ToolContext,
} from "@anypal/contracts";
import type { CommandRegistry } from "../command-registry";
import type { SlotRegistry, SlotMatch } from "./slot-registry";
interface Source {
  key: string;
  owner: string;
  context: ToolContext;
  request: PluginUiRequest;
  /** Server-only consumer policy; never accepted from serialized slot input. */
  accept?: (match: SlotMatch) => boolean;
  readOnly?: boolean;
}
interface Instance {
  source: Source;
  slot: string;
  context: Readonly<Record<string, unknown>>;
  revision: number;
  fingerprint: string;
  controller: AbortController;
  handles: Map<string, SlotMatch>;
  snapshot: PluginSlotSnapshot | undefined;
  cleanup: () => void;
}
/** One bound instance implementation for all transports and content modes. */
export class SlotInstanceService {
  private readonly instances = new Map<string, Instance>();
  constructor(
    private readonly registry: SlotRegistry,
    private readonly commands: CommandRegistry,
    private readonly resourceSignal?: (
      owner: string,
      context: import("@anypal/contracts").ToolContext,
    ) => AbortSignal,
  ) {}
  private get(source: Source, id: string): Instance {
    const entry = this.instances.get(id);
    if (
      !entry ||
      entry.source.key !== source.key ||
      entry.source.owner !== source.owner
    )
      throw new Error("Slot instance unavailable");
    entry.source.context.signal.throwIfAborted();
    // A trusted transport may rehydrate a running call's authoritative result.
    entry.source.request = source.request;
    if (source.accept) entry.source.accept = source.accept;
    entry.source.readOnly = source.readOnly === true;
    return entry;
  }
  private read(entry: Instance): PluginSlotSnapshot {
    const resolved = this.registry.resolve(
      entry.source.owner,
      entry.slot,
      entry.context,
      entry.source.context.projectId ?? "",
    );
    resolved.matches = resolved.matches.filter(
      (match) => entry.source.accept?.(match) ?? true,
    );
    const fingerprint = JSON.stringify([
      resolved.mode,
      resolved.diagnostics,
      resolved.matches.map((m) => [m.contribution.id, m.generation]),
    ]);
    if (fingerprint !== entry.fingerprint || !entry.snapshot) {
      entry.controller.abort(new Error("Slot context changed"));
      entry.controller = new AbortController();
      entry.fingerprint = fingerprint;
      entry.handles.clear();
      ++entry.revision;
      entry.snapshot = {
        revision: entry.revision,
        mode: resolved.mode,
        context: structuredClone(entry.context),
        diagnostics: resolved.diagnostics,
        contributions: resolved.matches.map((match) => {
          const handle = randomUUID();
          entry.handles.set(handle, match);
          return {
            handle,
            id: match.contribution.id,
            owner: match.owner,
            content: structuredClone(match.contribution.content),
          };
        }),
      };
    }
    return structuredClone(entry.snapshot);
  }
  private dispose(id: string, entry: Instance): void {
    entry.controller.abort(new Error("Slot disposed"));
    entry.cleanup();
    this.instances.delete(id);
  }
  async call(
    source: Source,
    input: PluginSlotRequest,
    moduleSource: (owner: string, module: string) => Promise<string>,
  ): Promise<unknown> {
    if (input.operation === "mount") {
      if (
        [...this.instances.values()].filter((v) => v.source.key === source.key)
          .length >= 64
      )
        throw new Error("Too many slot instances");
      source.context.signal.throwIfAborted();
      source = {
        ...source,
        context: {
          ...source.context,
          signal: AbortSignal.any([
            source.context.signal,
            ...(this.resourceSignal
              ? [this.resourceSignal(source.owner, source.context)]
              : []),
          ]),
        },
      };
      const id = randomUUID();
      const entry: Instance = {
        source,
        slot: input.slot,
        context: structuredClone(input.context),
        revision: 0,
        fingerprint: "",
        controller: new AbortController(),
        handles: new Map(),
        snapshot: undefined,
        cleanup: () => {},
      };
      const snapshot = this.read(entry);
      const abort = () => this.dispose(id, entry);
      source.context.signal.addEventListener("abort", abort, { once: true });
      const stop = this.registry.subscribe(() => {
        try {
          this.read(entry);
        } catch {
          this.dispose(id, entry);
        }
      });
      entry.cleanup = () => {
        stop();
        source.context.signal.removeEventListener("abort", abort);
      };
      this.instances.set(id, entry);
      return { id, snapshot };
    }
    // The source lifetime or registry may have already released this instance.
    // Repeated cleanup is harmless; live instances still require their owner.
    if (input.operation === "dispose" && !this.instances.has(input.mount))
      return null;
    const entry = this.get(source, input.mount);
    if (input.operation === "dispose") {
      this.dispose(input.mount, entry);
      return null;
    }
    if (input.operation === "update") {
      entry.controller.abort(new Error("Slot context changed"));
      entry.handles.clear();
      entry.context = structuredClone(input.context);
      entry.snapshot = undefined;
      return this.read(entry);
    }
    const snapshot = this.read(entry);
    if (input.operation === "snapshot") return snapshot;
    const match = entry.handles.get(input.handle);
    if (!match) throw new Error("Stale slot contribution");
    const revision = entry.revision;
    const signal = AbortSignal.any([
      entry.source.context.signal,
      entry.controller.signal,
      AbortSignal.timeout(5000),
    ]);
    if (input.operation === "module") {
      if (snapshot.mode !== "ui")
        throw new Error("Data slots cannot load components");
      const component = match.contribution.content.component as
        | { module?: unknown; export?: unknown }
        | undefined;
      if (
        !component ||
        typeof component.module !== "string" ||
        typeof component.export !== "string"
      )
        throw new Error("Invalid UI component reference");
      const source = await cancellable(
        moduleSource(match.owner, component.module),
        signal,
      );
      signal.throwIfAborted();
      this.read(entry);
      if (revision !== entry.revision) throw new Error("Slot changed");
      return { source, export: component.export };
    }
    if (!(match.contribution.commands ?? []).includes(input.command))
      throw new Error("Command not admitted by contribution");
    if (
      entry.source.readOnly &&
      !this.commands.bound(match.owner, input.command).readOnly
    )
      throw new Error("Read-only slot cannot execute a writing command");
    const { resource: _resource, ...request } = entry.source.request;
    const result = await this.commands.executeBound(
      match.owner,
      input.command,
      input.input,
      { ...entry.source.context, signal },
      request,
      match.contribution.commands ?? [],
    );
    signal.throwIfAborted();
    this.read(entry);
    if (entry.revision !== revision) throw new Error("Slot changed");
    return result;
  }
}
