import type { ConnectorInstance } from "@anypal/contracts";

/** Distinguish existing same-name accounts without hiding or altering saved connections. */
export function connectorInstanceLabels(
  instances: readonly ConnectorInstance[],
  zh: boolean,
): ReadonlyMap<string, string> {
  const groups = new Map<string, ConnectorInstance[]>();
  for (const instance of instances) {
    const group = groups.get(instance.name) ?? [];
    group.push(instance);
    groups.set(instance.name, group);
  }
  return new Map(
    [...groups.values()].flatMap((group) =>
      group.map(
        (instance, index) =>
          [
            instance.id,
            group.length > 1
              ? `${instance.name} · ${zh ? "连接" : "Connection"} ${index + 1}`
              : instance.name,
          ] as const,
      ),
    ),
  );
}
