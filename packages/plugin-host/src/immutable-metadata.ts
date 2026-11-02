/** Freeze isolated JSON metadata without granting authority to caller-owned objects. */
export function immutableMetadata<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) immutableMetadata(child);
    Object.freeze(value);
  }
  return value;
}
