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
import type { ComposerContextReference } from "@yomni/contracts";
import { canReferenceConnector } from "@yomni/contracts/connectors-entry";
import {
  connectorActions,
  connectorTarget,
  selectConnector,
} from "./connector-actions";
import { Settings2 } from "@yomni/ui/icons";
import "./composer-project-tools.css";

type Entry = ReturnType<typeof composerConnectorDirectory>[number];

function mark(name: string, size = 16) {
  return <ConnectorBrandIcon definitionId={name} size={size} />;
}

export function useComposerProjectTools({
  enabled,
  references,
  change,
  connectors,
  preferenceKey,
  projectId,
  sessionId,
  disabled,
  manage,
}: {
  connectors: ReturnType<typeof useApplicationServices>["connectors"];
  preferenceKey: string;
  projectId: string | undefined;
  sessionId: string | undefined;
  enabled: boolean;
  disabled: boolean;
  references: readonly ComposerContextReference[];
  change: (references: readonly ComposerContextReference[]) => void;
  manage: (page?: string) => void;
}) {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const key = JSON.stringify([preferenceKey, projectId, sessionId]);
  const [directory, setDirectory] = useState<{ key: string; rows: Entry[] }>();
  const entries = directory?.key === key ? directory.rows : [];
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
    setActive("");
    setFailed(false);
    if (!enabled) return;
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void Promise.all([connectors.catalog(scope), connectors.list(scope)])
        .then(([catalog, instances]) => {
          if (revision !== current) return;
          setFailed(false);
          setDirectory({
            key,
            rows: composerConnectorDirectory(catalog, instances, zh),
          });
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
  }, [connectors, scope, zh, key, enabled]);
  function ready({ instance }: Entry) {
    return !failed && canReferenceConnector(instance);
  }
  function open(item: Entry) {
    setQuery("");
    setActive(item.id);
  }
  function stage(item: Entry, tool?: string) {
    if (disabled || !item.instance || !ready(item)) return;
    setActive("");
    change(selectConnector(references, item.instance.id, item.label, tool));
  }
  const items = entries.map((item) => {
    const selected =
      item.instance &&
      references.find(
        (ref) => connectorTarget(ref)?.instance === item.instance!.id,
      );
    return {
      ...item,
      configured: !!item.instance,
      ...(item.instance ? { selected: !!selected } : {}),
      icon: ({ size }: { size?: number }) => mark(item.brand, size),
      run: () => {
        if (disabled) return;
        if (selected) change(references.filter((ref) => ref !== selected));
        else if (ready(item)) stage(item);
        else open(item);
      },
      ...(ready(item) ? { chooseAction: () => open(item) } : {}),
    };
  });
  function describeReference(ref: ComposerContextReference) {
    const target = connectorTarget(ref);
    if (!target) return;
    const item = entries.find((row) => row.instance?.id === target.instance);
    const selected = target.tool;
    const action =
      selected && item?.instance
        ? connectorActions(item.label, item.instance.tools, zh).find(
            (a) => a.name === selected,
          )
        : undefined;
    const loading = directory?.key !== key && !failed;
    const unavailable = !item || !ready(item) || (selected && !action);
    return {
      icon: mark(item?.brand ?? "", 14),
      label: item?.label ?? ref.title,
      detail: action?.label,
      requiresPrompt: true,
      status: loading
        ? zh
          ? "正在检查连接"
          : "Checking connection"
        : unavailable
          ? zh
            ? "请检查连接或重新选择操作"
            : "Check connection or choose another action"
          : undefined,
      edit: () => (item ? open(item) : manage()),
    };
  }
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
  const toolbar = !enabled ? null : failed && !items.length ? (
    <Button variant="quiet" size="small" onClick={() => manage()}>
      {zh ? "管理连接器" : "Manage connectors"}
    </Button>
  ) : (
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
                {!query.trim() && (
                  <Button
                    type="button"
                    variant="quiet"
                    size="small"
                    onClick={() => stage(entry)}
                  >
                    {zh ? "自动选择操作" : "Choose automatically"}
                  </Button>
                )}
                {actions.map(({ name, label }) => (
                  <Button
                    key={name}
                    variant="quiet"
                    size="small"
                    onClick={() => stage(entry, name)}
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
  return { toolbar, describeReference };
}
