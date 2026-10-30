import type { PluginAccessDefinition } from "@anypal/contracts";

/** Shared presentation helpers; operation effects and targets stay with their provider. */
export function accessGroup(id: string, title: string, zhTitle: string) {
  return { id, title, locales: { zh: { title: zhTitle } } };
}

/** Access identifiers use manifest syntax; service method names keep their own casing. */
export function accessOperationId(
  namespace: string,
  operation: string,
): string {
  return `${namespace}.${operation.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

export type AccessDescription = readonly [
  title: string,
  description: string,
  zhTitle: string,
  zhDescription: string,
];

export function describeAccess(
  group: ReturnType<typeof accessGroup>,
  [title, description, zhTitle, zhDescription]: AccessDescription,
): Pick<PluginAccessDefinition, "group" | "title" | "description" | "locales"> {
  return {
    group,
    title,
    description,
    locales: { zh: { title: zhTitle, description: zhDescription } },
  };
}
