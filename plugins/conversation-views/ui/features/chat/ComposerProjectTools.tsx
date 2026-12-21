import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  composerConnectorDirectory,
  useComposerShortcuts,
} from "@yomni/ui-runtime/preference-storage";
import {
  type useApplicationServices,
  createScopedReadCache,
  observeServiceEvents,
} from "@yomni/plugin-sdk/application-clients";
import { ConnectorBrandIcon, WorkspaceShortcuts } from "@yomni/ui";
import { Dialog } from "@yomni/ui/dialog";
import { Button } from "@yomni/ui/primitives";
import type { ComposerContextReference } from "@yomni/contracts";
import { canReferenceConnector } from "@yomni/contracts/connectors-entry";
import { connectorReference, connectorTarget } from "./connector-actions";

type Entry = ReturnType<typeof composerConnectorDirectory>[number];

type ConnectorClient = ReturnType<typeof useApplicationServices>["connectors"];
type Catalog = Awaited<ReturnType<ConnectorClient["catalog"]>>;

// The directory describes connector types. Connected instances and tool
// availability remain session reads, even when two composers share a client.
function observeDirectory(client: ConnectorClient) {
  const cache = createScopedReadCache<Catalog>({
    maxEntries: 8, maxBytes: 2 * 1024 * 1024, ttlMs: 30_000,
    size: rows => JSON.stringify(rows).length * 2,
  });
  const listeners = new Set<() => void>();
  const stop = observeServiceEvents(signal => client.changes(signal), () => {
    cache.clear();
    for (const update of [...listeners]) update();
  });
  return { cache, listeners, stop };
}
const directories = new WeakMap<ConnectorClient, ReturnType<typeof observeDirectory>>();

function mark(name: string, size = 16) {
  return <ConnectorBrandIcon definitionId={name} size={size} />;
}

export function useComposerProjectTools({
  enabled,
  references,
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
  manage: (page?: string) => void;
}) {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const key = JSON.stringify([preferenceKey, projectId, sessionId]);
  const [directory, setDirectory] = useState<{ key: string; rows: Entry[] }>();
  const entries = directory?.key === key ? directory.rows : [];
  const { preferences, save } = useComposerShortcuts(preferenceKey, entries);
  const [active, setActive] = useState("");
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
    const shared = directories.get(connectors) ?? observeDirectory(connectors);
    directories.set(connectors, shared);
    const account = { level: "account" as const, account: preferenceKey };
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void Promise.all([
        shared.cache.read(account, JSON.stringify(scope.projectId), "catalog",
          () => connectors.catalog({ projectId: scope.projectId })),
        connectors.list(scope),
      ])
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
    shared.listeners.add(refresh);
    return () => {
      revision++;
      shared.listeners.delete(refresh);
      if (!shared.listeners.size) {
        directories.delete(connectors);
        shared.stop();
        shared.cache.clear();
      }
    };
  }, [connectors, scope, zh, key, enabled, preferenceKey]);
  function ready({ instance }: Entry) {
    return !failed && canReferenceConnector(instance);
  }
  const inlineChoices = entries.flatMap((item) =>
    item.instance && ready(item)
      ? [
          {
            reference: connectorReference(item.instance.id, item.label),
            icon: mark(item.brand),
            detail: item.detail === "MCP" ? "" : item.detail,
          },
        ]
      : [],
  );
  function describeReference(ref: ComposerContextReference) {
    const target = connectorTarget(ref);
    if (!target) return;
    const item = entries.find((row) => row.instance?.id === target.instance);
    const loading = directory?.key !== key && !failed;
    const unavailable = !item || !ready(item);
    const instance = item?.instance;
    const connected = instance?.state === "connected";
    const count = instance?.tools.length ?? 0;
    const state = connected
      ? zh
        ? "已连接"
        : "Connected"
      : zh
        ? "按需连接"
        : "On demand";
    return {
      icon: mark(item?.brand ?? "", 14),
      label: item?.label ?? ref.title,
      summary:
        unavailable || loading
          ? undefined
          : zh
            ? state + " · " + count + " 个工具"
            : state + " · " + count + (count === 1 ? " tool" : " tools"),
      detail: item?.detail === "MCP" ? undefined : item?.detail,
      action: {
        label: zh ? "打开连接设置" : "Open connection settings",
        run: () =>
          manage(
            instance || loading ? "configure:" + target.instance : undefined,
          ),
      },
      status: loading
        ? zh
          ? "正在检查连接"
          : "Checking connection"
        : unavailable
          ? zh
            ? "请检查连接"
            : "Check the connection"
          : undefined,
    };
  }
  const entry = entries.find((e) => e.id === active);
  const instance = entry?.instance;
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
  const toolbar = (select: (ref: ComposerContextReference) => void) => {
    const items = entries.map((item) => {
      const instance = item.instance;
      const selected =
        instance &&
        references.find(
          (ref) => connectorTarget(ref)?.instance === instance.id,
        );
      return {
        ...item,
        configured: !!instance,
        ...(instance ? { selected: !!selected } : {}),
        icon: ({ size }: { size?: number }) => mark(item.brand, size),
        run: () => {
          if (disabled) return;
          if (selected) select(selected);
          else if (instance && ready(item))
            select(connectorReference(instance.id, item.label));
          else setActive(item.id);
        },
      };
    });
    return !enabled ? null : failed && !items.length ? (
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
            footer={
              <Button size="small" onClick={configure}>
                {instance
                  ? zh
                    ? "管理连接"
                    : "Manage connection"
                  : zh
                    ? "设置连接"
                    : "Set up connection"}
              </Button>
            }
          >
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
          </Dialog>
        )}
      </>
    );
  };
  return { toolbar, describeReference, inlineChoices };
}
