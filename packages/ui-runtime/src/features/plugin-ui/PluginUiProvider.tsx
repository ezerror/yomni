import { domainProjectId, type ProjectScopeResolver } from "../../scope";
import {
  useApplicationServices,
  scopedPlugins,
  observePluginChanges,
  observeServiceEvents,
  affectsPluginDeclarations,
} from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useStableEvent } from "../../hooks/useStableEvent";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useMemo,
} from "react";
import type {
  PluginSlotItem,
  PluginUiDescriptor,
  ToolDefinition,
} from "@yomni/contracts";
import { legacyUiSlotId } from "@yomni/contracts";
import { useApplicationContributions } from "../../ApplicationContribution";
import { usePagePreparation } from "../../page-transition";
import { createCatalogRefresh } from "./catalog-refresh";
const emptyDescriptors: readonly PluginUiDescriptor[] = [];

/** Read metadata without mounting a view, for navigation, launchers and saved routes. */
export function useUiSlotDirectory(
  slot: string,
  scope?: { projectId?: string | null; sessionId?: string; active?: boolean },
): readonly PluginUiDescriptor[] {
  const current = usePluginBinding();
  const platform = useApplicationPlatform();
  const projectId =
    scope?.projectId === undefined ? current.projectId : scope.projectId;
  const sessionId = scope?.sessionId ?? current.sessionId;
  const active = scope?.active ?? true;
  const key = JSON.stringify([projectId, sessionId, slot]);
  const [state, setState] = useState<{
    key?: string;
    descriptors: readonly PluginUiDescriptor[];
  }>({ descriptors: [] });
  usePagePreparation(active && state.key !== key);
  useEffect(() => {
    let alive = true,
      revision = 0;
    if (!active) {
      setState({ key, descriptors: [] });
      return;
    }
    const refresh = async () => {
      const request = ++revision;
      try {
        const descriptors = await scopedPlugins(
          current.resolveProjectId(projectId),
          sessionId || undefined,
          platform,
        ).uiSlotDirectory(slot);
        if (alive && revision === request) setState({ key, descriptors });
      } catch {
        /* The existing catalog error UI owns retry feedback; other positions stay usable. */
        if (alive && revision === request)
          setState((previous) => previous.key === key ? previous : { key, descriptors: [] });
      }
    };
    void refresh();
    const stop = observePluginChanges((event) => {
      if (affectsPluginDeclarations(event) && (!event.sessionId || event.sessionId === sessionId)) void refresh();
    }, platform);
    return () => {
      alive = false;
      ++revision;
      stop();
    };
  }, [key, active, platform, current.resolveProjectId]);
  return active && state.key === key ? state.descriptors : emptyDescriptors;
}

/** The host enriches a renderer binding only after validating its owning contribution. */
export function slotRenderer(
  item: PluginSlotItem,
): PluginUiDescriptor | undefined {
  const descriptor = item.content.descriptor as PluginUiDescriptor | undefined;
  return descriptor &&
    item.content.renderer === item.id &&
    descriptor.id === item.id &&
    descriptor.owner === item.owner
    ? descriptor
    : undefined;
}

/** Compatibility with installed plugins using the former position names. */
export function useUiPosition(
  position: PluginUiDescriptor["slot"],
  scope?: { projectId?: string | null; sessionId?: string; active?: boolean },
) {
  return useUiSlotDirectory(legacyUiSlotId(position), scope);
}

/** Display a plugin-owned slot for precisely the lifetime and scope of this outlet. */
export function useMountedUiSlot(
  slot: string,
  scope?: { projectId?: string | null; sessionId?: string; active?: boolean },
): readonly PluginUiDescriptor[] {
  const current = usePluginBinding();
  const projectId = current.resolveProjectId(
    scope?.projectId === undefined ? current.projectId : scope.projectId,
  );
  const sessionId = scope?.sessionId ?? current.sessionId;
  const { contributions } = useApplicationContributions({
    slot,
    context: {
      ...(projectId ? { projectId } : {}),
      ...(sessionId ? { sessionId } : {}),
    },
    active: scope?.active ?? true,
  });
  return useMemo(
    () =>
      contributions.length
        ? contributions.flatMap((item) => slotRenderer(item) ?? [])
        : emptyDescriptors,
    [contributions],
  );
}

