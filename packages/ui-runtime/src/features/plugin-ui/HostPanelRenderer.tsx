import { HeaderWorkspace } from "./header-workspace";
import { preparePanelResources, preparePluginDependencies } from "@yomni/ui/plugin-module";
import { domainUiRequest } from "../../scope";
import { usePreparationReport } from "../../preparation-context";
import { usePageVisibility } from "../../page-transition";
import {
  observePublicInteractions as observeInteractions,
  affectsPluginDeclarations,
  observePluginChanges as observeChanges,
  scopedPlugins as pluginsFor,
} from "@yomni/plugin-sdk/application-clients";
import {
  ApplicationPlatformProvider,
  useApplicationPlatform,
} from "@yomni/plugin-sdk/application-react-context";
import { MessageFollowUp } from "./MessageFollowUp";
import { HostPanelErrorBoundary } from "./HostPanelErrorBoundary";
import { publicCommandId, terminalHandoffCode } from "@yomni/contracts";
import {
  focusRingReset,
  publicDialogStyles,
} from "@yomni/ui/public-dialog-styles";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import {
  contributionPlatform,
  loadContributionComponent,
} from "../../contribution-platform";
import { createHostPanelOverlay } from "./host-panel-overlay";
import {
  browserPanelAncestors,
  browserPanelClip,
  browserPanelLayout,
} from "./browser-panel-layout";
import scrollbarCss from "@yomni/ui/scroll-area.css?inline";
import { mountPublicInteractions } from "@yomni/plugin-sdk/public-interaction-view";
import { createPublicCapabilities } from "@yomni/plugin-sdk/public-capabilities";
import { createSlotsApi } from "@yomni/plugin-sdk/slots";
import { createFrontendServiceTransport } from "@yomni/plugin-sdk/frontend-services";
import { observeSlotDeclarations } from "../../slot-declarations";
import * as React from "react";
import { createPortal } from "react-dom";
import type {
  PluginFrontendApi,
  PluginSurfaceSnapshot,
  PluginPanelResources,
  PluginUiRequest,
  PanelWorkspaceApi,
} from "@yomni/contracts";
import { panelResources } from "./panel-resources";
import { retainPresentation } from "./presentation-state";
import { rendererSource } from "./renderer-source";
import { loadRenderer } from "./HostToolRenderer";
import { usePluginUi } from "./PluginUiProvider";
import {
  pluginThemeSnapshot,
  THEME_CHANGE_EVENT,
  THEME_PACK_CHANGE_EVENT,
} from "../../theme";

type PanelProps = {
  loadPanel?: () => Promise<React.ComponentType<PanelProps>>;
  presentationState?: Map<string, unknown>;
  projectResources?: PluginPanelResources;
  overlayRoot?: HTMLElement | undefined;
  api: Pick<
    PluginFrontendApi,
    | "command"
    | "services"
    | "providers"
    | "slots"
    | "toast"
    | "message"
    | "dialog"
    | "picker"
    | "tasks"
    | "ready"
    | "action"
    | "onThemeChanged"
    | "listModels"
    | "requestConversation"
    | "pickWorkspaceDirectory"
  > & {
    readAsset(path: string): Promise<{ bytes: Uint8Array; mime: string }>;
    saveFile(file: { name: string; bytes: Uint8Array }): Promise<boolean>;
    workspace?: PanelWorkspaceApi;
    documents: import("@yomni/contracts").SandboxDocumentFrontendApi;
    followUp?: ((prompt: string) => Promise<void>) | undefined;
    snapshot(): Promise<PluginSurfaceSnapshot>;
    onChanged(listener: () => void): () => void;
    webPreview: PluginFrontendApi["webPreview"];
    openSettings(page?: string): Promise<void>;
    openConversation(sessionId: string): Promise<void>;
    menu: {
      show(
        request: import("@yomni/contracts").PanelMenuRequest,
        onAction?: (
          action: string,
        ) => Promise<import("@yomni/contracts").PanelMenuRequest | void>,
      ): Promise<string | null>;
      dismiss(): void;
      prepare(): Promise<void>;
    };
    terminal: Pick<
      PluginFrontendApi["terminal"],
      "attach" | "write" | "writeMotion" | "acknowledge" | "onOutput" | "onExit"
    >;
  };
  snapshot: PluginSurfaceSnapshot;
  active: boolean;
};
type Entry = {
  platform: ApplicationPlatform;
  rendererPlatform: ApplicationPlatform;
  key: string;
  token: string;
  slot: string;
  slotId?: string;
  projectId: string | undefined;
  sessionId: string;
  release(): Promise<unknown>;
  closed: boolean;
  active: boolean;
  preparedCommands?: readonly string[];
  view: PluginSurfaceSnapshot["view"];
  renderer: React.ComponentType<PanelProps>;
  loadPanel?: NonNullable<PanelProps["loadPanel"]>;
  presentationState?: Map<string, unknown>;
  projectResources?: PluginPanelResources;
  root: ShadowRoot;
  overlay: ReturnType<typeof createHostPanelOverlay>;
  api: PanelProps["api"];
};

