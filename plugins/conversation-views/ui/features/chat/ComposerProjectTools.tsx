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
import { Button, Input } from "@yomni/ui/primitives";
import { connectorActions, connectorDraft } from "./connector-actions";
import { Settings2 } from "@yomni/ui/icons";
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
  insert: (update: (input: string) => string) => void;
  manage: (page?: string) => void;
}) {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [entries, setEntries] = useState<Entry[]>([]);
  const { preferences, save } = useComposerShortcuts(preferenceKey, entries);
  const [active, setActive] = useState("");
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
  function ready({ instance }: Entry) {
    return (
      !failed &&
      !!instance?.enabled &&
      instance.authState !== "signed-out" &&
      (instance.state === "connected" || instance.onDemand) &&
      instance.tools.length > 0
    );
  }
  function stage(entry: Entry, action?: string) {
    setActive("");
    insert((input) =>
      connectorDraft(
        input,
        entry.label,
        zh,
        action,
        connectorActions(entry.label, entry.instance?.tools ?? [], zh).map(
          ({ label }) => label,
        ),
      ),
    );
  }
  const items = entries.map((entry) => {
    const open = () => {
      setQuery("");
      setActive(entry.id);
    };
    return {
      ...entry,
      configured: !!entry.instance,
      icon: ({ size }: { size?: number }) => mark(entry.brand, size),
      ...(ready(entry)
        ? { run: () => stage(entry), chooseAction: open }
        : { run: open }),
    };
  });
  const entry = entries.find((e) => e.id === active);
  const instance = entry?.instance;
  const usable = entry && ready(entry);
  const actions = usable
    ? connectorActions(entry.label, instance?.tools ?? [], zh).filter(
        ({ name, label }) =>
          (label + " " + name)
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      )
    : [];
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
            usable ? undefined : (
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
              <Input
                label={zh ? "指定操作" : "Choose action"}
                placeholder={zh ? "搜索操作" : "Search actions"}
                value={query}
                onChange={setQuery}
              />
              <div className="composer-connector-actions">
                {actions.map(({ name, label }) => (
                  <Button
                    key={name}
                    variant="quiet"
                    size="small"
                    onClick={() => stage(entry, label)}
                  >
                    {label}
                  </Button>
                ))}
                {!actions.length && (
                  <div role="status">
                    {zh ? "没有匹配的操作" : "No matching actions"}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div role="status">
              {failed
                ? zh
                  ? "无法读取工具，请检查连接。"
                  : "Could not load tools. Check the connection."
                : !instance
                  ? zh
                    ? "连接后即可在对话中使用此服务。"
                    : "Connect to use this service in chat."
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
