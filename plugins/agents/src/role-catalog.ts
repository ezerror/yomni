import type { DelegateDefinition } from "@yomni/contracts";

/** Use the host's frozen roles, not the current editable library. */
export function describeRoles(roles: readonly DelegateDefinition[]) {
  return roles.map(({ id, name, prompt, tools }) => ({
    id,
    name,
    instructions: prompt,
    tools: tools ?? "read-only",
  }));
}
