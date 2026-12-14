import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  composerConnectorDirectory,
  useComposerShortcuts,
} from "@yomni/ui-runtime/preference-storage";
import {
  type useApplicationServices,
  observeServiceEvents,
} from "@yomni/plugin-sdk/application-clients";
import { ConnectorBrandIcon, WorkspaceShortcuts } from "@yomni/ui";
import { Dialog } from "@yomni/ui/dialog";
import { Button, Input, Select } from "@yomni/ui/primitives";
import { Plus, Settings2 } from "@yomni/ui/icons";
import "./composer-project-tools.css";

type Entry = ReturnType<typeof composerConnectorDirectory>[number];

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
  const [entries, setEntries] = useState<Entry[]>([]);
  const { preferences, save } = useComposerShortcuts(preferenceKey, entries);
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
          setEntries(composerConnectorDirectory(catalog, instances, zh));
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
    return () => {
      revision++;
      stop();
    };
  }, [connectors, scope, zh, preferenceKey]);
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
        preferences={preferences}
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