/** Local callbacks carry presentation behavior; they never cross service transport. */
export interface PluginUiActions {
  observeRunEvents(
    listener: (event: import("@yomni/contracts").RunEvent) => void,
  ): () => void;
  resolveWorkspace(
    projectId?: string,
    sessionId?: string,
  ): Promise<{ path?: string | undefined }>;
  resolveChildPanel(
    id: string,
    parentSessionId: string,
  ): Promise<{ id: string; title: string } | undefined>;
  submitComposer(projectId: string, sessionId: string): Promise<void>;
  importSkill(path: string): Promise<void>;
  renderChildConversation?:
    | ((sessionId: string) => React.ReactNode)
    | undefined;
  renderError?:
    | ((
        props: import("../errors/OperationErrorCard").RuntimeErrorProps,
      ) => React.ReactNode)
    | undefined;
}
const missing = () => Promise.reject(new Error("This action is unavailable"));
const defaultActions: PluginUiActions = {
  observeRunEvents: () => () => {},
  resolveWorkspace: async () => ({}),
  resolveChildPanel: async () => undefined,
  submitComposer: missing,
  importSkill: missing,
};

// Nested conversation surfaces bind their own ports, but load the same
// static renderer code when they share the application platform.
const CodeScope = createContext<{ platform: ReturnType<typeof useApplicationPlatform>; revisions: Record<string, number> } | undefined>(undefined);
const defaults = {
  accountKey: "",
  projectId: "",
  resolveProjectId: domainProjectId as ProjectScopeResolver,
  sessionId: "",
  descriptors: [] as readonly PluginUiDescriptor[],
  catalogError: "",
  refreshCatalog: () => {},
  tools: [] as readonly ToolDefinition[],
  toolsReady: false,
  revisions: {} as Record<string, number>,
  codeRevisions: {} as Record<string, number>,
  openId: "",
  open: (_id: string) => {},
  openConversation: async (
    _id: string,
    _messageId?: string,
  ): Promise<boolean> => false,
  actions: defaultActions,
};
const Context = createContext(defaults);
const Resources = createContext(defaults);
type Binding = Omit<typeof defaults, "revisions" | "tools" | "toolsReady" | "openId">;
const BindingContext = createContext<Binding>(defaults);
// Dock layout and module consumers don't need every plugin view revision.
export const usePluginBinding = () => useContext(BindingContext);
/** Read-only consumers may skip owner invalidations. Their revisions map stays empty. */
export function usePluginUi({ observeRevisions = true }: { observeRevisions?: boolean } = {}) {
  return useContext(observeRevisions ? Context : Resources);
}
export function PluginUiProvider({
  projectId,
  sessionId,
  openConversation,
  children,
  actions: suppliedActions,
  accountKey = "",
  resolveProjectId: suppliedResolveProjectId,
  discoverTools = true,
}: {
  projectId: string;
  sessionId: string;
  openConversation: (id: string, messageId?: string) => Promise<boolean>;
  children: React.ReactNode;
  actions?: Partial<PluginUiActions> | undefined;
  accountKey?: string;
  /** Passive history uses declared metadata without starting runtime discovery. */
  discoverTools?: boolean;
  /** The location owner maps its local navigation scope to a domain project. */
  resolveProjectId?: ProjectScopeResolver | undefined;
}): React.JSX.Element {
  const inherited = usePluginBinding();
  const resolveProjectId =
    suppliedResolveProjectId ?? inherited.resolveProjectId;
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  const actions = useMemo(
    () => ({ ...defaultActions, ...suppliedActions }),
    [suppliedActions],
  );
  const scope = JSON.stringify([projectId, sessionId]);
  const [catalogSnapshot, setCatalogSnapshot] = useState<{
    projectId: string;
    scope?: string;
    items: readonly PluginUiDescriptor[];
  }>({ projectId, items: [] });
  const descriptors =
    catalogSnapshot.projectId === projectId
      ? catalogSnapshot.items
      : emptyDescriptors;
  const [revisions, setRevisions] = useState<Record<string, number>>({});
  const parentCode = useContext(CodeScope);
  const [localRevisions, setCodeRevisions] = useState<Record<string, number>>(
    {},
  );
  const codeScope = useMemo(() => parentCode?.platform === platform
    ? parentCode : { platform, revisions: localRevisions }, [parentCode, platform, localRevisions]);
  const codeRevisions = codeScope.revisions;
  const [uiStatus, setUiStatus] = useState({
    scope,
    error: "",
  });
  const catalogError = uiStatus.scope === scope ? uiStatus.error : "";
  const [toolSnapshot, setToolSnapshot] = useState<{
    scope: string;
    tools: readonly ToolDefinition[];
  }>();
  const currentTools = toolSnapshot?.scope === scope ? toolSnapshot : undefined;
  const tools = useMemo(() => currentTools?.tools ?? [], [currentTools]);
  const toolsReady = !!currentTools;
  usePagePreparation((catalogSnapshot.scope !== scope && !catalogError) || !toolsReady);
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const previousProject = useRef(projectId);
  const [openId, open] = useState("");
  const toolDiscovery = useRef(discoverTools);
  toolDiscovery.current = discoverTools;
  const lastDiscovery = useRef(discoverTools);
  const refreshRef = useRef(() => {});
  const refreshRunRef = useRef(() => {});
  const refreshToolsRef = useRef(() => {});
  const refreshCatalog = useStableEvent(() => {
    setUiStatus({ scope, error: "" });
    refreshRef.current();
  });
  useEffect(() => {
    let staticTools: Promise<Map<string, ToolDefinition>> | undefined;
    const readStaticTools = () => {
      if (!staticTools) {
        const request = scopedPlugins(
          resolveProjectId(projectId),
          sessionId || undefined,
          platform,
        )
          .list()
          .then(
            (snapshot) =>
              new Map(
                snapshot.plugins
                  .flatMap((item) => item.toolDefinitions)
                  .map((tool) => [tool.id, tool]),
              ),
          );
        staticTools = request;
        void request.catch(() => {
          if (staticTools === request) staticTools = undefined;
        });
      }
      return staticTools;
    };
    const catalog = createCatalogRefresh({
      loadUi: () =>
        scopedPlugins(
          resolveProjectId(projectId),
          sessionId || undefined,
          platform,
        ).uiDirectory(),
      loadTools: async () => {
        // Dynamic providers may publish tools absent from their static manifests.
        const registered = toolDiscovery.current
          ? services.tools.settings({
            scope: {
              ...(resolveProjectId(projectId)
                ? { projectId: resolveProjectId(projectId)! }
                : {}),
              ...(sessionId ? { sessionId } : {}),
            },
          }).catch(() => undefined)
          : undefined;
        const [declared, runtime] = await Promise.all([readStaticTools(), registered]);
        const definitions = new Map(declared);
        for (const tool of runtime?.tools ?? [])
          definitions.set(tool.definition.id, tool.definition);
        return [...definitions.values()];
      },
      ui: (items) => {
        setCatalogSnapshot({ projectId, scope, items });
        setUiStatus({ scope, error: "" });
      },
      tools: (snapshot) =>
        setToolSnapshot({
          scope,
          tools: snapshot,
        }),
      toolsError: () =>
        setToolSnapshot((previous) =>
          previous?.scope === scope ? previous : { scope, tools: [] },
        ),
      error: (error) => setUiStatus({ scope, error }),
    });
    let unsubscribeTools = () => {};
    const refresh = () => {
      staticTools = undefined;
      catalog.refresh();
      // The provider may have been enabled again or replaced since the last directory.
      unsubscribeTools();
      unsubscribeTools = observeServiceEvents(
        (signal) => services.tools.changes(signal),
        () => {
          if (toolDiscovery.current) catalog.refreshTools();
        },
      );
    };
    refreshRef.current = refresh;
    refreshToolsRef.current = () => catalog.refreshTools();
    refreshRunRef.current = () => {
      catalog.refreshUi();
      catalog.ensureTools();
    };
    setUiStatus({ scope, error: "" });
    if (previousProject.current !== projectId) {
      setCatalogSnapshot({ projectId, items: [] });
    }
    previousProject.current = projectId;
    open("");
    refresh();
    const unsubscribe = observePluginChanges((event) => {
      if (parentCode?.platform !== platform && event.codeChanged && event.owner) {
        const owner = event.owner;
        setCodeRevisions((value) => ({
          ...value,
          [owner]: (value[owner] ?? 0) + 1,
        }));
      }
      if (!event.sessionId || event.sessionId === sessionRef.current) {
        if (affectsPluginDeclarations(event)) refresh();
        // Content updates invalidate the owner view below. Slot metadata
        // changes only when the host changes declarations.
      }
      if (
        (event.kind !== "connections" || event.codeChanged) &&
        (!event.sessionId || event.sessionId === sessionRef.current)
      )
        setRevisions((value) => ({
          ...value,
          [event.owner ?? "*"]: (value[event.owner ?? "*"] ?? 0) + 1,
        }));
    }, platform);
    return () => {
      catalog.dispose();
      refreshRef.current = () => {};
      refreshRunRef.current = () => {};
      refreshToolsRef.current = () => {};
      unsubscribe();
      unsubscribeTools();
    };
  }, [projectId, sessionId, platform, services, resolveProjectId, parentCode?.platform]);
  useEffect(() => {
    if (discoverTools && !lastDiscovery.current) refreshToolsRef.current();
    lastDiscovery.current = discoverTools;
  }, [discoverTools]);
  useEffect(
    () =>
      actions.observeRunEvents((event) => {
        if (
          event.sessionId === sessionRef.current &&
          [
            "run.started",
            "run.completed",
            "run.failed",
            "run.cancelled",
          ].includes(event.type)
        ) {
          if (event.type === "run.started") refreshRunRef.current();
          setRevisions((value) => ({ ...value, "*": (value["*"] ?? 0) + 1 }));
        }
      }),
    [actions],
  );
  useEffect(() => open(""), [sessionId]);
  const stableOpenConversation = useStableEvent(openConversation);
  const binding = useMemo(
    () => ({
      accountKey,
      projectId,
      resolveProjectId,
      sessionId,
      descriptors,
      catalogError,
      refreshCatalog,
      codeRevisions,
      open,
      openConversation: stableOpenConversation,
      actions,
    }),
    [
      accountKey,
      projectId,
      resolveProjectId,
      sessionId,
      descriptors,
      catalogError,
      refreshCatalog,
      codeRevisions,
      stableOpenConversation,
      actions,
    ],
  );
  const resources = useMemo(
    () => ({ ...binding, tools, toolsReady, openId, revisions: defaults.revisions }),
    [binding, tools, toolsReady, openId],
  );
  const value = useMemo(() => ({ ...resources, revisions }), [resources, revisions]);
  return (
    <Context.Provider value={value}>
      <Resources.Provider value={resources}>
        <BindingContext.Provider value={binding}>
          <CodeScope.Provider value={codeScope}>{children}</CodeScope.Provider>
        </BindingContext.Provider>
      </Resources.Provider>
    </Context.Provider>
  );
}
