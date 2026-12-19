import { useEffect, useState } from "react";
import type {
  ConnectorCatalogEntry,
  ConnectorInstance,
} from "@yomni/contracts";
import type { ShortcutPreferences } from "@yomni/ui";

export const composerShortcutKey = (accountKey: string, projectId: string) =>
  JSON.stringify(["yomni.composer.connectors.v1", accountKey, projectId || "independent"]);

// The first workspace of a projectless profile used an empty draft scope.
// Both settings and chat now use the independent scope, keeping old pin orders.
function legacyKey(key: string) {
  const [namespace, account, scope] = JSON.parse(key);
  return scope === "independent" ? JSON.stringify([namespace, account, ""]) : null;
}
const eventName = "yomni.composer-shortcuts-changed";

function stored(key: string): ShortcutPreferences | null {
  try {
    const legacy = legacyKey(key);
    const value = JSON.parse(
      localStorage.getItem(key) ?? (legacy && localStorage.getItem(legacy)) ?? "null",
    );
    const ids = (v: unknown): v is string[] =>
      Array.isArray(v) && v.every((x) => typeof x === "string");
    if (ids(value?.order) && ids(value?.pins)) return value;
  } catch {
    /* Fall back to catalog order. */
  }
  return null;
}

interface Entry {
  id: string;
  label: string;
  detail: string;
  brand: string;
  instance?: ConnectorInstance | undefined;
}

export function composerConnectorDirectory(
  catalog: readonly ConnectorCatalogEntry[],
  instances: readonly ConnectorInstance[],
  zh: boolean,
) {
  const result: Entry[] = [];
  const known = new Set<string>();
  function add(
    definition?: ConnectorCatalogEntry,
    instance?: ConnectorInstance,
    primary = true,
  ) {
    const id = (primary && definition?.id) || instance?.id;
    if (!id) return;
    const label =
      instance?.name ??
      (zh ? definition?.locales?.zh?.name : undefined) ??
      definition!.name;
    const detail =
      (zh ? definition?.locales?.zh?.description : undefined) ??
      definition?.description ??
      instance?.description ??
      "MCP";
    result.push({
      id,
      label,
      detail,
      brand: definition?.id ?? instance?.definitionId ?? "",
      instance,
    });
    if (instance) known.add(instance.id);
  }
  for (const definition of catalog) {
    if (definition.connection.type !== "mcp" || !definition.available) continue;
    const matches = instances.filter((i) => i.definitionId === definition.id);
    add(definition, matches[0]);
    for (const extra of matches.slice(1)) add(definition, extra, false);
  }
  for (const instance of instances)
    if (instance.connectionType === "mcp" && !known.has(instance.id))
      add(undefined, instance);
  return result;
}

export function useComposerShortcuts(
  key: string,
  items: readonly { id: string }[],
) {
  const [state, sync] = useState(() => ({ key, value: stored(key) }));
  useEffect(() => {
    const refresh = () => {
      const value = stored(key);
      sync((current) => current.key === key && JSON.stringify(current.value) === JSON.stringify(value)
        ? current
        : { key, value });
    };
    const external = (e: StorageEvent) => {
      if (!e.key || e.key === key) refresh();
    };
    const local = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.key === key) refresh();
    };
    window.addEventListener("storage", external);
    window.addEventListener(eventName, local);
    refresh();
    return () => {
      window.removeEventListener("storage", external);
      window.removeEventListener(eventName, local);
    };
  }, [key]);
  function save(value: ShortcutPreferences | null) {
    try {
      const legacy = legacyKey(key);
      if (value) localStorage.setItem(key, JSON.stringify(value));
      else localStorage.removeItem(key);
      if (legacy) localStorage.removeItem(legacy);
      window.dispatchEvent(new CustomEvent(eventName, { detail: { key } }));
      return true;
    } catch {
      sync({ key, value });
      return false;
    }
  }
  const preferences = (key === state.key ? state.value : stored(key)) ?? {
    order: [],
    pins: items.slice(0, 2).map((i) => i.id),
  };
  return { preferences, save };
}
