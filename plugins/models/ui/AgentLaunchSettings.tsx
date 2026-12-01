import {
  useCallback,
  useEffect,
  useId,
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
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  Eye,
  MessageSquare,
  Plus,
  RefreshCw,
  Shield,
  Terminal,
} from "@yomni/ui/icons";
import { Menu } from "@yomni/ui/menu";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { ModelOptionGroup } from "@yomni/ui/model-controls";
import { Button, IconButton, Select, Switch } from "@yomni/ui/primitives";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  Form,
  FormItem,
  SettingsEmptyState,
  SettingsPage,
  SettingsPanel,
  SettingsSurface,
} from "@yomni/ui/settings";
import { AgentConnectionEditor } from "./AgentConnectionEditor";
import { AgentLaunchEditor, withAgentOverride } from "./AgentLaunchEditor";
import { projectLaunchAvailability } from "./agent-launch-availability";
import { type AgentLaunchCopy, useAgentLaunchCopy } from "./agent-launch-copy";
import { useModelProfiles } from "./useModelProfiles";
import "./agent-launch-settings.css";

const approvalModes = ["own", "ask", "smart", "full"] as const;
const surfaces = ["chat", "terminal"] as const;

export function AgentLaunchSettings({
  onNavigateSettings,
}: {
  onNavigateSettings?: ((section: string) => void) | undefined;
}) {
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
  const installedPanel = useRef<HTMLDivElement>(null);
  const load = useCallback(
    async (refresh: boolean) => {
      if (lock.current) return;
      lock.current = true;
      if (refresh) setLoading(true);
      setError(undefined);
      try {
        setCatalog(await connections.launchCatalog({ refresh }));
      } catch (cause) {
        console.warn("Agent launch catalog is unavailable", cause);
        setError("unavailable");
      } finally {
        lock.current = false;
        setLoading(false);
      }
    },
    [connections],
  );
  useEffect(() => {
    void load(true);
    return observeServiceEvents(
      (signal) => connections.discoveryChanges({ signal }),
      () => void load(false),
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
        refreshChatRoutes,
      ),
    [models, refreshChatRoutes],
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

  async function configureChat(agent: AgentLaunchCatalogItem) {
    if (!agent.adapterId || lock.current) return;
    lock.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const [adapters, existing] = await Promise.all([
        connections.adapters(),
        connections.list(),
      ]);
      const adapter = adapters.find(({ id }) => id === agent.adapterId);
      if (!adapter) throw new Error("Chat adapter unavailable");
      const candidates = existing.filter(({ id, adapterId }) =>
        agent.id.startsWith("connection:")
          ? agent.id === `connection:${id}`
          : adapterId === adapter.id,
      );
      if (candidates.length > 1 && onNavigateSettings) {
        setEditor(undefined);
        onNavigateSettings("models");
        return;
      }
      setEditor(undefined);
      setChatEditor({
        adapter: { ...adapter, executable: agent.executable },
        connection: candidates[0] ?? null,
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
  const choosePerAgent = () => {
    const panel = installedPanel.current;
    const firstMode = panel?.querySelector<HTMLButtonElement>(
      "[data-agent-launch-mode] button[tabindex='0']:enabled",
    );
    const target = firstMode ?? panel;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  };

  return (
    <SettingsSurface className="agent-launch-settings">
      <SettingsPage
        title={copy("title")}
        actions={
          <Button
            size="small"
            variant="primary"
            disabled={busy || !catalog}
            onClick={() => openEditor("")}
          >
            <Plus size={15} />
            {copy("add")}
          </Button>
        }
      >
        {error && <DialogNotice tone="error">{copy(error)}</DialogNotice>}
        {preferences && (
          <>
            <SettingsPanel
              title={copy("openWith")}
              className="agent-launch-presets"
            >
              <LaunchSurfaceChoices
                copy={copy}
                current={preferences.defaultSurface}
                disabled={busy}
                onChange={(defaultSurface) =>
                  void save({ ...preferences, defaultSurface })
                }
              />
              <div className="agent-launch-mode-actions">
                <Button size="small" variant="quiet" onClick={choosePerAgent}>
                  {copy("choosePerAgent")}
                  <ChevronRight size={14} />
                </Button>
              </div>
            </SettingsPanel>
            <SettingsPanel
              title={copy("defaults")}
              variant="preferences"
              className="agent-launch-defaults"
            >
              <Form>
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
                      if (
                        mode === "full" &&
                        preferences.approvalMode !== "full"
                      )
                        setFullAccess({ preferences: next });
                      else void save(next);
                    }}
                  />
                </FormItem>
              </Form>
            </SettingsPanel>
          </>
        )}
        <div
          ref={installedPanel}
          className="agent-launch-installed"
          tabIndex={-1}
          role="group"
          aria-label={copy("installed")}
        >
          <SettingsPanel
            title={copy("installed")}
            className="agent-launch-directory"
            actions={
              <>
                {catalog && (
                  <span className="agent-launch-count">
                    {copy("detectedCount", { count: String(installed.length) })}
                  </span>
                )}
                <Button
                  size="small"
                  variant="quiet"
                  loading={loading}
                  disabled={saving}
                  onClick={() => {
                    void load(true);
                    refreshChatRoutes();
                  }}
                >
                  {!loading && <RefreshCw size={14} />}
                  {copy("refresh")}
                </Button>
              </>
            }
          >
            {installed.length && catalog ? (
              <AgentLaunchList
                agents={installed}
                catalog={catalog}
                busy={busy}
                copy={copy}
                onEdit={openEditor}
                onSave={(next) => void save(next)}
              />
            ) : loading ? (
              <SettingsEmptyState title={copy("loading")} />
            ) : catalog ? (
              <SettingsEmptyState title={copy("noInstalled")} />
            ) : null}
          </SettingsPanel>
        </div>
        {catalog && available.length > 0 && (
          <SettingsPanel
            title={copy("available")}
            className="agent-launch-directory agent-launch-available"
            actions={
              <span className="agent-launch-count">
                {copy("availableCount", { count: String(available.length) })}
              </span>
            }
          >
            <AgentLaunchList
              agents={available}
              catalog={catalog}
              busy={busy}
              copy={copy}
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
          onConfigureChat={(agent) => void configureChat(agent)}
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
          onSaved={() => load(false)}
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

function LaunchSurfaceChoices({
  copy,
  current,
  disabled,
  onChange,
}: {
  copy: AgentLaunchCopy;
  current: AgentLaunchSurface;
  disabled: boolean;
  onChange(surface: AgentLaunchSurface): void;
}) {
  const name = useId();
  return (
    <fieldset className="agent-launch-surfaces" disabled={disabled}>
      <legend className="agent-launch-screen-reader">{copy("openWith")}</legend>
      {surfaces.map((surface) => {
        const chat = surface === "chat";
        const description = `${name}-${surface}-description`;
        return (
          <label className="agent-launch-surface" key={surface}>
            <LaunchPreview surface={surface} copy={copy} />
            <span className="agent-launch-surface-title">
              <span className="agent-launch-surface-mark">
                <input
                  type="radio"
                  name={name}
                  value={surface}
                  aria-label={copy(surface)}
                  aria-describedby={description}
                  checked={current === surface}
                  onChange={() => onChange(surface)}
                />
                <Check size={13} aria-hidden />
              </span>
              <span className="agent-launch-surface-labels">
                <strong>{copy(surface)}</strong>
                <span id={description}>
                  {copy(chat ? "chatDescription" : "terminalDescription")}
                </span>
              </span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

function LaunchPreview({
  surface,
  copy,
}: {
  surface: AgentLaunchSurface;
  copy: AgentLaunchCopy;
}) {
  const chat = surface === "chat";
  const Icon = chat ? MessageSquare : Terminal;
  return (
    <span
      className={`agent-launch-preview agent-launch-preview-${surface}`}
      aria-hidden
    >
      <span className="agent-launch-preview-window">
        <span className="agent-launch-preview-tabs">
          <span>
            <Icon size={12} />
            {chat ? copy("previewTitle") : "Codex"}
          </span>
          <Plus size={12} />
        </span>
        {chat ? (
          <>
            <span className="agent-launch-preview-chat-body">
              <span className="agent-launch-preview-prompt">
                {copy("previewPrompt")}
              </span>
              <span className="agent-launch-preview-read">
                <Eye size={12} />
                {copy("previewRead")}
              </span>
              <span>{copy("previewReply")}</span>
              <span className="agent-launch-preview-flow">
                <span>{copy("previewInput")}</span>
                <ArrowRight size={13} />
                <span>{copy("previewCheck")}</span>
                <ArrowRight size={13} />
                <span>{copy("previewSave")}</span>
              </span>
            </span>
            <span className="agent-launch-preview-composer">
              {copy("previewComposer")}
              <span>
                <ArrowUp size={12} />
              </span>
            </span>
          </>
        ) : (
          <>
            <span className="agent-launch-preview-terminal-body">
              <code>
                <b>$</b> codex
              </code>
              <code className="agent-launch-preview-terminal-prompt">
                › {copy("previewPrompt")}
              </code>
              <code className="agent-launch-preview-terminal-read">
                Read(settings.ts)
              </code>
              <code className="agent-launch-preview-output">
                └ {copy("previewLines")}
              </code>
              <code>{copy("previewReply")}</code>
            </span>
            <code className="agent-launch-preview-terminal-input">
              › <span />
            </code>
          </>
        )}
      </span>
    </span>
  );
}

function AgentLaunchList({
  agents,
  busy,
  catalog,
  copy,
  onEdit,
  onSave,
}: {
  agents: readonly AgentLaunchCatalogItem[];
  busy: boolean;
  catalog: AgentLaunchCatalog;
  copy: AgentLaunchCopy;
  onEdit(id: string): void;
  onSave(preferences: AgentLaunchPreferences): void;
}) {
  return (
    <ul className="agent-launch-list">
      {agents.map((agent) => {
        const current = catalog.preferences.overrides[agent.id];
        const command = [
          agent.executable,
          ...(agent.terminalLaunchArgs ?? agent.args),
        ]
          .map((part) => (/\s/.test(part) ? JSON.stringify(part) : part))
          .join(" ");
        const explicitDefault = catalog.preferences.defaultAgentId === agent.id;
        const canBeDefault =
          agent.enabled &&
          (agent.surface === "chat" ? agent.chatReady : agent.terminalReady);
        return (
          <li key={agent.id} className="agent-launch-list-row">
            <div className="agent-launch-list-identity">
              <span className="agent-launch-list-icon">
                <ModelBrandIcon
                  model={agent.id === "codex" ? "openai" : agent.name}
                  size={21}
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
