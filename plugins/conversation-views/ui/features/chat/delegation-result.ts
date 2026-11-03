/** Both the public delegation snapshot and the older wrapped snapshot are supported.
 * The card must still verify the child transcript's parent and originating tool call. */
export function delegationResultId(output: unknown): string | undefined {
  if (!output || typeof output !== "object" || Array.isArray(output)) return;
  const value = output as Record<string, unknown>;
  const child =
    value.child &&
    typeof value.child === "object" &&
    !Array.isArray(value.child)
      ? (value.child as Record<string, unknown>)
      : value;
  return typeof child.id === "string" && child.id ? child.id : undefined;
}
