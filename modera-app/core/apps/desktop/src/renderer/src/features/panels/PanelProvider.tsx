import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
} from "react";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { keysToClose } from "./panel-tab-operations";

export interface PanelTab {
  stageId?: string;
  key: string;
  id: string;
  resource?: string;
  title: string;
  sessionId: string;
  frontend: boolean;
}
const Context = createContext({
  stageTargets: new Map<string, HTMLElement>(),
  setStageTarget: (_id: string, _element: HTMLElement | null) => {},
  tabs: [] as PanelTab[],
  active: "",
  visible: false,
  toggle: () => {},
  showLauncher: () => {},
  select: (_key: string) => {},
  close: (_key: string) => {},
  closeSide: (_key: string, _side: "left" | "right") => {},
  open: (_id: string, _title: string, _resource?: string) => {},
  openWeb: (_url: string, _title: string): boolean => false,
  openFile: (_path: string, _title: string): boolean => false,
});
export const usePanels = () => useContext(Context);
export function PanelProvider({
  children,
  ensureSession,
}: {
  ensureSession: () => Promise<void>;
  children: React.ReactNode;
}): React.JSX.Element {
  const { descriptors, sessionId } = usePluginUi();
  const pending = useRef<
    { id: string; title: string; resource?: string } | undefined
  >(undefined);
  const [launchError, setLaunchError] = useState("");
  const [tabs, setTabs] = useState<PanelTab[]>([]);
  const [active, select] = useState("");
  const [visible, setVisible] = useState(false);
  const [stageTargets, setStageTargets] = useState(
    new Map<string, HTMLElement>(),
  );
  const setStageTarget = useCallback(
    (id: string, element: HTMLElement | null) => {
      setStageTargets((current) => {
        if (current.get(id) === element || (!element && !current.has(id)))
          return current;
        const next = new Map(current);
        if (element) next.set(id, element);
        else next.delete(id);
        return next;
      });
    },
    [],
  );
  const available = tabs;
  const closeKeys = (keys: Set<string>) => {
    if (keys.size === 0) return;
    const remaining = tabs.filter((item) => !keys.has(item.key));
    setTabs(remaining);
    if (keys.has(active)) {
      const previousIndex = tabs.findIndex((item) => item.key === active);
      select(remaining[Math.min(previousIndex, remaining.length - 1)]?.key ?? "");
    }
  };
  const open = (id: string, title: string, resource?: string) => {
    const descriptor = descriptors.find(
      (item) => item.id === id && item.slot === "panel",
    );
    if (!descriptor) return;
    if (
      descriptor.stageId &&
      !descriptors.some(
        (item) =>
          item.id === descriptor.stageId &&
          item.owner === descriptor.owner &&
          item.stage?.embedded,
      )
    )
      return;
    if (!sessionId && !descriptor.stageId) {
      if (pending.current) return;
      pending.current = { id, title, ...(resource ? { resource } : {}) };
      void ensureSession().catch((e) => {
        pending.current = undefined;
        setLaunchError(String(e));
      });
      return;
    }
    const key = JSON.stringify([id, resource ?? ""]);
    setTabs((current) =>
      current.some((tab) => tab.key === key)
        ? current
        : [
            ...current,
            {
              key,
              id,
              title,
              sessionId,
              frontend: Boolean(descriptor.frontend),
              ...(descriptor.stageId ? { stageId: descriptor.stageId } : {}),
              ...(resource ? { resource } : {}),
            },
          ],
    );
    setVisible(true);
    select(key);
  };
  useEffect(() => {
    setTabs((current) =>
      current.filter(
        (tab) =>
          !tab.stageId ||
          descriptors.some(
            (item) => item.id === tab.id && item.stageId === tab.stageId,
          ),
      ),
    );
  }, [descriptors]);
  useEffect(() => {
    if (
      sessionId &&
      pending.current &&
      descriptors.some((item) => item.id === pending.current!.id)
    ) {
      const next = pending.current;
      pending.current = undefined;
      open(next.id, next.title, next.resource);
    }
  }, [sessionId, descriptors]);
  useEffect(
    () =>
      window.modera.surfaces.onOpenPanel((value) => {
        if (value.sessionId === sessionId)
          open(value.id, value.title, value.resource);
      }),
    [sessionId, descriptors],
  );
  useEffect(
    () =>
      window.modera.surfaces.onClosePanel((value) => {
        setTabs((current) =>
          current.filter(
            (tab) =>
              !(
                tab.sessionId === value.sessionId &&
                tab.key === JSON.stringify([value.id, value.resource ?? ""])
              ),
          ),
        );
      }),
    [],
  );
  return (
    <Context.Provider
      value={{
        stageTargets,
        setStageTarget,
        tabs: available,
        visible,
        toggle: () => setVisible((value) => !value),
        showLauncher: () => {
          setVisible(true);
          select("");
        },
        active: available.some((tab) => tab.key === active) ? active : "",
        select,
        open,
        close: (key) => closeKeys(new Set([key])),
        closeSide: (key, side) => {
          closeKeys(keysToClose(tabs.map((tab) => tab.key), key, side));
        },
        openWeb: (url, title) => {
          const provider = descriptors.find(
            (item) => item.slot === "panel" && item.accepts === "web",
          );
          if (!provider) return false;
          open(provider.id, title, url);
          return true;
        },
        openFile: (path, title) => {
          const provider = descriptors.find(
            (item) => item.slot === "panel" && item.accepts === "file",
          );
          if (!provider) return false;
          open(provider.id, title, JSON.stringify({ path }));
          return true;
        },
      }}
    >
      {launchError && <p role="alert">{launchError}</p>}
      {children}
    </Context.Provider>
  );
}
