import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Dialog } from "./dialog.js";
import { ArrowDown, ArrowUp, GripVertical, SlidersHorizontal } from "./icons.js";
import { Button, IconButton } from "./primitives.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs.js";

export type ActionBarPlacement = "auto" | "pinned" | "hidden";

interface EditorItem {
  id: string;
  label: string;
  placement: ActionBarPlacement;
}

export function ActionBarEditor({
  items,
  labels,
  onMove,
  onPlacement,
}: {
  items: readonly EditorItem[];
  labels: { pinned: string; hidden: string; up: string; down: string };
  onMove(source: string, destination: string): void;
  onPlacement(id: string, placement: ActionBarPlacement): void;
}) {
  const [dragged, setDragged] = useState<string>();
  return (
    <div className="yomni-overflow-action-editor">
      {items.map((item, index) => (
        <div
          key={item.id}
          className="yomni-overflow-action-edit-row"
          data-dragging={dragged === item.id || undefined}
          onDragOver={(event) => {
            if (dragged) event.preventDefault();
          }}
          onDrop={(event) => {
            if (dragged) {
              event.preventDefault();
              onMove(dragged, item.id);
            }
            setDragged(undefined);
          }}
        >
          <span
            className="yomni-overflow-action-grip"
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData("text/plain", item.id);
              event.dataTransfer.effectAllowed = "move";
              setDragged(item.id);
            }}
            onDragEnd={() => setDragged(undefined)}
            aria-hidden="true"
          >
            <GripVertical size={14} />
          </span>
          <span className="yomni-overflow-action-name">{item.label}</span>
          <IconButton
            variant="ghost"
            size="icon"
            aria-label={labels.up}
            title={labels.up}
            disabled={index === 0}
            onClick={() => onMove(item.id, items[index - 1]!.id)}
          >
            <ArrowUp size={14} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="icon"
            aria-label={labels.down}
            title={labels.down}
            disabled={index === items.length - 1}
            onClick={() => onMove(item.id, items[index + 1]!.id)}
          >
            <ArrowDown size={14} />
          </IconButton>
          <Button
            variant="ghost"
            size="small"
            aria-pressed={item.placement === "pinned"}
            onClick={() => onPlacement(item.id, item.placement === "pinned" ? "auto" : "pinned")}
          >
            {labels.pinned}
          </Button>
          <Button
            variant="ghost"
            size="small"
            aria-pressed={item.placement === "hidden"}
            onClick={() => onPlacement(item.id, item.placement === "hidden" ? "auto" : "hidden")}
          >
            {labels.hidden}
          </Button>
        </div>
      ))}
    </div>
  );
}

interface ActionBarGroup {
  key: string;
  title: string;
  order: number;
  render(): ReactNode;
  reset(): void;
}

const empty = { open: false, groups: [] as readonly ActionBarGroup[] };

function createLayoutStore() {
  let snapshot = empty;
  const listeners = new Set<() => void>();
  const update = (next: typeof empty) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  return {
    snapshot: () => snapshot.open ? snapshot : empty,
    hasGroups: () => snapshot.groups.length > 0,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setOpen: (open: boolean) => {
      if (snapshot.open !== open) update({ ...snapshot, open });
    },
    publish: (group: ActionBarGroup) => {
      const groups = snapshot.groups.filter((entry) => entry.key !== group.key);
      groups.push(group);
      groups.sort((a, b) => a.order - b.order);
      update({ ...snapshot, groups });
    },
    remove: (key: string) => {
      const groups = snapshot.groups.filter((group) => group.key !== key);
      if (groups.length !== snapshot.groups.length) {
        update({ open: snapshot.open && groups.length > 0, groups });
      }
    },
  };
}

const Context = createContext<ReturnType<typeof createLayoutStore> | null>(null);
export const useActionBarLayoutStore = () => useContext(Context);
const emptyStore = createLayoutStore();

/** Standalone bars have their own editor and no shared open state. */
export function useActionBarLayoutOpen(enabled = true) {
  const layout = useActionBarLayoutStore();
  const current = enabled ? layout : null;
  return useSyncExternalStore(
    (current ?? emptyStore).subscribe,
    () => current?.snapshot().open,
    () => undefined,
  );
}

export function useActionBarLayoutMenu() {
  const store = useActionBarLayoutStore() ?? emptyStore;
  return {
    hasGroups: useSyncExternalStore(store.subscribe, store.hasGroups, () => false),
    open: () => store.setOpen(true),
  };
}

interface LayoutLabels {
  title: string;
  resetGroup: string;
  done: string;
}

function LayoutDialog({ labels }: { labels: LayoutLabels }) {
  const store = useActionBarLayoutStore() ?? emptyStore;
  const { open, groups } = useSyncExternalStore(store.subscribe, store.snapshot, () => empty);
  const [selection, setSelection] = useState<string>();
  const current = groups.find((group) => group.key === selection) ?? groups[0];
  if (!current || !open) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={store.setOpen}
      title={labels.title}
      icon={<SlidersHorizontal size={16} />}
      className="yomni-action-bar-layout-dialog"
      footerStart={<Button variant="ghost" size="small" onClick={current.reset}>{labels.resetGroup}</Button>}
      footer={<Button variant="primary" size="small" onClick={() => store.setOpen(false)}>{labels.done}</Button>}
    >
      <Tabs value={current.key} onValueChange={setSelection} variant="underline" size="small">
        <TabsList aria-label={labels.title}>
          {groups.map((group) => (
            <TabsTrigger key={group.key} value={group.key}>{group.title}</TabsTrigger>
          ))}
        </TabsList>
        {groups.map((group) => (
          <TabsContent key={group.key} value={group.key}>
            {group.key === current.key && group.render()}
          </TabsContent>
        ))}
      </Tabs>
    </Dialog>
  );
}

export function ActionBarLayoutProvider({ labels, children }: { labels: LayoutLabels; children: ReactNode }) {
  const [store] = useState(createLayoutStore);
  return (
    <Context.Provider value={store}>
      {children}
      <LayoutDialog labels={labels} />
    </Context.Provider>
  );
}
