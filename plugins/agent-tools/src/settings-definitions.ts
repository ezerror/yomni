import type { ToolDefinition } from "@anypal/contracts";

/** The directory copies static declarations and validates detached catalog definitions. */
export class SettingsDefinitions {
  private readonly snapshots = new WeakMap<ToolDefinition, ToolDefinition>();

  get(definition: ToolDefinition): ToolDefinition {
    let snapshot = this.snapshots.get(definition);
    if (!snapshot) {
      snapshot = freeze(structuredClone(definition));
      this.snapshots.set(definition, snapshot);
    }
    // Internal sharing is immutable; the ordinary clone service still detaches
    // every caller's result, including its nested schema and presentation data.
    return snapshot;
  }
}

function freeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    for (const child of Object.values(value)) freeze(child, seen);
    Object.freeze(value);
  }
  return value;
}
