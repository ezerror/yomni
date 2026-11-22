import type {
  PluginKindDefinition,
  PluginSlotDefinition,
  PluginSlotContribution,
} from "@yomni/contracts";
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
  describe() {
    return structuredClone([...this.definitions.values()]);
  }
  readonly kinds = new KindRegistry();
  private readonly definitions = new Map<
    string,
    { owner: string; definition: PluginSlotDefinition }
  >();
  private readonly contributionAliases = new Map<string, string>();
  private readonly contributions = new Map<string | symbol, SlotMatch>();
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
  }
  owner(slot: string): string | undefined {
    return this.definitions.get(slot)?.owner;
  }
  private contributionSlot(slot: string): string {
    return this.definitions.has(slot)
      ? slot
      : (this.contributionAliases.get(slot) ?? slot);
  }
  register(
    owner: string,
    kinds: readonly PluginKindDefinition[],
    slots: readonly PluginSlotDefinition[],
    contributions: readonly PluginSlotContribution[],
    projection = false,
  ): () => void {
    if (owner === "yomni.host" || owner.startsWith("yomni.host."))
      throw new Error("Host namespace is reserved");
    const undoKinds = this.kinds.register(owner, kinds);
    const addedSlots: string[] = [],
      addedAliases: string[] = [],
      addedItems: (string | symbol)[] = [];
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
        for (const alias of value.contributionAliases ?? []) {
          if (alias === value.id || this.contributionAliases.has(alias))
            throw new Error("Duplicate slot contribution alias: " + alias);
          this.contributionAliases.set(alias, value.id);
          addedAliases.push(alias);
        }
      }
      for (const value of contributions) {
        assertId(owner, value.id);
        assertVersion(value.target.version);
        if (
          (!projection && this.contributions.has(value.id)) ||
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
          new Set(value.commands ?? []).size !== (value.commands ?? []).length
        )
          throw new Error("Invalid slot contribution capabilities");
        for (const id of value.commands ?? [])
          if (typeof id !== "string" || !id.includes("."))
            throw new Error("Invalid slot command reference");
        const key = projection ? Symbol(value.id) : value.id;
        this.contributions.set(key, {
          owner,
          contribution: structuredClone(value),
          generation: ++this.generation,
        });
        addedItems.push(key);
      }
      // Validate every currently resolvable declaration before publishing the batch.
      for (const id of addedItems) {
        const item = this.contributions.get(id)!;
        const target = item.contribution.target;
        const ref =
          "kind" in target
            ? { id: target.kind, version: target.version }
            : this.definitions.get(this.contributionSlot(target.slot))
                ?.definition.kind;
        const kind = ref && this.kinds.resolve(ref);
        if (kind && (!kind.mode || !kind.content(item.contribution.content)))
          throw new Error(
            "Invalid slot contribution content: " + item.contribution.id,
          );
      }
    } catch (error) {
      for (const id of addedSlots) this.definitions.delete(id);
      for (const id of addedAliases) this.contributionAliases.delete(id);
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
        if (this.definitions.get(id) === entry) {
          this.definitions.delete(id);
          for (const alias of entry!.definition.contributionAliases ?? [])
            this.contributionAliases.delete(alias);
        }
      for (const [id, entry] of registeredItems)
        if (this.contributions.get(id) === entry) this.contributions.delete(id);
      undoKinds();
      ++this.revision;
      this.changed();
    };
  }
  /** Derived declarations coexist with explicit IDs; their payload retains the original public identity. */
  project(owner: string, contribution: PluginSlotContribution): () => void {
    return this.register(owner, [], [], [contribution], true);
  }
  /** Read-only kind directory; Native sessions and command capabilities remain separate. */
  catalog(
    ref: import("@yomni/contracts").PluginKindRef,
    projectId = "",
  ): import("@yomni/contracts").PluginSlotCatalogSnapshot {
    const kind = this.kinds.resolve(ref);
    if (
      !kind ||
      [...kind.owners].some(
        (owner) => owner !== "yomni.host" && !this.available(owner, projectId),
      )
    )
      return {
        revision: this.revision,
        contributions: [],
        diagnostics: ["Slot kind unavailable"],
      };
    const diagnostics: string[] = [];
    const contributions = [...this.contributions.values()]
      .filter((item) => {
        if (!this.available(item.owner, projectId)) return false;
        const target = item.contribution.target;
        const slot =
          "slot" in target
            ? this.definitions.get(this.contributionSlot(target.slot))
            : undefined;
        if (
          "slot" in target &&
          (!slot ||
            target.version !== slot.definition.version ||
            !this.available(slot.owner, projectId))
        )
          return false;
        const actualRef =
          "kind" in target
            ? { id: target.kind, version: target.version }
            : slot!.definition.kind;
        const actual = this.kinds.resolve(actualRef);
        if (
          !actual?.ancestors.has(`${ref.id}@${ref.version}`) ||
          [...actual.owners].some(
            (owner) =>
              owner !== "yomni.host" && !this.available(owner, projectId),
          )
        )
          return false;
        if (!actual.content(item.contribution.content)) {
          diagnostics.push(
            "Incompatible contribution: " + item.contribution.id,
          );
          return false;
        }
        return true;
      })
      .sort((a, b) => a.contribution.id.localeCompare(b.contribution.id))
      .map((item) => ({
        id: item.contribution.id,
        owner: item.owner,
        generation: item.generation,
        content: structuredClone(item.contribution.content),
      }));
    return { revision: this.revision, contributions, diagnostics };
  }
  resolve(owner: string, slot: string, context: unknown, projectId: string) {
    const entry = this.definitions.get(slot);
    if (!entry || entry.owner !== owner || !this.available(owner, projectId))
      throw new Error("Slot unavailable");
    const kind = this.kinds.resolve(entry.definition.kind);
    if (
      !kind?.mode ||
      [...kind.owners].some(
        (owner) => owner !== "yomni.host" && !this.available(owner, projectId),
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
            ? this.contributionSlot(target.slot) === slot &&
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
