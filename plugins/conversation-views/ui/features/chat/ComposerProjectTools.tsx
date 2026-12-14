import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ConnectorCatalogEntry,
  ConnectorInstance,
} from "@yomni/contracts";
import {
  type useApplicationServices,
  observeServiceEvents,
} from "@yomni/plugin-sdk/application-clients";
import {
  ConnectorBrandIcon,
  WorkspaceShortcuts,
  type ShortcutPreferences,
} from "@yomni/ui";
import { Dialog } from "@yomni/ui/dialog";
import { Button, Input, Select } from "@yomni/ui/primitives";
import { Plus, Settings2 } from "@yomni/ui/icons";
import "./composer-project-tools.css";

function stored(key: string): ShortcutPreferences | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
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

function directory(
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

function mark(name: string, size = 16) {
  return <ConnectorBrandIcon definitionId={name} size={size} />;
}

export function ComposerProjectTools({
  connectors,
  preferenceKey,
  projectId,
  sessionId,
  insert,
  manage,
}: {
  connectors: ReturnType<typeof useApplicationServices>["connectors"];
  preferenceKey: string;
  projectId: string | undefined;
  sessionId: string | undefined;
  insert: (text: string) => void;
  manage: (page?: string) => void;
}) {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [preferences, setPreferences] = useState(() => stored(preferenceKey));
  const [entries, setEntries] = useState<Entry[]>([]);
  const [active, setActive] = useState("");
  const [tool, setTool] = useState("");
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState(false);
  const scope = useMemo(
    () => ({
      projectId: projectId ?? null,
      ...(sessionId ? { sessionId } : {}),
    }),
    [projectId, sessionId],
  );
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void Promise.all([connectors.catalog(scope), connectors.list(scope)])
        .then(([catalog, instances]) => {
          if (revision !== current) return;
          setFailed(false);
          setEntries(directory(catalog, instances, zh));
        })
        .catch(() => {
          if (current === revision) setFailed(true);
        });
    };
    refresh();
    const stop = observeServiceEvents(
      (signal) => connectors.changes(signal),
      refresh,
    );
    const sync = (e: StorageEvent) => {
      if (e.key === preferenceKey) setPreferences(stored(preferenceKey));
    };
    window.addEventListener("storage", sync);
    return () => {
      revision++;
      stop();
      window.removeEventListener("storage", sync);
    };
  }, [connectors, scope, zh, preferenceKey]);
  function save(value: ShortcutPreferences | null) {
    setPreferences(value);
    try {
      if (value) localStorage.setItem(preferenceKey, JSON.stringify(value));
      else localStorage.removeItem(preferenceKey);
    } catch {
      /* Retain the current draft's preferences in memory. */
    }
  }
  const items = useMemo(
    () =>
      entries.map((entry) => ({
        ...entry,
        configured: !!entry.instance,
        icon: ({ size }: { size?: number }) => mark(entry.brand, size),
        run: () => {
          setTool("");
          setQuery("");
          setActive(entry.id);
        },
      })),
    [entries],
  );
  const entry = entries.find((e) => e.id === active);
  const instance = entry?.instance;
  const tools = instance?.tools ?? [];
  const usable =
    !failed &&
    instance?.enabled &&
    instance.authState !== "signed-out" &&
    (instance.state === "connected" || instance.onDemand) &&
    tools.length > 0;
  const chosen = tools.includes(tool) ? tool : tools[0];
  function configure() {
    setActive("");
    manage(
      instance
        ? "configure:" + instance.id
        : entry
          ? "add:" + entry.id
          : undefined,
    );
  }
  function stage() {
    if (!entry || !usable || !chosen) return;
    // Use the exact human-readable tool title provided by the MCP catalog.
    const title = entry.label + " / " + chosen;
    insert(
      (zh ? "使用「" + title + "」：" : "Use “" + title + "”: ") + query.trim(),
    );
    setActive("");
  }
  if (failed && !items.length)
    return (
      <Button variant="quiet" size="small" onClick={() => manage()}>
        {zh ? "管理连接器" : "Manage connectors"}
      </Button>
    );
  return (
    <>
      <WorkspaceShortcuts
        items={items}
        locale={i18n.language}
        manage={() => manage()}
        onChange={save}
        preferences={
          preferences ?? {
            order: [],
            pins: items.slice(0, 2).map((item) => item.id),
          }
        }
      />
      {entry && (
        <Dialog
          open
          title={entry.label}
          icon={mark(entry.brand, 18)}
          size="compact"
          className="composer-connector-dialog"
          onOpenChange={(open) => {
            if (!open) setActive("");
          }}
          footerStart={
            usable ? (
              <Button variant="quiet" size="small" onClick={configure}>
                <Settings2 size={14} />
                {zh ? "管理连接" : "Manage"}
              </Button>
            ) : undefined
          }
          footer={
            usable ? (
              <Button size="small" onClick={stage}>
                <Plus size={14} />
                {zh ? "加入草稿" : "Add to draft"}
              </Button>
            ) : (
              <Button size="small" onClick={configure}>
                {instance
                  ? zh
                    ? "管理连接"
                    : "Manage connection"
                  : zh
                    ? "设置连接"
                    : "Set up connection"}
              </Button>
            )
          }
        >
          {usable ? (
            <div className="composer-connector-fields">
              <Select
                label={zh ? "MCP 工具" : "MCP tool"}
                value={chosen ?? ""}
                options={tools.map((name) => ({ label: name, value: name }))}
                onValueChange={setTool}
              />
              <Input
                label={zh ? "链接或任务" : "Link or task"}
                placeholder={
                  zh ? "粘贴链接或描述任务" : "Paste a link or describe a task"
                }
                value={query}
                onChange={setQuery}
              />
            </div>
          ) : (
            <div role="status">
              {failed
                ? zh
                  ? "无法读取工具，请检查连接。"
                  : "Could not load tools. Check the connection."
                : !instance
                  ? zh
                    ? "连接后可选择工具并加入当前草稿。"
                    : "Connect to choose tools for this draft."
                  : !instance.enabled
                    ? zh
                      ? "请先在连接设置中启用此服务。"
                      : "Enable this service in connection settings."
                    : instance.authState === "signed-out"
                      ? zh
                        ? "请先登录此服务。"
                        : "Sign in to this service first."
                      : zh
                        ? "请检查连接并刷新可用工具。"
                        : "Check the connection and refresh its tools."}
            </div>
          )}
        </Dialog>
      )}
    </>
  );
}
