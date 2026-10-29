import { peekPluginCatalog, readPluginCatalog } from "../../app/plugin-catalog";
import { useStableEvent } from "../chat/useStableEvent";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useMemo,
} from "react";
import type { PluginUiDescriptor, ToolDefinition } from "@anypal/contracts";
import { createCatalogRefresh } from "./catalog-refresh";
const emptyDescriptors: readonly PluginUiDescriptor[] = [];

const Context = createContext({
  projectId: "",
  sessionId: "",
  descriptors: [] as readonly PluginUiDescriptor[],
  uiReady: false,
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
});
export const usePluginUi = () => useContext(Context);
export function PluginUiProvider({
  projectId,
  sessionId,
  openConversation,
  children,
}: {
  projectId: string;
  sessionId: string;
  openConversation: (id: string, messageId?: string) => Promise<boolean>;
  children: React.ReactNode;
}): React.JSX.Element {
  const scope = JSON.stringify([projectId, sessionId]);
  const [catalogSnapshot, setCatalogSnapshot] = useState<{
    projectId: string;
    items: readonly PluginUiDescriptor[];
  }>({ projectId, items: [] });
  const descriptors =
    catalogSnapshot.projectId === projectId
      ? catalogSnapshot.items
      : emptyDescriptors;
  const [revisions, setRevisions] = useState<Record<string, number>>({});
  const [codeRevisions, setCodeRevisions] = useState<Record<string, number>>(
    {},
  );
  const [uiStatus, setUiStatus] = useState({
    scope,
    ready: false,
    error: "",
  });
  const uiReady = uiStatus.scope === scope && uiStatus.ready;
  const catalogError = uiStatus.scope === scope ? uiStatus.error : "";
  const [toolSnapshot, setToolSnapshot] = useState<{
    scope: string;
    tools: readonly ToolDefinition[];
  }>();
  const cached = peekPluginCatalog(projectId, sessionId || undefined);
  const currentTools = toolSnapshot?.scope === scope ? toolSnapshot : undefined;
  const tools = useMemo(
    () =>
      currentTools?.tools ??
      cached?.plugins.flatMap((item) => item.toolDefinitions) ??
      [],
    [cached, currentTools],
  );
  const toolsReady = !!cached || !!currentTools;
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const previousProject = useRef(projectId);
  const [openId, open] = useState("");
  const refreshRef = useRef(() => {});
  const refreshCatalog = useStableEvent(() => {
    setUiStatus({ scope, ready: false, error: "" });
    refreshRef.current();
  });
  useEffect(() => {
    const catalog = createCatalogRefresh({
      loadUi: () =>
        window.pal.plugins.uiList(projectId, sessionId || undefined),
      loadTools: async () => {
        const snapshot = await readPluginCatalog(
          projectId,
          sessionId || undefined,
        );
        const definitions = new Map(
          snapshot.plugins
            .flatMap((item) => item.toolDefinitions)
            .map((tool) => [tool.id, tool]),
        );
        // MCP and host tools belong to the registry, not a plugin manifest. Keep their
        // public metadata for historical labels even when the tool is disabled.
        try {
          const registered = await window.pal.tools.settings({
            projectId,
            ...(sessionId ? { sessionId } : {}),
          });
          for (const tool of registered.tools)
            definitions.set(tool.definition.id, tool.definition);
        } catch {
          /* Plugin metadata remains usable if the registry read fails. */
        }
        return [...definitions.values()];
      },
      ui: (items) => {
        setCatalogSnapshot({ projectId, items });
        setUiStatus({ scope, ready: true, error: "" });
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
      error: (error) =>
        setUiStatus((previous) => ({
          scope,
          ready: previous.scope === scope && previous.ready,
          error,
        })),
    });
    const refresh = catalog.refresh;
    refreshRef.current = refresh;
    setUiStatus({ scope, ready: false, error: "" });
    if (previousProject.current !== projectId) {
      setCatalogSnapshot({ projectId, items: [] });
    }
    previousProject.current = projectId;
    open("");
    refresh();
    const unsubscribe = window.pal.plugins.onUiChanged((event) => {
      if (event.codeChanged && event.owner) {
        const owner = event.owner;
        setCodeRevisions((value) => ({
          ...value,
          [owner]: (value[owner] ?? 0) + 1,
        }));
      }
      if (!event.sessionId || event.sessionId === sessionRef.current) refresh();
      if (!event.sessionId || event.sessionId === sessionRef.current)
        setRevisions((value) => ({
          ...value,
          [event.owner ?? "*"]: (value[event.owner ?? "*"] ?? 0) + 1,
        }));
    });
    return () => {
      catalog.dispose();
      refreshRef.current = () => {};
      unsubscribe();
    };
  }, [projectId, sessionId]);
  useEffect(
    () =>
      window.pal.runs.onEvent((event) => {
        if (
          event.sessionId === sessionRef.current &&
          [
            "run.started",
            "run.completed",
            "run.failed",
            "run.cancelled",
          ].includes(event.type)
        ) {
          if (event.type === "run.started") refreshRef.current();
          setRevisions((value) => ({ ...value, "*": (value["*"] ?? 0) + 1 }));
        }
      }),
    [],
  );
  useEffect(() => open(""), [sessionId]);
  const stableOpenConversation = useStableEvent(openConversation);
  const value = useMemo(
    () => ({
      projectId,
      sessionId,
      descriptors,
      uiReady,
      catalogError,
      refreshCatalog,
      tools,
      toolsReady,
      revisions,
      codeRevisions,
      openId,
      open,
      openConversation: stableOpenConversation,
    }),
    [
      projectId,
      sessionId,
      descriptors,
      uiReady,
      catalogError,
      refreshCatalog,
      tools,
      toolsReady,
      revisions,
      codeRevisions,
      openId,
      stableOpenConversation,
    ],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
