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
import type { PluginUiDescriptor, ToolDefinition } from "@modera/contracts";
import { createCatalogRefresh } from "./catalog-refresh";
const emptyDescriptors: readonly PluginUiDescriptor[] = [];

const Context = createContext({
  projectId: "",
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
  const scope = JSON.stringify([projectId, sessionId]);
  const [toolSnapshot, setToolSnapshot] = useState<{
    scope: string;
    tools: readonly ToolDefinition[];
  }>();
  const cached = peekPluginCatalog(projectId, sessionId || undefined);
  const currentTools = toolSnapshot?.scope === scope ? toolSnapshot : undefined;
  const tools = useMemo(
    () =>
      cached?.plugins.flatMap((item) => item.toolDefinitions) ??
      currentTools?.tools ??
      [],
    [cached, currentTools],
  );
  const toolsReady = !!cached || !!currentTools;
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const previousProject = useRef(projectId);
  const [openId, open] = useState("");
  const [catalogError, setCatalogError] = useState("");
  const refreshRef = useRef(() => {});
  const refreshCatalog = useStableEvent(() => refreshRef.current());
  useEffect(() => {
    const catalog = createCatalogRefresh({
      loadUi: () =>
        window.modera.plugins.uiList(projectId, sessionId || undefined),
      loadTools: () => readPluginCatalog(projectId, sessionId || undefined),
      ui: (items) => setCatalogSnapshot({ projectId, items }),
      tools: (snapshot) =>
        setToolSnapshot({
          scope,
          tools: snapshot.plugins.flatMap((item) => item.toolDefinitions),
        }),
      toolsError: () =>
        setToolSnapshot((previous) =>
          previous?.scope === scope ? previous : { scope, tools: [] },
        ),
      error: setCatalogError,
    });
    const refresh = catalog.refresh;
    refreshRef.current = refresh;
    setCatalogError("");
    if (previousProject.current !== projectId) {
      setCatalogSnapshot({ projectId, items: [] });
    }
    previousProject.current = projectId;
    open("");
    refresh();
    const unsubscribe = window.modera.plugins.onUiChanged((event) => {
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
      window.modera.runs.onEvent((event) => {
        if (
          event.sessionId === sessionRef.current &&
          [
            "run.started",
            "run.completed",
            "run.failed",
            "run.cancelled",
          ].includes(event.type)
        ) {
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
