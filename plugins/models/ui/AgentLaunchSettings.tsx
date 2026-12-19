import {
  useCallback,
  useEffect,
  type ReactNode,
  type RefObject,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  AgentConnection,
  AgentLaunchApprovalMode,
  AgentLaunchCatalog,
  AgentLaunchCatalogItem,
  AgentLaunchPreferences,
  AgentLaunchSurface,
  ConnectionAdapterDescriptor,
} from "@yomni/contracts/model-cli";
import {
  observeServiceEvents,
  useApplicationServices,
} from "@yomni/plugin-sdk/application-clients";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Plus,
  RefreshCw,
  Shield,
} from "@yomni/ui/icons";
import { Menu } from "@yomni/ui/menu";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { ModelOptionGroup } from "@yomni/ui/model-controls";
import { Button, IconButton, Select, Switch } from "@yomni/ui/primitives";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  Form,
  FormItem,
  requestSettingsNavigation,
  SettingsEmptyState,
  SettingsPage,
  SettingsPanel,
  SettingsSurface,
} from "@yomni/ui/settings";
import { AgentConnectionEditor } from "./AgentConnectionEditor";
import { AgentLaunchEditor, withAgentOverride } from "./AgentLaunchEditor";
import { AgentLaunchModels, matchesEngine } from "./AgentLaunchModels";
import { needsLaunchDiscovery, projectLaunchAvailability } from "./agent-launch-availability";
import { type AgentLaunchCopy, useAgentLaunchCopy } from "./agent-launch-copy";
import { useModelProfiles } from "./useModelProfiles";
import {
  type ModelSettingsNavigation,
  modelTarget,
  modelsPage,
} from "./settings-navigation";
import "./agent-launch-settings.css";

const approvalModes = ["own", "ask", "smart", "full"] as const;
const surfaces = ["chat", "terminal"] as const;

function canLaunch(agent: AgentLaunchCatalogItem) {
  return (
    agent.enabled &&
    (agent.surface === "chat" ? agent.chatReady : agent.terminalReady)
  );
}

