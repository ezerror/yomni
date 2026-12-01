import { useEffect, useState, type DragEvent } from "react";
import { acceptPanelDrop } from "./panel-placement";

export function usePanelDrop(
  type: string,
  enabled: boolean,
  move: (instance: string) => void,
) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!over) return;
    const end = () => setOver(false);
    window.addEventListener("dragend", end);
    return () => window.removeEventListener("dragend", end);
  }, [over]);
  return {
    "data-panel-drop": (enabled && over) || undefined,
    onDragOver(event: DragEvent<HTMLElement>) {
      if (acceptPanelDrop(event, type, enabled)) setOver(true);
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
        setOver(false);
    },
    onDrop(event: DragEvent<HTMLElement>) {
      if (!acceptPanelDrop(event, type, enabled)) return;
      setOver(false);
      const instance = event.dataTransfer.getData(type);
      if (instance) move(instance);
    },
  };
}
