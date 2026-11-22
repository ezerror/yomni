import type { PluginPermissionDefinition } from "@yomni/contracts";

/** Activation-owned permissions keep their IDs when provider implementations change. */
export class PermissionRegistry {
  describe() {
    return structuredClone([...this.definitions.values()]);
  }
  private readonly definitions = new Map<
    string,
    { owner: string; definition: PluginPermissionDefinition }
  >();
  define(
    owner: string,
    definitions: readonly PluginPermissionDefinition[],
  ): () => void {
    const values = structuredClone(definitions);
    for (const d of values) {
      if (this.definitions.has(d.id) || !d.title || !d.description)
        throw new Error("Invalid or duplicate permission: " + d.id);
    }
    if (new Set(values.map((d) => d.id)).size !== values.length)
      throw new Error("Duplicate permissions");
    for (const d of values)
      this.definitions.set(d.id, { owner, definition: d });
    return () => {
      for (const d of values)
        if (this.definitions.get(d.id)?.definition === d)
          this.definitions.delete(d.id);
    };
  }
  get(id: string): PluginPermissionDefinition | undefined {
    const d = this.definitions.get(id);
    return d && structuredClone(d.definition);
  }
  owner(id: string): string | undefined {
    return this.definitions.get(id)?.owner;
  }
}
