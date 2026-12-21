import { slotOwnerNames, SlotOwnerDirectory } from "../../slot-owner-directory";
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
  use,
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
const VacantSlots = createContext<{
  projectId: string | undefined;
  accountKey: string;
  platform: ReturnType<typeof useApplicationPlatform>;
  slots: ReadonlySet<string>;
} | undefined>(undefined);
const emptyDescriptors: readonly PluginUiDescriptor[] = [];

/** Read metadata without mounting a view, for navigation, launchers and saved routes. */
export function useUiSlotDirectory(
  slot: string,
  scope?: { projectId?: string | null; sessionId?: string; active?: boolean },
): readonly PluginUiDescriptor[] {
  const current = usePluginUi({ select: "scope" });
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
      setState(previous => previous.key ? { descriptors: [] } : previous);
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
  return useMountedSlotState(slot, scope).descriptors;
}

export function useMountedSlotState(
  slot: string,
  scope?: { projectId?: string | null; sessionId?: string; active?: boolean },
  preparing = false,
) {
  // A retained tab supplies its own session. Only outlets that follow
  // the selection subscribe to the workspace's current session.
  const current = use(ProjectContext);
  const projectId = current.resolveProjectId(
    scope?.projectId === undefined ? current.projectId : scope.projectId,
  );
  const sessionId = scope?.sessionId ?? use(ScopeContext).sessionId;
  const index = use(VacantSlots);
  const vacant = index && index.accountKey === current.accountKey &&
    index.projectId === projectId && index.slots.has(slot);
  const { contributions, ready, error } = useApplicationContributions({
    slot,
    context: {
      ...(projectId ? { projectId } : {}),
      ...(sessionId ? { sessionId } : {}),
    },
    active: !vacant && (scope?.active ?? true),
  });
  const descriptors = useMemo(
    () =>
      contributions.length
        ? contributions.flatMap((item) => slotRenderer(item) ?? [])
        : emptyDescriptors,
    [contributions],
  );
  return { descriptors, hints: preparing && !vacant && !ready && !error ? use(BindingContext).descriptors : emptyDescriptors };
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
const ProjectResolver = createContext<{ resolveProjectId: ProjectScopeResolver }>({ resolveProjectId: domainProjectId });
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
type Scope = Omit<Binding, "descriptors" | "catalogError" | "refreshCatalog">;
type ToolScope = Scope & Pick<typeof defaults, "tools" | "toolsReady">;
type UpdateScope = Scope & Pick<typeof defaults, "revisions">;
type ProjectScope = Omit<Scope, "sessionId">;
const ProjectContext = createContext<ProjectScope>(defaults);
const ScopeContext = createContext<Scope>(defaults);
const ToolContext = createContext<ToolScope>(defaults);
const UpdateContext = createContext<UpdateScope>(defaults);
// Dock layout and module consumers don't need every plugin view revision.
export const usePluginBinding = () => useContext(BindingContext);
// React's use() can switch between contexts. Restrict the return type too,
// so a consumer can't accidentally depend on a field it doesn't observe.
export function usePluginUi(options: { select: "project" }): ProjectScope;
export function usePluginUi(options: { select: "scope" }): Scope;
export function usePluginUi(options: { select: "tools"; observeRevisions: boolean; observeTools?: boolean }): ToolScope & Pick<UpdateScope, "revisions">;
export function usePluginUi(options: { select: "tools" }): ToolScope;
export function usePluginUi(options: { select: "view"; mounted: boolean }): UpdateScope & Pick<Binding, "descriptors">;
export function usePluginUi(options: { select: "updates" }): UpdateScope;
export function usePluginUi(options: { select: "binding" }): Binding;
/** Read-only consumers may skip owner invalidations. Their revisions map stays empty. */
export function usePluginUi(options?: { observeRevisions?: boolean }): typeof defaults;
export function usePluginUi(options: {
  select?: "project" | "scope" | "tools" | "updates" | "binding" | "view";
  mounted?: boolean;
  observeTools?: boolean;
  observeRevisions?: boolean;
} = {}) {
  switch (options.select) {
    case "project": return use(ProjectContext);
    case "scope": return use(ScopeContext);
    case "tools": {
      // Consumers that only need tools during an active interaction can
      // subscribe on demand. The provider still owns the authoritative list.
      const tools = options.observeTools === false
        ? { ...use(ScopeContext), tools: defaults.tools, toolsReady: false }
        : use(ToolContext);
      if (options.observeRevisions === undefined) return tools;
      const revisions = options.observeRevisions ? use(UpdateContext).revisions : defaults.revisions;
      return { ...tools, revisions };
    }
    case "view": {
      const updates = use(UpdateContext);
      const descriptors = options.mounted ? emptyDescriptors : use(BindingContext).descriptors;
      return { ...updates, descriptors };
    }
    case "updates": return use(UpdateContext);
    case "binding": return use(BindingContext);
    default: return use(options.observeRevisions === false ? Resources : Context);
  }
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
  const inherited = useContext(ProjectResolver);
  const resolveProjectId =
    suppliedResolveProjectId ?? inherited.resolveProjectId;
  const resolver = useMemo(() => ({ resolveProjectId }), [resolveProjectId]);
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
    empty?: readonly string[] | undefined;
  }>({ projectId, items: [] });
  // The host proves absence across all sessions, without relying on the
  // current session's visibility filter. A new pane can use its parent’s
  // project snapshot until its own directory arrives.
  const inheritedVacancies = useContext(VacantSlots);
  const vacant = useMemo(() => {
    const project = resolveProjectId(projectId);
    if (catalogSnapshot.projectId === projectId && catalogSnapshot.empty)
      return { projectId: project, accountKey, platform, slots: new Set(catalogSnapshot.empty) };
    return inheritedVacancies?.platform === platform && inheritedVacancies.accountKey === accountKey &&
      inheritedVacancies.projectId === project ? inheritedVacancies : undefined;
  }, [catalogSnapshot, accountKey, platform, inheritedVacancies, resolveProjectId, projectId]);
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
    names?: ReturnType<typeof slotOwnerNames>;
    platform: typeof platform;
  }>();
  const currentTools = toolSnapshot?.scope === scope && toolSnapshot.platform === platform ? toolSnapshot : undefined;
  const directory = useMemo(() => ({
    platform, projectId, sessionId, names: currentTools?.names,
  }), [platform, projectId, sessionId, currentTools?.names]);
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
  const discoveryChangedRef = useRef(() => {});
  const refreshCatalog = useStableEvent(() => {
    setUiStatus({ scope, error: "" });
    refreshRef.current();
  });
  useEffect(() => {
    const client = scopedPlugins(resolveProjectId(projectId), sessionId || undefined, platform);
    // Share the static snapshot only inside this refresh. A later owner
    // invalidation must never reuse an older request or a different scope.
    type Presentation = ReturnType<typeof client.presentation>;
    let nextUi: (() => Presentation) | undefined;
    let nextTools: (() => Presentation) | undefined;
    let staticTools: Promise<{ tools: Map<string, ToolDefinition>; names: ReturnType<typeof slotOwnerNames> }> | undefined;
    const readStaticTools = () => {
      if (!staticTools) {
        const read = nextTools;
        nextTools = undefined;
        const request = (read ? read() : client.list())
          .then(snapshot => ({
            tools: new Map(snapshot.plugins
              .flatMap(item => item.toolDefinitions)
              .map(tool => [tool.id, tool])),
            names: slotOwnerNames(snapshot),
          }));
        staticTools = request;
        void request.catch(() => {
          if (staticTools === request) staticTools = undefined;
        });
      }
      return staticTools;
    };
    const catalog = createCatalogRefresh({
      loadUi: () => {
        const read = nextUi;
        nextUi = undefined;
        return read
          ? read().then(snapshot => ({ items: snapshot.ui, empty: snapshot.emptyUiSlots }))
          : client.uiDirectory().then(items => ({ items, empty: undefined }));
      },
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
        const definitions = new Map(declared.tools);
        for (const tool of runtime?.tools ?? [])
          definitions.set(tool.definition.id, tool.definition);
        return { tools: [...definitions.values()], names: declared.names };
      },
      // The newly authorized directory often has identical declarations.
      // Preserve their identity so a session change does not invalidate
      // every dock consumer a second time when the read finishes.
      ui: ({ items, empty }) => setCatalogSnapshot(previous => {
        const same = previous.projectId === projectId && previous.items.length === items.length &&
          JSON.stringify(previous.items) === JSON.stringify(items);
        if (same && previous.scope === scope && JSON.stringify(previous.empty) === JSON.stringify(empty)) return previous;
        return { projectId, scope, empty, items: same ? previous.items : items };
      }),
      tools: (snapshot) =>
        setToolSnapshot({
          scope,
          platform,
          ...snapshot,
        }),
      toolsError: () =>
        setToolSnapshot((previous) =>
          previous?.scope === scope && previous.platform === platform ? previous : { scope, platform, tools: [] },
        ),
      error: (error) => setUiStatus((before) =>
        before.scope === scope && before.error === error ? before : { scope, error },
      ),
    });
    let unsubscribeTools = () => {};
    const observeTools = () => {
      unsubscribeTools();
      // Passive transcripts consume only static declarations. They still
      // follow plugin enablement and code changes via the catalog below.
      if (!toolDiscovery.current) {
        unsubscribeTools = () => {};
        return;
      }
      unsubscribeTools = observeServiceEvents(
        (signal) => services.tools.changes(signal),
        () => {
          if (toolDiscovery.current) catalog.refreshTools();
        },
      );
    };
    const refresh = () => {
      staticTools = undefined;
      // Each refresh lane consumes this snapshot at most once. Start the
      // request only when a lane can run, so a burst of invalidations while
      // both lanes are busy only schedules one new read.
      if (typeof client.presentation === "function") {
        let snapshot: Presentation | undefined;
        nextTools = nextUi = () => (snapshot ??= client.presentation());
      }
      // An updated declaration can also replace the dynamic provider.
      observeTools();
      catalog.refresh();
    };
    lastDiscovery.current = toolDiscovery.current;
    refreshRef.current = refresh;
    discoveryChangedRef.current = () => {
      observeTools();
      if (toolDiscovery.current) catalog.refreshTools();
    };
    refreshRunRef.current = () => {
      catalog.refreshUi();
      catalog.ensureTools();
    };
    setUiStatus((before) => before.scope === scope && !before.error ? before : { scope, error: "" });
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
      discoveryChangedRef.current = () => {};
      unsubscribe();
      unsubscribeTools();
    };
  }, [projectId, sessionId, platform, services, resolveProjectId, parentCode?.platform]);
  useEffect(() => {
    if (discoverTools !== lastDiscovery.current) discoveryChangedRef.current();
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
  const project = useMemo(
    () => ({
      accountKey, projectId, resolveProjectId, codeRevisions,
      open, openConversation: stableOpenConversation, actions,
    }),
    [accountKey, projectId, resolveProjectId, codeRevisions, stableOpenConversation, actions],
  );
  const identity = useMemo(() => ({ ...project, sessionId }), [project, sessionId]);
  const toolContext = useMemo(() => ({ ...identity, tools, toolsReady }), [identity, tools, toolsReady]);
  const updates = useMemo(() => ({ ...identity, revisions }), [identity, revisions]);
  const binding = useMemo(
    () => ({ ...identity, descriptors, catalogError, refreshCatalog }),
    [identity, descriptors, catalogError, refreshCatalog],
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
          <CodeScope.Provider value={codeScope}>
            <ProjectResolver.Provider value={resolver}>
              <ProjectContext.Provider value={project}>
                <ScopeContext.Provider value={identity}>
                  <ToolContext.Provider value={toolContext}>
                    <UpdateContext.Provider value={updates}>
                      <SlotOwnerDirectory.Provider value={directory}>
                        <VacantSlots.Provider value={vacant}>{children}</VacantSlots.Provider>
                      </SlotOwnerDirectory.Provider>
                    </UpdateContext.Provider>
                  </ToolContext.Provider>
                </ScopeContext.Provider>
              </ProjectContext.Provider>
            </ProjectResolver.Provider>
          </CodeScope.Provider>
        </BindingContext.Provider>
      </Resources.Provider>
    </Context.Provider>
  );
}
