import { useCallback, useRef, useState } from "react";
import { initialTabs, type TabsState } from "./file-tabs";
export function useFileTabs(initial: TabsState = initialTabs) {
  const [state, setState] = useState(initial);
  const current = useRef(state);
  const update = useCallback((change: (state: TabsState) => TabsState) => {
    current.current = change(current.current);
    setState(current.current);
  }, []);
  return { state, current, update };
}
