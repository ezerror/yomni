import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";

const tabType = "application/x-yomni-panel-tab";
type Target = { key: string; edge: "before" | "after" };

/** Native drag feedback stays local; only a valid drop commits workspace layout. */
export function useTabReorder(
  workspace: string,
  keys: readonly string[],
  reorder: (key: string, target: string, edge: Target["edge"]) => void,
) {
  const source = useRef<{ key: string; workspace: string } | null>(null);
  const [dragging, setDragging] = useState<string>();
  const [target, setTarget] = useState<Target>();
  const end = () => {
    source.current = null;
    setDragging(undefined);
    setTarget(undefined);
  };
  useEffect(() => {
    end();
    return () => {
      source.current = null;
    };
  }, [workspace]);
  const valid = () =>
    source.current?.workspace === workspace &&
    keys.includes(source.current.key);
  const edgeAt = (event: DragEvent<HTMLElement>): Target["edge"] => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientX < rect.left + rect.width / 2 ? "before" : "after";
  };
  return {
    dragging,
    target,
    end,
    onKeyDown(event: KeyboardEvent<HTMLElement>, key: string) {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
      if (
        !(event.target instanceof HTMLElement) ||
        event.target.getAttribute("role") !== "tab"
      )
        return;
      const direction =
        event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      if (!direction) return;
      event.preventDefault();
      const adjacent = keys[keys.indexOf(key) + direction];
      if (adjacent) reorder(key, adjacent, direction < 0 ? "before" : "after");
    },
    start(event: DragEvent<HTMLElement>, key: string) {
      source.current = { key, workspace };
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(tabType, key);
      setDragging(key);
    },
    over(event: DragEvent<HTMLElement>, key: string) {
      if (!valid() || !event.dataTransfer.types.includes(tabType)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const edge = edgeAt(event);
      setTarget((previous) =>
        previous?.key === key && previous.edge === edge
          ? previous
          : { key, edge },
      );
      const strip = event.currentTarget.parentElement;
      if (strip) {
        const rect = strip.getBoundingClientRect();
        if (event.clientX < rect.left + 28) strip.scrollLeft -= 16;
        else if (event.clientX > rect.right - 28) strip.scrollLeft += 16;
      }
    },
    drop(event: DragEvent<HTMLElement>, key: string) {
      if (
        !valid() ||
        event.dataTransfer.getData(tabType) !== source.current?.key
      )
        return;
      event.preventDefault();
      reorder(source.current!.key, key, edgeAt(event));
      end();
    },
  };
}