function closePanelEntry(entry: Entry) {
  if (entry.closed) return;
  // Stop event callbacks synchronously, before the close IPC can broadcast changes.
  entry.closed = true;
  entry.active = false;
  entry.overlay.dispose();
  void entry.release().catch(() => {});
}

async function setPanelEntryActive(entry: Entry, active: boolean) {
  if (entry.closed || entry.active === active) return;
  entry.active = active;
  await entry.platform.ui.hostPanelCall(
    entry.token,
    active ? "resume" : "suspend",
  );
}

/** Shared host JavaScript realm; ShadowRoot scopes styles, it is not a security boundary. */
export function HostPanelRenderer({
  request: localRequest,
  messageRenderer,
  owner,
  active = true,
  preparation,
  workspace,
  conversation,
  errorFallback,
  loadingFallback,
  onOpenFailure,
  onBound,
}: {
  onBound?: (() => () => void) | undefined;
  errorFallback?: React.ReactNode;
  loadingFallback?: React.ReactNode;
  onOpenFailure?: ((cause: unknown) => void) | undefined;
  active?: boolean;
  preparation?: { owner: string; projectId: string; version: number };
  workspace?: PanelWorkspaceApi;
  conversation?: import("@yomni/contracts").ConversationViewState;
  request: PluginUiRequest;
  messageRenderer?: string | undefined;
  owner: string;
}) {
  const platform = useApplicationPlatform();
  const conversationRef = React.useRef(conversation);
  conversationRef.current = conversation;
  const { codeRevisions, actions, resolveProjectId, accountKey, projectId } = usePluginUi({ select: "project" });
  const header = React.useContext(HeaderWorkspace);
  const request = domainUiRequest(localRequest, resolveProjectId);
  const scopedPlugins = (projectId?: string, sessionId?: string) =>
    pluginsFor(projectId, sessionId, platform);
  const observePluginChanges = (
    listener: Parameters<typeof observeChanges>[0],
  ) => observeChanges(listener, platform);
  const observePublicInteractions = (listener: () => void) =>
    observeInteractions(listener, platform);
  const followUp = React.useContext(MessageFollowUp);
  const followUpRef = React.useRef(followUp);
  followUpRef.current = followUp;
  const [entries, setEntries] = React.useState<Entry[]>([]);
  const records = React.useRef<Entry[]>([]);
  const pendingHost = React.useRef<HTMLDivElement>(null);
  const [selected, setSelected] = React.useState("");
  const [reload, setReload] = React.useState(0);
  const [error, setError] = React.useState("");
  const speculativeFailure = React.useRef(false);
  React.useEffect(() => {
    if (active && error && speculativeFailure.current) {
      speculativeFailure.current = false;
      setReload(n => n + 1);
    }
  }, [active, error]);
  const openFailure = React.useRef(onOpenFailure);
  React.useLayoutEffect(() => {
    openFailure.current = onOpenFailure;
  }, [onOpenFailure]);
  // Opening a port and loading its UI are asynchronous. Only a contribution
  // that was actually removed may be reopened by a catalog notification.
  const removedScope = React.useRef<Pick<
    Entry,
    "projectId" | "sessionId"
  > | null>(null);
  const { t } = useTranslation();
  // Managed launches route their own hints through the requester's failure callback.
  const terminalCode = !onOpenFailure && error && terminalHandoffCode(error);
  const terminalHint = terminalCode
    ? t("terminal.launch." + terminalCode.slice("TERMINAL_".length).toLowerCase(), {
        defaultValue: t("terminal.launch.process", {
          defaultValue: "Could not start the terminal. Check the shell and working directory, then retry.",
        }),
      })
    : undefined;
  const [theme, setTheme] = React.useState(pluginThemeSnapshot);
  const splitMessage = request.presentation === "message" && !!messageRenderer;
  const requestKey = JSON.stringify([accountKey, owner, request, messageRenderer]);
  const revision = codeRevisions[owner] ?? 0;
  const targetKey = `${revision}:${requestKey}`;
  const report = usePreparationReport(targetKey, active || !!preparation, error || undefined);
  const warming = React.useRef<{ key: string; close(): void } | undefined>(undefined);
  React.useEffect(() => {
    // The mounted component has had its layout effects to acquire live leases.
    if (warming.current?.key === selected) {
      warming.current.close();
      warming.current = undefined;
    }
  }, [selected]);
  const onCommit = React.useCallback((key: string) => {
    if (key === targetKey) report(false);
  }, [targetKey, report]);
  React.useEffect(() => {
    const update = () => setTheme(pluginThemeSnapshot());
    window.addEventListener(THEME_CHANGE_EVENT, update);
    window.addEventListener(THEME_PACK_CHANGE_EVENT, update);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, update);
      window.removeEventListener(THEME_PACK_CHANGE_EVENT, update);
    };
  }, []);
  // Changes can arrive between the initial view read and registration by
  // the loaded workbench. Count them on the existing scoped subscription.
  const viewChanges = React.useRef(0);
  React.useLayoutEffect(
    () =>
      observePluginChanges((event) => {
        if (event.owner && event.owner !== owner) return;
        viewChanges.current++;
        if (!affectsPluginDeclarations(event)) return;
        void (async () => {
          const missing = removedScope.current;
          if (missing && !records.current.length) {
            const items = await scopedPlugins(
              missing.projectId,
              missing.sessionId || undefined,
            ).ui();
            if (
              removedScope.current === missing &&
              !records.current.length &&
              items.some(
                (item) => item.id === request.id && item.owner === owner,
              )
            ) {
              removedScope.current = null;
              setReload((value) => value + 1);
            }
            return;
          }
          const removed: Entry[] = [];
          for (const entry of records.current) {
            const items = await scopedPlugins(
              entry.projectId,
              entry.sessionId || undefined,
            ).ui();
            if (
              !items.some(
                (item) => item.id === request.id && item.owner === owner,
              )
            )
              removed.push(entry);
          }
          const withdrawn = removed.find((entry) => records.current.includes(entry));
          if (withdrawn) {
            for (const entry of removed) closePanelEntry(entry);
            records.current = records.current.filter(
              (entry) => !removed.includes(entry),
            );
            if (!records.current.length)
              removedScope.current = {
                projectId: withdrawn.projectId,
                sessionId: withdrawn.sessionId,
              };
            setEntries(records.current);
          }
        })().catch(() => {});
      }),
    [owner, request.id, request.sessionId],
  );
  React.useEffect(
    () => () => {
      for (const entry of records.current) closePanelEntry(entry);
      records.current = [];
    },
    [revision, accountKey, owner],
  );
  React.useLayoutEffect(() => {
    let alive = true;
    removedScope.current = null;
    const key = `${revision}:${requestKey}`;
    for (const entry of records.current)
      void setPanelEntryActive(entry, false).catch(() => {});
    setSelected("");
    setError("");
    void (async () => {
      // StrictMode's discarded setup must not open and then close the shared PTY.
      await Promise.resolve();
      if (!alive) return;
      const cached = records.current.find((item) => item.key === key);
      if (cached) {
        await setPanelEntryActive(cached, true);
        if (alive) setSelected(key);
        return;
      }
      const mainBinding = { revisions: codeRevisions, account: accountKey, owner };
      const binding = splitMessage ? { ...mainBinding, presentation: "message" as const } : mainBinding;
      // Resolve static code alongside the port. Only the admitted project is
      // used to bind a component, even if the initial scope guess was stale.
      const initialVersion = viewChanges.current;
      speculativeFailure.current = false;
      const opening = preparation ? platform.ui.hostPanelOpen({ ...request, preparation }, () => {
        if (!alive || warming.current) return;
        const provisional = panelResources(platform.ui.hostPanelOpen, {
          account: accountKey, owner, id: request.id, revision, projectId: preparation.projectId,
        });
        if (provisional.hasLiveResources()) return;
        const lease = warming.current = { key, close: provisional.close };
        void rendererSource(platform, request.id, preparation.projectId, revision, binding)
          .then(source => {
            if (alive && warming.current === lease)
              return preparePanelResources(source, provisional.api);
          })
          .catch(() => provisional.close());
      }) : platform.ui.hostPanelOpen(request);
      const project = request.projectId ?? resolveProjectId(projectId);
      if (project)
        void rendererSource(platform, request.id, project, revision, binding)
          .then(preparePluginDependencies).catch(() => {});
      const opened = await opening;
      let awaitingListener = (request.presentation ?? opened.slot) === "workbench";
      let unbound: (() => void) | undefined;
      let presentation: ReturnType<typeof retainPresentation> | undefined;
      const resources = opened.projectId && owner && (request.presentation ?? opened.slot) !== "message"
        ? panelResources(platform.ui.hostPanelOpen, {
            account: accountKey, owner, id: request.id, revision, projectId: opened.projectId,
          })
        : undefined;
      let released = false;
      const release = async () => {
        if (released) return;
        released = true;
        resources?.close();
        presentation?.release();
        try {
          unbound?.();
        } finally {
          const viewOnly = workspace?.restored?.reconnect === true;
          await platform.ui.hostPanelCall(opened.token, "close", viewOnly ? { viewOnly } : undefined);
        }
      };

      try {
        if (!alive) {
          await release();
          return;
        }
        unbound = onBound?.();
        if (header?.request === localRequest) header.observe(opened.workspacePath);
        const panelServices = createFrontendServiceTransport(
          (operation, input) => {
            const current = records.current.find(
              (entry) => entry.token === opened.token,
            );
            if (
              operation !== "close" &&
              (current?.closed || current?.active === false)
            )
              return Promise.reject(
                new DOMException("Host panel inactive", "AbortError"),
              );
            return platform.ui.hostPanelCall(
              opened.token,
              `services.${operation}`,
              input,
            );
          },
        );
        const panelSlots = createSlotsApi(
          (input) => platform.ui.hostPanelCall(opened.token, "slots", input),
          (listener) => observeSlotDeclarations(platform, listener),
          (source, name, api) =>
            loadContributionComponent(source, name, platform, api),
        );
        const rendererPlatform = contributionPlatform(platform, {
          services: panelServices,
          slots: panelSlots,
        });
        const renderer = (await loadRenderer(
          request.id,
          opened.projectId,
          revision,
          rendererPlatform,
          binding,
        )) as unknown as Entry["renderer"];
        if (!alive) {
          await release();
          return;
        }
        const call = (
          operation:
            | "yomni.command.execute"
            | "yomni.command.isAvailable"
            | "slots"
            | "providers",
          input: unknown,
        ) => platform.ui.hostPanelCall(opened.token, operation, input);
        // The hidden host has the same key as this admitted entry. Bind
        // both portals before publishing it, so its plugin and descendants
        // commit together instead of waiting for a ref-driven second render.
        const host = pendingHost.current;
        if (!host) {
          await release();
          return;
        }
        const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
        if (messageRenderer) {
          presentation = retainPresentation(platform.ui.hostPanelOpen, {
            account: accountKey,
            owner,
            id: request.id,
            revision,
            projectId: opened.projectId,
            sessionId: request.sessionId,
          });
        }
        const entry: Entry = {
          ...(resources ? { projectResources: resources.api } : {}),
          ...(presentation ? { presentationState: presentation.values } : {}),
          root,
          overlay: createHostPanelOverlay(root),
          platform,
          rendererPlatform,
          key,
          token: opened.token,
          release,
          slot: opened.slot,
          ...(opened.slotId ? { slotId: opened.slotId } : {}),
          projectId: opened.projectId,
          sessionId: request.sessionId,
          closed: false,
          active: true,
          ...(opened.preparedCommands ? { preparedCommands: opened.preparedCommands } : {}),
          view: opened.view,
          renderer,
          ...(splitMessage ? {
            // No module name or scope comes from the plugin. Reuse the
            // admitted panel's platform and port for an expanded view.
            loadPanel: async () => {
              if (entry.closed || !entry.active) throw new DOMException("Inactive panel", "AbortError");
              const main = await loadRenderer(request.id, opened.projectId, revision, rendererPlatform, mainBinding);
              if (entry.closed || !entry.active) throw new DOMException("Inactive panel", "AbortError");
              return main as unknown as Entry["renderer"];
            },
          } : {}),
          api: {
            services: panelServices,
            ready: async () => {},
            action: async (id, value) => ({
              locale: request.locale,
              slot: request.presentation ?? opened.slot,
              ...(opened.slotId ? { slotId: opened.slotId } : {}),
              theme: pluginThemeSnapshot(),
              view: (await platform.ui.hostPanelCall(opened.token, "action", {
                id,
                ...(value === undefined ? {} : { value }),
              })) as PluginSurfaceSnapshot["view"],
            }),
            readAsset: async (path) =>
              (await platform.ui.hostPanelCall(
                opened.token,
                "read-asset",
                path,
              )) as { bytes: Uint8Array; mime: string },
            saveFile: async (file) =>
              Boolean(
                await platform.ui.hostPanelCall(
                  opened.token,
                  "save-file",
                  file,
                ),
              ),
            onThemeChanged: (listener) => {
              const update = () => listener(pluginThemeSnapshot());
              window.addEventListener(THEME_CHANGE_EVENT, update);
              window.addEventListener(THEME_PACK_CHANGE_EVENT, update);
              return () => {
                window.removeEventListener(THEME_CHANGE_EVENT, update);
                window.removeEventListener(THEME_PACK_CHANGE_EVENT, update);
              };
            },
            followUp: async (prompt) => {
              if (!followUpRef.current)
                throw new Error("Follow-up unavailable");
              return followUpRef.current(prompt);
            },
            documents: {
              open: async (html) =>
                (await platform.ui.hostPanelCall(
                  opened.token,
                  "document-open",
                  html,
                )) as { url: string },
              release: async (url) => {
                await platform.ui.hostPanelCall(
                  opened.token,
                  "document-release",
                  url,
                );
              },
              consumeUserGesture: async (input) =>
                Boolean(
                  await platform.ui.hostPanelCall(
                    opened.token,
                    "document-gesture",
                    input,
                  ),
                ),
            },
            ...(workspace
              ? {
                  workspace: {
                    restored: workspace.restored,
                    submitDraft: async () => {
                      if (!navigator.userActivation.isActive)
                        throw new Error("User action required");
                      if (
                        !records.current.some(
                          (item) =>
                            item.token === opened.token &&
                            item.active &&
                            !item.closed,
                        )
                      )
                        throw new Error("Panel unavailable");
                      await actions.submitComposer(
                        opened.projectId ?? "",
                        request.sessionId,
                      );
                    },
                    updateMetadata: (value) => {
                      if (
                        records.current.some(
                          (entry) => entry.token === opened.token,
                        )
                      )
                        workspace.updateMetadata(value);
                    },
                    saveState: (value) => {
                      if (
                        records.current.some(
                          (entry) => entry.token === opened.token,
                        )
                      )
                        workspace.saveState(value);
                    },
                  },
                }
              : {}),
            snapshot: async () => ({
              ...(conversationRef.current
                ? { conversation: conversationRef.current }
                : {}),
              locale: request.locale,
              slot: request.presentation ?? opened.slot,
              ...(opened.slotId ? { slotId: opened.slotId } : {}),
              theme: pluginThemeSnapshot(),
              view: (await platform.ui.hostPanelCall(
                opened.token,
                "snapshot",
              )) as PluginSurfaceSnapshot["view"],
            }),
            onChanged: (listener) => {
              const stop = observePluginChanges((event) => {
                if (event.owner && event.owner !== owner) return;
                awaitingListener = false;
                listener();
              });
              if (!awaitingListener) return stop;
              // Cover only the opening gap. A real event supersedes this
              // replay, and an interrupted mount must not consume it.
              let subscribed = true;
              queueMicrotask(() => {
                if (!subscribed || !awaitingListener || released) return;
                awaitingListener = false;
                if (viewChanges.current !== initialVersion) listener();
              });
              return () => {
                subscribed = false;
                stop();
              };
            },
            listModels: () =>
              platform.ui.hostPanelCall(
                opened.token,
                "native-models",
              ) as ReturnType<PluginFrontendApi["listModels"]>,
            requestConversation: (input) =>
              platform.ui.hostPanelCall(
                opened.token,
                "native-request",
                input,
              ) as ReturnType<PluginFrontendApi["requestConversation"]>,
            pickWorkspaceDirectory: () =>
              platform.ui.hostPanelCall(
                opened.token,
                "native-pick-workspace",
              ) as Promise<string | null>,
            webPreview: {
              command: async (input) =>
                (await platform.ui.hostPanelCall(
                  opened.token,
                  "web-command",
                  input,
                )) as import("@yomni/contracts").WebPreviewState,
              capture: async () =>
                (await platform.ui.hostPanelCall(
                  opened.token,
                  "web-capture",
                )) as string,
              layout: async () => {
                throw new Error("Host panel viewport not mounted");
              },
              onChanged: (listener) =>
                platform.ui.onHostPanelWeb((event) => {
                  if (event.token === opened.token) listener(event.state);
                }),
            },
            openSettings: async (page) => {
              await platform.ui.hostPanelCall(
                opened.token,
                "settings-open",
                page ? { page } : {},
              );
            },
            openConversation: async (sessionId) => {
              await platform.ui.hostPanelCall(
                opened.token,
                "conversation-open",
                { sessionId },
              );
            },
            menu: {
              prepare: () => platform.panelMenu.prepare(),
              show: async (input, onAction) => {
                let closed = false;
                let pending = Promise.resolve();
                const stop = platform.panelMenu.onAction((event) => {
                  if (event.owner !== opened.token || !onAction) return;
                  pending = pending
                    .then(async () => {
                      if (closed) return;
                      const update = await onAction(event.action);
                      if (update && !closed)
                        await platform.panelMenu.update(
                          event.id,
                          opened.token,
                          update,
                        );
                    })
                    .catch(() => {});
                });
                try {
                  return await platform.panelMenu.show(input, opened.token);
                } finally {
                  closed = true;
                  stop();
                }
              },
              dismiss: () => {
                void platform.panelMenu.dismiss(opened.token).catch(() => {});
              },
            },
            terminal: {
              attach: async (options) =>
                (await platform.ui.hostPanelCall(
                  opened.token,
                  "terminal-attach",
                  options,
                )) as Awaited<
                  ReturnType<PluginFrontendApi["terminal"]["attach"]>
                >,
              write: async (id, data) => {
                await platform.ui.hostPanelCall(opened.token, "terminal-write", { id, data });
              },
              ...(platform.ui.terminalSignal ? {
                writeMotion: (id: string, data: string) =>
                  platform.ui.terminalSignal!(opened.token, { kind: "motion", id, data }),
              } : {}),
              acknowledge: async (id, cursor) => {
                if (platform.ui.terminalSignal)
                  platform.ui.terminalSignal(opened.token, { kind: "parsed", id, cursor });
                else await platform.ui.hostPanelCall(opened.token, "terminal-acknowledge", { id, cursor });
              },
              onOutput: (listener) =>
                platform.ui.onHostPanelTerminal((event) => {
                  if (event.token === opened.token && event.output)
                    listener(event.output);
                }),
              onExit: (listener) =>
                platform.ui.onHostPanelTerminal((event) => {
                  if (event.token === opened.token && event.exit)
                    listener(event.exit);
                }),
            },
            ...createPublicCapabilities(
              (operation, input) =>
                platform.ui.hostPanelCall(
                  opened.token,
                  "yomni.command.execute",
                  {
                    id: publicCommandId(operation),
                    input,
                  },
                ),
              (listener) => observePublicInteractions(listener),
            ),
            providers: {
              isAvailable: async (id, version = 1) =>
                Boolean(
                  await call("providers", {
                    operation: "available",
                    id,
                    version,
                  }),
                ),
              execute: async <T,>(id: string, input: unknown, version = 1) =>
                (await call("providers", {
                  operation: "execute",
                  id,
                  version,
                  input,
                })) as T,
              onChanged: (listener) => observePluginChanges(() => listener()),
            },
            command: {
              onChanged: (listener) => observePluginChanges(() => listener()),
              isAvailable: async (id: string) =>
                Boolean(await call("yomni.command.isAvailable", { id })),
              execute: async <T,>(id: string, input: unknown) =>
                (await call("yomni.command.execute", { id, input })) as T,
            },
            slots: panelSlots,
          },
        };
        records.current = [...records.current, entry];
        setEntries(records.current);
        setSelected(key);
      } catch (error) {
        await release().catch(() => {});
        throw error;
      }
    })().catch((error) => {
      if (alive) {
        warming.current?.close();
        warming.current = undefined;
        speculativeFailure.current = !!preparation;
        console.warn("Plugin panel failed to open", {
          owner,
          id: request.id,
          error,
        });
        setError(String(error));
        openFailure.current?.(error);
      }
    });
    return () => {
      alive = false;
      warming.current?.close();
      warming.current = undefined;
    };
  }, [requestKey, revision, reload]);
  React.useLayoutEffect(() => {
    for (const entry of records.current)
      void setPanelEntryActive(entry, active && entry.key === selected).catch(
        () => {},
      );
  }, [active, selected, entries]);
  const frames = entries.some(entry => entry.key === targetKey)
    ? entries : [...entries, undefined];
  return (
    <>
      {error && (
        <div role="alert">
          <span>
            {terminalHint ?? errorFallback ??
              (request.locale.startsWith("zh")
                ? "无法打开插件页面。请重试或重新打开相关页面。"
                : "Could not open plugin content. Retry or reopen the page.")}
          </span>{" "}
          <Button
            type="button"
            variant="quiet"
            size="small"
            onClick={() => setReload((value) => value + 1)}
          >
            {request.locale.startsWith("zh") ? "重试" : "Retry"}
          </Button>
        </div>
      )}
      {!error && entries.length === 0 && loadingFallback}
      {frames.map((entry) => {
        if (!entry) return <div key={targetKey} ref={pendingHost} hidden />;
        const slot = request.presentation ?? entry.slot;
        const visible = entry.key === selected || (!selected && entry === entries.at(-1));
        return (
          <div
            key={entry.key}
            data-host-plugin-panel={entry.key}
            style={{
              ...(slot === "workbench" ? { flex: "1 1 0%", width: "100%", minWidth: 0 } : {}),
              height: slot === "message" || slot === "yomni.conversation.header" ? "auto" : "100%",
              position: "relative",
              display: visible ? "block" : "none",
            }}
          >
            <HostPanelInstance
              entry={entry}
              onCommit={onCommit}
              onError={setError}
              active={active && entry.key === selected}
              snapshot={{
                locale: request.locale,
                slot,
                ...(entry.slotId ? { slotId: entry.slotId } : {}),
                ...(entry.preparedCommands ? { preparedCommands: entry.preparedCommands } : {}),
                view: entry.view,
                theme,
                ...(conversation ? { conversation } : {}),
              }}
            />
          </div>
        );
      })}
    </>
  );
}

