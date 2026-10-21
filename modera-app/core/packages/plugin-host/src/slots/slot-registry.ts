import type {
  PluginKindDefinition,
  PluginSlotDefinition,
  PluginSlotContribution,
} from "@modera/contracts";
import {
  KindRegistry,
  registerBuiltinKinds,
  assertId,
  assertVersion,
} from "./kind-registry";
export interface SlotMatch {
  owner: string;
  contribution: PluginSlotContribution;
  generation: number;
}
/** Registration and matching only. Presentation and command interpretation stay outside. */
export class SlotRegistry {
  readonly kinds = new KindRegistry();
  private readonly definitions = new Map<
    string,
    { owner: string; definition: PluginSlotDefinition }
  >();
  private readonly contributions = new Map<string, SlotMatch>();
  private generation = 0;
  private readonly listeners = new Set<() => void>();
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private changed(): void {
    for (const listener of this.listeners) listener();
  }
  revision = 0;
  constructor(
    private readonly available: (owner: string, projectId: string) => boolean,
  ) {
    registerBuiltinKinds(this.kinds);
    for (const phase of ["approval", "result"]) {
      const id = `pal.host.ui.tool.${phase}`;
      this.definitions.set(id, {
        owner: "pal.host",
        definition: {
          id,
          version: 1,
          kind: { id: "pal.ui.tool.presentation", version: 1 },
        },
      });
    }
  }
  register(
    owner: string,
    kinds: readonly PluginKindDefinition[],
    slots: readonly PluginSlotDefinition[],
    contributions: readonly PluginSlotContribution[],
  ): () => void {
    if (owner === "pal.host" || owner.startsWith("pal.host."))
      throw new Error("Host namespace is reserved");
    if (slots.length > 32 || contributions.length > 100)
      throw new Error("Too many slot declarations");
    const undoKinds = this.kinds.register(owner, kinds);
    const addedSlots: string[] = [],
      addedItems: string[] = [];
    try {
      for (const value of slots) {
        assertId(owner, value.id);
        assertVersion(value.version);
        assertVersion(value.kind.version);
        if (this.definitions.has(value.id))
          throw new Error("Duplicate slot: " + value.id);
        const kind = this.kinds.resolve(value.kind);
        if (kind && !kind.mode)
          throw new Error("Concrete slots require a content mode");
        this.definitions.set(value.id, {
          owner,
          definition: structuredClone(value),
        });
        addedSlots.push(value.id);
      }
      for (const value of contributions) {
        assertId(owner, value.id);
        assertVersion(value.target.version);
        if (
          this.contributions.has(value.id) ||
          !("slot" in value.target !== "kind" in value.target)
        )
          throw new Error(
            "Invalid or duplicate slot contribution: " + value.id,
          );
        if (
          !value.content ||
          typeof value.content !== "object" ||
          Array.isArray(value.content) ||
          !Array.isArray(value.commands ?? []) ||
          (value.commands ?? []).length > 30 ||
          new Set(value.commands ?? []).size !== (value.commands ?? []).length
        )
          throw new Error("Invalid slot contribution capabilities");
        for (const id of value.commands ?? [])
          if (typeof id !== "string" || !id.includes(".") || id.length > 120)
            throw new Error("Invalid slot command reference");
        this.contributions.set(value.id, {
          owner,
          contribution: structuredClone(value),
          generation: ++this.generation,
        });
        addedItems.push(value.id);
      }
      // Validate every currently resolvable declaration before publishing the batch.
      for (const id of addedItems) {
        const item = this.contributions.get(id)!;
        const target = item.contribution.target;
        const ref =
          "kind" in target
            ? { id: target.kind, version: target.version }
            : this.definitions.get(target.slot)?.definition.kind;
        const kind = ref && this.kinds.resolve(ref);
        if (kind && (!kind.mode || !kind.content(item.contribution.content)))
          throw new Error(
            "Invalid slot contribution content: " + item.contribution.id,
          );
      }
    } catch (error) {
      for (const id of addedSlots) this.definitions.delete(id);
      for (const id of addedItems) this.contributions.delete(id);
      undoKinds();
      throw error;
    }
    ++this.revision;
    this.changed();
    const registeredSlots = addedSlots.map(
      (id) => [id, this.definitions.get(id)] as const,
    );
    const registeredItems = addedItems.map(
      (id) => [id, this.contributions.get(id)] as const,
    );
    return () => {
      for (const [id, entry] of registeredSlots)
        if (this.definitions.get(id) === entry) this.definitions.delete(id);
      for (const [id, entry] of registeredItems)
        if (this.contributions.get(id) === entry) this.contributions.delete(id);
      undoKinds();
      ++this.revision;
      this.changed();
    };
  }
  resolve(owner: string, slot: string, context: unknown, projectId: string) {
    const entry = this.definitions.get(slot);
    if (
      !entry ||
      entry.owner !== owner ||
      (owner !== "pal.host" && !this.available(owner, projectId))
    )
      throw new Error("Slot unavailable");
    const kind = this.kinds.resolve(entry.definition.kind);
    if (
      !kind?.mode ||
      [...kind.owners].some(
        (owner) => owner !== "pal.host" && !this.available(owner, projectId),
      )
    )
      return {
        mode: "data" as const,
        matches: [],
        diagnostics: ["Slot kind unavailable"],
      };
    if (!kind.context(context)) throw new Error("Invalid slot context");
    const diagnostics: string[] = [];
    const matches = [...this.contributions.values()]
      .filter((item) => {
        const target = item.contribution.target;
        const matching =
          "slot" in target
            ? target.slot === slot &&
              target.version === entry.definition.version
            : kind.ancestors.has(`${target.kind}@${target.version}`);
        if (!matching || !this.available(item.owner, projectId)) return false;
        if (!kind.content(item.contribution.content)) {
          diagnostics.push(
            "Incompatible contribution: " + item.contribution.id,
          );
          return false;
        }
        return true;
      })
      .sort((a, b) => a.contribution.id.localeCompare(b.contribution.id));
    return { mode: kind.mode, matches, diagnostics };
  }
}