export function AgentLaunchSettings({
  initialPage,
  onNavigateSettings,
}: ModelSettingsNavigation) {
  const target = modelTarget(initialPage);
  const { connections, models } = useApplicationServices();
  const copy = useAgentLaunchCopy();
  const [rawCatalog, setCatalog] = useState<AgentLaunchCatalog>();
  const { enabledProfiles, refresh: refreshProfiles } = useModelProfiles();
  const catalog = useMemo(
    () => rawCatalog && projectLaunchAvailability(rawCatalog, enabledProfiles),
    [rawCatalog, enabledProfiles],
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"unavailable" | "saveFailed">();
  const [editor, setEditor] = useState<string>();
  const [chatEditor, setChatEditor] = useState<{
    adapter: ConnectionAdapterDescriptor;
    connection: AgentConnection | null;
  }>();
  const [fullAccess, setFullAccess] = useState<{
    preferences: AgentLaunchPreferences;
    afterSave?: () => void;
  }>();
  const lock = useRef(false);
  const [linked, setLinked] = useState<readonly AgentConnection[]>();
  const listRevision = useRef(0);
  const refreshLinked = useCallback(async () => {
    const revision = ++listRevision.current;
    try {
      const next = await connections.list();
      if (revision !== listRevision.current) return;
      setLinked(next);
      return next;
    } catch (cause) {
      if (revision !== listRevision.current) return;
      setLinked(undefined);
      console.warn("Could not load engine connections", cause);
      setError("unavailable");
    }
  }, [connections]);
  const load = useCallback(
    async (reason: "open" | "refresh" | "change") => {
      if (lock.current) return;
      lock.current = true;
      if (reason !== "change") setLoading(true);
      setError(undefined);
      try {
        if (reason !== "refresh") {
          const [current, rows] = await Promise.all([
            connections.launchCatalog({ refresh: false }),
            refreshLinked(),
          ]);
          if (reason === "change" || !rows || !needsLaunchDiscovery(current, rows)) {
            setCatalog(current);
            return;
          }
        }
        // Forced discovery may add connections, so read the list after it.
        setCatalog(await connections.launchCatalog({ refresh: true }));
        await refreshLinked();
      } catch (cause) {
        console.warn("Agent launch catalog is unavailable", cause);
        setError("unavailable");
      } finally {
        lock.current = false;
        setLoading(false);
      }
    },
    [connections, refreshLinked],
  );
  useEffect(() => {
    void load("open");
    return observeServiceEvents(
      (signal) => connections.discoveryChanges({ signal }),
      () => void load("change"),
    );
  }, [connections, load]);
  const refreshChatRoutes = useCallback(() => {
    void refreshProfiles().catch((error: unknown) =>
      console.warn("Agent launch chat routes are unavailable", error),
    );
  }, [refreshProfiles]);
  useEffect(
    () =>
      observeServiceEvents(
        (signal) => models.subscribe({ signal }),
        () => {
          refreshChatRoutes();
          void refreshLinked();
        },
      ),
    [models, refreshChatRoutes, refreshLinked],
  );

  async function save(
    preferences: AgentLaunchPreferences,
    afterSave?: () => void,
  ) {
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    setError(undefined);
    try {
      setCatalog(await connections.saveLaunchPreferences(preferences));
      await refreshLinked();
      afterSave?.();
      setFullAccess(undefined);
    } catch (cause) {
      console.warn("Agent launch settings could not be saved", cause);
      setError("saveFailed");
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  async function configureChat(
    agent: AgentLaunchCatalogItem,
    connection?: AgentConnection,
  ) {
    if (!agent.adapterId || lock.current) return;
    lock.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const adapters = await connections.adapters();
      const adapter = adapters.find(({ id }) => id === agent.adapterId);
      if (!adapter) throw new Error("Chat adapter unavailable");
      setEditor(undefined);
      setChatEditor({
        adapter: { ...adapter, executable: agent.executable },
        connection: connection ?? null,
      });
    } catch (cause) {
      console.warn("Could not open the agent model connection", cause);
      setError("unavailable");
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  const busy = loading || saving;
  const preferences = catalog?.preferences;
  const installed =
    catalog?.agents.filter((agent) => agent.installed || agent.chatReady) ?? [];
  const available =
    catalog?.agents.filter((agent) => !agent.installed && !agent.chatReady) ??
    [];
  const edited = catalog?.agents.find((agent) => agent.id === editor);
  const openEditor = (id: string) => {
    setError(undefined);
    setEditor(id);
  };
  const source = linked?.find(({ id }) => id === target.connectionId);
  const selected =
    source && catalog?.agents.find((agent) => matchesEngine(agent, source));
  const selectedRow = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected?.id) selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [selected?.id, initialPage]);
  const openModels = (id: string) => {
    onNavigateSettings?.(
      "models",
      id === target.connectionId
        ? modelsPage(id, target.query, target.filter)
        : modelsPage(id),
    );
  };
  const modelAction = (agent: AgentLaunchCatalogItem) => {
    if (!agent.adapterId || !linked) return null;
    const matches = linked.filter((connection) =>
      matchesEngine(agent, connection),
    );
    if (!matches.length && !agent.installed && agent !== edited) return null;
    return (
      <AgentLaunchModels
        agent={agent}
        copy={copy}
        connections={matches}
        busy={busy}
        onOpen={(connection) => {
          if (connection && onNavigateSettings) {
            openModels(connection.id);
          } else {
            requestSettingsNavigation(
              () => void configureChat(agent, connection),
            );
          }
        }}
      />
    );
  };

  return (
    <SettingsSurface className="agent-launch-settings">
      <SettingsPage
        title={copy("title")}
        actions={
          <>
            {target.connectionId && onNavigateSettings && (
              <Button
                size="small"
                variant="quiet"
                onClick={() => openModels(target.connectionId!)}
              >
                <ArrowLeft size={14} />
                {copy("backToModels")}
              </Button>
            )}
            <Button
              size="small"
              variant="primary"
              disabled={busy || !catalog}
              onClick={() => openEditor("")}
            >
              <Plus size={15} />
              {copy("add")}
            </Button>
          </>
        }
      >
        {error && <DialogNotice tone="error">{copy(error)}</DialogNotice>}
        {preferences && catalog && (
          <SettingsPanel
            title={copy("defaults")}
            variant="preferences"
            className="agent-launch-defaults"
          >
            <Form>
              <FormItem label={copy("defaultEngine")} variant="inline">
                <Select
                  label={copy("defaultEngine")}
                  width="compact"
                  value={preferences.defaultAgentId ?? "auto"}
                  disabled={busy}
                  options={[
                    { value: "auto", label: copy("automatic") },
                    ...catalog.agents
                      .filter(
                        (agent) =>
                          canLaunch(agent) ||
                          agent.id === preferences.defaultAgentId,
                      )
                      .map((agent) => ({
                        value: agent.id,
                        label: agent.name,
                        disabled: !canLaunch(agent),
                      })),
                  ]}
                  onValueChange={(id) =>
                    void save({
                      ...preferences,
                      defaultAgentId: id === "auto" ? null : id,
                    })
                  }
                />
              </FormItem>
              <FormItem label={copy("openWith")} variant="inline">
                <ModelOptionGroup
                  label={copy("openWith")}
                  value={preferences.defaultSurface}
                  options={surfaces.map((value) => ({
                    value,
                    label: copy(value),
                  }))}
                  disabled={busy}
                  onValueChange={(value) =>
                    void save({
                      ...preferences,
                      defaultSurface: value as AgentLaunchSurface,
                    })
                  }
                />
              </FormItem>
              <FormItem label={copy("approval")} variant="inline">
                <Select
                  label={copy("approval")}
                  width="compact"
                  value={preferences.approvalMode}
                  options={approvalModes.map((mode) => ({
                    value: mode,
                    label: copy(mode),
                    ...(mode === "full"
                      ? {
                          icon: (
                            <Shield
                              size={14}
                              className="agent-launch-full-access-icon"
                            />
                          ),
                        }
                      : {}),
                  }))}
                  disabled={busy}
                  onValueChange={(mode) => {
                    const next = {
                      ...preferences,
                      approvalMode: mode as AgentLaunchApprovalMode,
                    };
                    if (mode === "full" && preferences.approvalMode !== "full")
                      setFullAccess({ preferences: next });
                    else void save(next);
                  }}
                />
              </FormItem>
            </Form>
          </SettingsPanel>
        )}
        <SettingsPanel
          title={copy("installed")}
          className="agent-launch-directory agent-launch-installed"
          actions={
            <Button
              size="small"
              variant="quiet"
              loading={loading}
              disabled={saving}
              onClick={() => {
                void load("refresh");
                refreshChatRoutes();
              }}
            >
              {!loading && <RefreshCw size={14} />}
              {copy("refresh")}
            </Button>
          }
        >
          {installed.length && catalog ? (
            <AgentLaunchList
              agents={installed}
              catalog={catalog}
              busy={busy}
              copy={copy}
              modelAction={modelAction}
              selected={selected}
              selectedRow={selectedRow}
              onEdit={openEditor}
              onSave={(next) => void save(next)}
            />
          ) : loading ? (
            <SettingsEmptyState title={copy("loading")} />
          ) : catalog ? (
            <SettingsEmptyState title={copy("noInstalled")} />
          ) : null}
        </SettingsPanel>
        {catalog && available.length > 0 && (
          <SettingsPanel
            title={copy("available")}
            className="agent-launch-directory agent-launch-available"
          >
            <AgentLaunchList
              agents={available}
              catalog={catalog}
              busy={busy}
              copy={copy}
              modelAction={modelAction}
              selected={selected}
              selectedRow={selectedRow}
              onEdit={openEditor}
              onSave={(next) => void save(next)}
            />
          </SettingsPanel>
        )}
      </SettingsPage>
      {preferences && editor !== undefined && (editor === "" || edited) && (
        <AgentLaunchEditor
          key={editor}
          agent={edited}
          preferences={preferences}
          busy={busy}
          error={error}
          copy={copy}
          onClose={() => setEditor(undefined)}
          modelAction={edited && modelAction(edited)}
          onSave={(next, confirmFull) => {
            const afterSave = () => setEditor(undefined);
            if (confirmFull) setFullAccess({ preferences: next, afterSave });
            else void save(next, afterSave);
          }}
        />
      )}
      {chatEditor && (
        <AgentConnectionEditor
          connection={chatEditor.connection}
          initialAdapter={chatEditor.adapter}
          onClose={() => setChatEditor(undefined)}
          onSaved={() => load("change")}
        />
      )}
      {fullAccess && (
        <Dialog
          open
          size="compact"
          title={copy("confirmFull")}
          onOpenChange={(open) => !open && !busy && setFullAccess(undefined)}
          footer={
            <>
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => setFullAccess(undefined)}
              >
                {copy("cancel")}
              </Button>
              <Button
                variant="primary"
                loading={saving}
                onClick={() =>
                  void save(fullAccess.preferences, fullAccess.afterSave)
                }
              >
                {copy("confirm")}
              </Button>
            </>
          }
        >
          <p>{copy("confirmFullDescription")}</p>
          {error && <DialogNotice tone="error">{copy(error)}</DialogNotice>}
        </Dialog>
      )}
    </SettingsSurface>
  );
}

function AgentLaunchList({
  agents,
  busy,
  catalog,
  copy,
  selected,
  selectedRow,
  modelAction,
  onEdit,
  onSave,
}: {
  agents: readonly AgentLaunchCatalogItem[];
  busy: boolean;
  catalog: AgentLaunchCatalog;
  copy: AgentLaunchCopy;
  selected: AgentLaunchCatalogItem | undefined;
  selectedRow: RefObject<HTMLLIElement | null>;
  modelAction(agent: AgentLaunchCatalogItem): ReactNode;
  onEdit(id: string): void;
  onSave(preferences: AgentLaunchPreferences): void;
}) {
  return (
    <ul className="agent-launch-list">
      {agents.map((agent) => {
        const current = catalog.preferences.overrides[agent.id];
        const command = [
          agent.executable.split(/[\\/]/).at(-1) || agent.executable,
          ...(agent.terminalLaunchArgs ?? agent.args),
        ]
          .map((part) => (/\s/.test(part) ? JSON.stringify(part) : part))
          .join(" ");
        const explicitDefault = catalog.preferences.defaultAgentId === agent.id;
        const canBeDefault = canLaunch(agent);
        return (
          <li
            key={agent.id}
            className="agent-launch-list-row"
            ref={selected === agent ? selectedRow : undefined}
            aria-current={selected === agent || undefined}
          >
            <div className="agent-launch-list-identity">
              <span className="agent-launch-list-icon">
                <ModelBrandIcon
                  model={agent.id === "codex" ? "openai" : agent.name}
                  size={18}
                />
              </span>
              <div className="agent-launch-list-label">
                <div className="agent-launch-list-title">
                  <strong>{agent.name}</strong>
                  {catalog.effectiveDefaultAgentId === agent.id && (
                    <span className="agent-launch-default">
                      <Check size={12} />
                      {copy("defaultBadge")}
                    </span>
                  )}
                </div>
                <Tooltip content={command}>
                  <code>{command}</code>
                </Tooltip>
              </div>
            </div>
            {modelAction(agent)}
            <div className="agent-launch-list-actions">
              {((!agent.installed && !agent.chatReady) ||
                agent.terminalReady) &&
              agent.surfaces.length > 1 ? (
                <div data-agent-launch-mode="">
                  <ModelOptionGroup
                    label={copy("agentSurface", { name: agent.name })}
                    value={agent.surface}
                    options={agent.surfaces.map((surface) => ({
                      value: surface,
                      label: copy(
                        surface === "terminal" ? "terminalShort" : surface,
                      ),
                    }))}
                    disabled={busy || !agent.installed}
                    onValueChange={(surface) =>
                      onSave(
                        withAgentOverride(catalog.preferences, agent.id, {
                          ...current,
                          surface: surface as AgentLaunchSurface,
                        }),
                      )
                    }
                  />
                </div>
              ) : agent.installed || agent.chatReady ? (
                <span className="agent-launch-surface-label">
                  {copy(agent.surface)}
                </span>
              ) : null}
              <Switch
                label={copy("enabled", { name: agent.name })}
                checked={agent.enabled}
                disabled={busy}
                onCheckedChange={(enabled) =>
                  onSave(
                    withAgentOverride(catalog.preferences, agent.id, {
                      ...current,
                      enabled,
                    }),
                  )
                }
              />
              <Menu
                label={copy("moreActions", { name: agent.name })}
                className="agent-launch-row-menu"
                size="compact"
                disabled={busy}
                items={[
                  ...(canBeDefault || explicitDefault
                    ? [
                        {
                          label: copy(
                            explicitDefault ? "automaticDefault" : "setDefault",
                          ),
                          onSelect: () =>
                            onSave({
                              ...catalog.preferences,
                              defaultAgentId: explicitDefault ? null : agent.id,
                            }),
                        },
                      ]
                    : []),
                  ...(current?.surface
                    ? [
                        {
                          label: copy("inheritSurface"),
                          onSelect: () => {
                            const { surface: _surface, ...inherited } = current;
                            onSave(
                              withAgentOverride(
                                catalog.preferences,
                                agent.id,
                                inherited,
                              ),
                            );
                          },
                        },
                      ]
                    : []),
                  ...(!agent.installed && agent.installUrl
                    ? [
                        {
                          label: copy("install"),
                          onSelect: () =>
                            window.open(
                              agent.installUrl,
                              "_blank",
                              "noopener,noreferrer",
                            ),
                        },
                      ]
                    : []),
                  { label: copy("details"), onSelect: () => onEdit(agent.id) },
                ]}
              />
              <Tooltip content={copy("settings", { name: agent.name })}>
                <IconButton
                  aria-label={copy("settings", { name: agent.name })}
                  variant="quiet"
                  size="icon"
                  disabled={busy}
                  onClick={() => onEdit(agent.id)}
                >
                  <ChevronRight size={16} />
                </IconButton>
              </Tooltip>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
