import { legacyUiPosition } from "@yomni/contracts";
import { ServiceError } from "../service-channel";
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

function isPresentation(kind: ReturnType<KindRegistry["resolve"]>): boolean {
  // Renderer slots carry data records, but their verified frontend can mount before the backend starts.
  return (
    kind?.mode === "ui" || kind?.ancestors.has("yomni.ui.renderer@1") === true
  );
}

export interface SlotMatch {
  owner: string;
  contribution: PluginSlotContribution;
  generation: number;
  /** Only UiRegistry can attach an admitted executable presenter. */
  presentation?: {
    role: import("@yomni/contracts").PluginUiDescriptor["slot"];
    legacy: boolean;
  };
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
  // Index candidates, never the result of a scope/permission check. A
  // projected renderer and a data contribution can share the same ID.
  private descriptors?: Map<string, SlotMatch[]> | undefined;
  private descriptorCandidates(id: string) {
    if (!this.descriptors) {
      const index = new Map<string, SlotMatch[]>();
      for (const item of this.contributions.values()) {
        const descriptor = item.contribution.content.descriptor as { id?: unknown } | undefined;
        if (typeof descriptor?.id !== "string") continue;
        const group = index.get(descriptor.id);
        if (group) group.push(item);
        else index.set(descriptor.id, [item]);
      }
      this.descriptors = index;
    }
    return this.descriptors.get(id) ?? [];
  }
  private changed(): void {
    this.descriptors = undefined;
    for (const listener of this.listeners) listener();
  }
  revision = 0;
  constructor(
    private readonly available: (
      owner: string,
      projectId: string,
      presentation: boolean,
    ) => boolean,
  ) {
    registerBuiltinKinds(this.kinds);
  }
  owner(slot: string): string | undefined {
    return this.definitions.get(slot)?.owner;
  }
  hasPresentation(slot: string): boolean {
    const definition = this.definitions.get(slot)?.definition;
    return !!definition && isPresentation(this.kinds.resolve(definition.kind));
  }
  /** Conservative negative index. Never short-circuit a possible binding:
   * inactive, conditional and even invalid contributions keep their outlet live. */
  emptyUiSlots(projectId = ""): string[] {
    const targeted = new Set<string>();
    const kinds = new Set<string>();
    for (const { contribution, presentation } of this.contributions.values()) {
      const target = contribution.target;
      if ("slot" in target) targeted.add(this.contributionSlot(target.slot));
      else kinds.add(target.kind + "@" + target.version);
      if (presentation?.legacy) kinds.add(presentation.role + "@1");
    }
    const empty: string[] = [];
    for (const [slot, { definition, owner }] of this.definitions) {
      if (targeted.has(slot)) continue;
      const kind = this.kinds.resolve(definition.kind);
      if (!kind || !isPresentation(kind) || !this.available(owner, projectId, true)) continue;
      if (![...kind.ancestors].some(ref => kinds.has(ref))) empty.push(slot);
    }
    return empty;
  }
  matchesTarget(
    slot: string,
    target: PluginSlotContribution["target"],
    definition = this.definitions.get(slot)?.definition,
  ): boolean {
    if (!definition) return false;
    return "slot" in target
      ? this.contributionSlot(target.slot) === slot &&
          target.version === definition.version
      : this.kinds
          .resolve(definition.kind)
          ?.ancestors.has(`${target.kind}@${target.version}`) === true;
  }
  watchRenderer(
    target: { slot: string; version: number },
    bind: (
      role: import("@yomni/contracts").PluginUiDescriptor["slot"],
    ) => () => void,
  ) {
    let current: PluginSlotDefinition | undefined;
    let currentRole:
      | import("@yomni/contracts").PluginUiDescriptor["slot"]
      | undefined;
    let remove: (() => void) | undefined;
    const refresh = () => {
      const next = this.definitions.get(target.slot)?.definition;
      const kind =
        next?.version === target.version
          ? this.kinds.resolve(next.kind)
          : undefined;
      const role =
        next && kind
          ? next.presentation
            ? (`yomni.${next.presentation}` as const)
            : kind.ancestors.has("yomni.ui.renderer@1")
              ? "yomni.ui.inline"
              : undefined
          : undefined;
      if (current === next && currentRole === role) return;
      current = next;
      currentRole = role;
      const release = remove;
      remove = undefined;
      release?.();
      if (role) remove = bind(role);
    };
    refresh();
    const stop = this.subscribe(() => {
      // A renderer rejected on a later provider installation cannot break that provider's registration.
      try {
        refresh();
      } catch (error) {
        console.warn("[plugins:slot-renderer]", target.slot, error);
      }
    });
    return () => {
      stop();
      remove?.();
    };
  }
  private contributionSlot(slot: string): string {
    return this.definitions.has(slot)
      ? slot
      : (this.contributionAliases.get(slot) ?? slot);
  }
  private acceptsContent(
    item: SlotMatch,
    kind: NonNullable<ReturnType<KindRegistry["resolve"]>>,
  ) {
    if (!item.presentation) return kind.content(item.contribution.content);
    if (kind.ancestors.has("yomni.ui.descriptor@1"))
      return kind.content({ descriptor: item.contribution.content.descriptor });
    if (kind.ancestors.has("yomni.ui.renderer@1"))
      return kind.content(item.contribution.content);
    // A UI slot can host both ordinary component records and explicitly bound portable renderers.
    return !!this.kinds
      .resolve({ id: "yomni.ui.renderer", version: 1 })
      ?.content(item.contribution.content);
  }
  register(
    owner: string,
    kinds: readonly PluginKindDefinition[],
    slots: readonly PluginSlotDefinition[],
    contributions: readonly PluginSlotContribution[],
    presentation?: SlotMatch["presentation"],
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
          (!presentation && this.contributions.has(value.id)) ||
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
        const key = presentation ? Symbol(value.id) : value.id;
        this.contributions.set(key, {
          owner,
          contribution: structuredClone(value),
          generation: ++this.generation,
          ...(presentation ? { presentation } : {}),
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
        if (kind && (!kind.mode || !this.acceptsContent(item, kind)))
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
  project(
    owner: string,
    contribution: PluginSlotContribution,
    role: import("@yomni/contracts").PluginUiDescriptor["slot"],
    legacy: boolean,
  ): () => void {
    return this.register(owner, [], [], [contribution], { role, legacy });
  }
  /** Read-only kind directory; Native sessions and command capabilities remain separate. */
  catalog(
    ref: import("@yomni/contracts").PluginKindRef,
    projectId = "",
    descriptorId?: string,
  ): import("@yomni/contracts").PluginSlotCatalogSnapshot {
    const kind = this.kinds.resolve(ref);
    const presentation = isPresentation(kind);
    if (
      !kind ||
      [...kind.owners].some(
        (owner) => owner !== "yomni.host" && !this.available(owner, projectId, presentation),
      )
    )
      return {
        revision: this.revision,
        contributions: [],
        diagnostics: ["Slot kind unavailable"],
      };
    const diagnostics: string[] = [];
    const candidates = descriptorId === undefined
      ? [...this.contributions.values()]
      : this.descriptorCandidates(descriptorId);
    const contributions = candidates
      .filter((item) => {
        if (!this.available(item.owner, projectId, presentation)) return false;
        const target = item.contribution.target;
        if (
          item.presentation &&
          ref.version === 1 &&
          (ref.id === "yomni.ui.descriptor" ||
            (ref.id === item.presentation.role &&
              "slot" in target &&
              legacyUiPosition(target.slot) === ref.id))
        ) {
          // Old catalogs also described executable providers before a page owner was loaded.
          return true;
        }
        const slot =
          "slot" in target
            ? this.definitions.get(this.contributionSlot(target.slot))
            : undefined;
        if (
          "slot" in target &&
          (!slot ||
            target.version !== slot.definition.version ||
            !this.available(slot.owner, projectId, this.hasPresentation(slot.definition.id)))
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
              owner !== "yomni.host" &&
              !this.available(owner, projectId, isPresentation(actual)),
          )
        )
          return false;
        if (!this.acceptsContent(item, actual)) {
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
  catalogSlot(
    slot: string,
    version: number,
    projectId = "",
  ): import("@yomni/contracts").PluginSlotCatalogSnapshot {
    const entry = this.definitions.get(slot);
    if (
      !entry ||
      entry.definition.version !== version ||
      !this.available(entry.owner, projectId, this.hasPresentation(slot))
    )
      return {
        revision: this.revision,
        contributions: [],
        diagnostics: ["Slot unavailable"],
      };
    const { matches, diagnostics } = this.matchSlot(entry, slot, projectId);
    return {
      revision: this.revision,
      diagnostics,
      contributions: matches.map(({ owner, generation, contribution }) => ({
        id: contribution.id,
        owner,
        generation,
        content: structuredClone(contribution.content),
      })),
    };
  }
  resolve(owner: string, slot: string, context: unknown, projectId: string) {
    const entry = this.definitions.get(slot);
    if (
      !entry ||
      entry.owner !== owner ||
      !this.available(owner, projectId, this.hasPresentation(slot))
    ) {
      // A nested slot can start before its owner is ready. Preserve the same
      // retryable failure as a direct mount across both IPC transports.
      throw new ServiceError("UNAVAILABLE", "Slot unavailable");
    }
    const kind = this.kinds.resolve(entry.definition.kind);
    if (kind && !kind.context(context)) throw new Error("Invalid slot context");
    return this.matchSlot(entry, slot, projectId);
  }
  private matchSlot(
    entry: { owner: string; definition: PluginSlotDefinition },
    slot: string,
    projectId: string,
  ) {
    const kind = this.kinds.resolve(entry.definition.kind);
    const presentation = isPresentation(kind);
    if (
      !kind?.mode ||
      [...kind.owners].some(
        (owner) => owner !== "yomni.host" && !this.available(owner, projectId, presentation),
      )
    )
      return {
        mode: "data" as const,
        matches: [],
        diagnostics: ["Slot kind unavailable"],
      };

    const diagnostics: string[] = [];
    const matches = [...this.contributions.values()]
      .filter((item) => {
        const target = item.contribution.target;
        const matching = this.matchesTarget(slot, target, entry.definition);
        const legacyKind =
          item.presentation?.legacy &&
          kind.ancestors.has(item.presentation.role + "@1");
        if (
          (!matching && !legacyKind) ||
          !this.available(item.owner, projectId, presentation)
        )
          return false;
        if (
          item.presentation &&
          !legacyKind &&
          !entry.definition.presentation &&
          !legacyUiPosition(slot) &&
          !kind.ancestors.has("yomni.ui.renderer@1")
        )
          return false;
        if (!this.acceptsContent(item, kind)) {
          diagnostics.push(
            "Incompatible contribution: " + item.contribution.id,
          );
          return false;
        }
        return true;
      })
      .sort((a, b) => a.contribution.id.localeCompare(b.contribution.id));
    const directIds = new Set(
      matches
        .filter((item) => !item.presentation?.legacy)
        .map((item) => item.contribution.id),
    );
    return {
      mode: kind.mode,
      matches: matches.filter(
        (item) =>
          !item.presentation?.legacy || !directIds.has(item.contribution.id),
      ),
      diagnostics,
    };
  }
}
