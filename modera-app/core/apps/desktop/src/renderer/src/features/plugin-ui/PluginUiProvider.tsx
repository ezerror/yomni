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

const Context = createContext({
  projectId: "",
  sessionId: "",
  descriptors: [] as readonly PluginUiDescriptor[],
  tools: [] as readonly ToolDefinition[],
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
  const [descriptors, setDescriptors] = useState<readonly PluginUiDescriptor[]>(
    [],
  );
  const [revisions, setRevisions] = useState<Record<string, number>>({});
  const [codeRevisions, setCodeRevisions] = useState<Record<string, number>>(
    {},
  );
  const [tools, setTools] = useState<readonly ToolDefinition[]>([]);
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const previousProject = useRef(projectId);
  const [openId, open] = useState("");
  useEffect(() => {
    let active = true;
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      void Promise.all([
        window.modera.plugins.uiList(projectId, sessionId || undefined),
        window.modera.plugins.list(projectId, sessionId || undefined),
      ])
        .then(([items, snapshot]) => {
          if (active && generation === current) {
            setDescriptors(items);
            setTools(snapshot.plugins.flatMap((item) => item.toolDefinitions));
          }
        })
        .catch(() => {
          if (active && generation === current) setDescriptors([]);
        });
    };
    if (previousProject.current !== projectId) setDescriptors([]);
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
      active = false;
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
      tools,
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
      tools,
      revisions,
      codeRevisions,
      openId,
      stableOpenConversation,
    ],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