const HostPanelInstance = React.memo(function HostPanelInstance({
  entry,
  active,
  snapshot,
  onCommit,
  onError,
}: {
  entry: Entry;
  active: boolean;
  snapshot: PluginSurfaceSnapshot;
  onCommit: (key: string) => void;
  onError: (error: string) => void;
}) {
  const presented = usePageVisibility();
  // Visibility affects native bounds, not the lifetime of every service in
  // the panel. Commit it before child layout effects can submit coordinates.
  const presentation = React.useRef(presented);
  React.useInsertionEffect(() => {
    presentation.current = presented;
  }, [presented]);
  const platform = entry.platform;
  const { i18n } = useTranslation();
  const observePublicInteractions = (listener: () => void) =>
    observeInteractions(listener, platform);
  const { root, overlay } = entry;
  React.useLayoutEffect(() => {
    overlay.host.style.visibility = active && presented ? "visible" : "hidden";
    if (!active || !presented) overlay.menu.dismiss();
  }, [overlay, active, presented]);
  const lastWebBounds = React.useRef<
    Parameters<PluginFrontendApi["webPreview"]["layout"]>[0] | undefined
  >(undefined);
  const [hasWebBounds, setHasWebBounds] = React.useState(false);

  const api = React.useMemo(
    () => ({
      ...entry.api,
      menu: overlay.menu,
      webPreview: {
        ...entry.api.webPreview,
        layout: async (
          bounds: Parameters<PluginFrontendApi["webPreview"]["layout"]>[0],
        ) => {
          if (!lastWebBounds.current) setHasWebBounds(true);
          lastWebBounds.current = bounds;
          const frame = root.host.getBoundingClientRect();
          await platform.ui.hostPanelCall(
            entry.token,
            "web-layout",
            browserPanelLayout(
              { ...bounds, visible: bounds.visible && presentation.current },
              frame,
              browserPanelClip(root.host as HTMLElement),
            ),
          );
        },
      },
    }),
    [entry, root, overlay],
  );
  React.useLayoutEffect(() => {
    if (lastWebBounds.current)
      void api.webPreview.layout(lastWebBounds.current).catch(() => {});
  }, [api, presented]);
  React.useLayoutEffect(() => {
    if (!hasWebBounds) return;
    const element = root.host as HTMLElement;
    const view = element.ownerDocument.defaultView!;
    const ancestors = browserPanelAncestors(element);
    let frame = 0;
    const update = () => {
      if (lastWebBounds.current)
        void api.webPreview.layout(lastWebBounds.current).catch(() => {});
    };
    const schedule = () => {
      if (!frame)
        frame = view.requestAnimationFrame(() => {
          frame = 0;
          update();
        });
    };
    const resize = new ResizeObserver(update);
    for (const ancestor of [element, ...ancestors]) {
      resize.observe(ancestor);
      ancestor.addEventListener("scroll", schedule, { passive: true });
    }
    view.addEventListener("resize", schedule);
    return () => {
      resize.disconnect();
      view.cancelAnimationFrame(frame);
      view.removeEventListener("resize", schedule);
      for (const ancestor of [element, ...ancestors])
        ancestor.removeEventListener("scroll", schedule);
    };
  }, [root, hasWebBounds, api]);
  React.useEffect(() => {
    if (!active || entry.closed) return;
    const call = (operation: string, input: unknown) =>
      platform.ui.hostPanelCall(entry.token, "yomni.command.execute", {
        id: publicCommandId(operation),
        input,
      });
    return mountPublicInteractions(
      {
        list: async () =>
          entry.closed || !entry.active
            ? []
            : ((await call(
                "interaction.list",
                {},
              )) as import("@yomni/contracts").InteractionRecord[]),
        respond: (id, value) =>
          call("interaction.respond", { id, value }) as Promise<void>,
        action: (id, action) =>
          call("interaction.action", { id, action }) as Promise<void>,
        onChanged: (listener) => observePublicInteractions(listener),
      },
      overlay.shadow,
      { dialogStyles: publicDialogStyles, locale: () => i18n.language },
    );
  }, [overlay, entry, active]);
  return createPortal(
    <>
      <style>{scrollbarCss}</style>
      <style>{focusRingReset}</style>
      <HostPanelErrorBoundary
        owner={entry.projectId + ":" + entry.key}
        locale={snapshot.locale}
        onError={(cause) => onError(String(cause))}
      >
        <ApplicationPlatformProvider platform={entry.rendererPlatform}>
          {React.createElement(entry.renderer, {
            ...(entry.loadPanel ? { loadPanel: entry.loadPanel } : {}),
            ...(entry.projectResources ? { projectResources: entry.projectResources } : {}),
            ...(entry.presentationState ? { presentationState: entry.presentationState } : {}),
            api,
            overlayRoot: overlay.portal,
            snapshot,
            active,
          })}
          <PanelCommit entryKey={entry.key} onCommit={onCommit} />
        </ApplicationPlatformProvider>
      </HostPanelErrorBoundary>
    </>,
    root,
  );
}, (a, b) =>
  a.entry === b.entry && a.active === b.active &&
  a.onCommit === b.onCommit && a.onError === b.onError &&
  a.snapshot.locale === b.snapshot.locale && a.snapshot.slot === b.snapshot.slot &&
  a.snapshot.slotId === b.snapshot.slotId && a.snapshot.theme === b.snapshot.theme &&
  a.snapshot.view === b.snapshot.view && a.snapshot.conversation === b.snapshot.conversation,
);

function PanelCommit({
  entryKey,
  onCommit,
}: {
  entryKey: string;
  onCommit: (key: string) => void;
}) {
  React.useLayoutEffect(() => onCommit(entryKey), [entryKey, onCommit]);
  return null;
}
