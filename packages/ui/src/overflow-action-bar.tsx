import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { placeActionBarItems } from "./action-bar-placement.js";
import { ActionBarEditor, useActionBarLayoutStore, type ActionBarPlacement } from "./action-bar-layout.js";
import { Ellipsis } from "./icons.js";
import { PopoverMorph } from "./popover-morph.js";
import { Button, IconButton } from "./primitives.js";

export interface OverflowActionBarItem {
  id: string;
  label?: string | undefined;
  defaultPlacement?: ActionBarPlacement | undefined;
  grow?: number | undefined;
  minInlineSize?: number | undefined;
  children: ReactNode;
}

interface Preference {
  id: string;
  placement: ActionBarPlacement;
}

export interface OverflowActionBarLabels {
  more: string;
  edit: string;
  done: string;
  reset: string;
  pinned: string;
  hidden: string;
  up: string;
  down: string;
  unnamed: string;
}

function readPreference(key: string | undefined): Preference[] {
  if (!key) return [];
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter(
          (item): item is Preference =>
            typeof item?.id === "string" &&
            ["auto", "pinned", "hidden"].includes(item.placement),
        )
      : [];
  } catch {
    return [];
  }
}

function ManagedAction({
  item,
  register,
  collapseEmpty,
}: {
  item: OverflowActionBarItem;
  register: (id: string, element: HTMLDivElement | null) => void;
  collapseEmpty?: boolean | undefined;
}) {
  const [host] = useState(() => {
    if (typeof document === "undefined") return null;
    const node = document.createElement("div");
    node.className = "yomni-overflow-action";
    node.dataset.actionId = item.id;
    return node;
  });
  useLayoutEffect(() => {
    register(item.id, host);
    return () => register(item.id, null);
  }, [host, item.id, register]);
  useLayoutEffect(() => {
    if (!host || !collapseEmpty || item.minInlineSize !== undefined) return;
    const update = () => {
      // Trusted plugin modules can leave their stylesheet mounted while rendering no UI.
      const hasContent = Array.from(host.childNodes).some((child) =>
        child instanceof Element
          ? child.localName !== "style"
          : child.nodeType === Node.TEXT_NODE && !!child.textContent?.trim(),
      );
      host.toggleAttribute("data-empty-content", !hasContent);
    };
    update();
    const observer = new MutationObserver((records) => {
      if (records.some(({ target }) => target === host || target.parentNode === host)) {
        update();
      }
    });
    observer.observe(host, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return () => {
      observer.disconnect();
      host.removeAttribute("data-empty-content");
    };
  }, [host, collapseEmpty, item.minInlineSize]);
  return host ? createPortal(item.children, host) : item.children;
}

export function OverflowActionBar({
  items,
  labels,
  orientation = "horizontal",
  placement,
  preferenceKey,
  editorGroup,
  widthBudget,
  stackLimit,
  expandedItemId,
  collapseEmpty,
  className,
}: {
  items: readonly OverflowActionBarItem[];
  labels: OverflowActionBarLabels;
  orientation?: "horizontal" | "vertical";
  placement?: "above-end" | "right-end" | undefined;
  preferenceKey?: string | undefined;
  /** Participate in the surrounding dialog instead of exposing a local editor. */
  editorGroup?: { title: string; order: number } | undefined;
  widthBudget?: number | undefined;
  /** Number of block contributions to keep inline before opening the popup. */
  stackLimit?: number | undefined;
  /** Give an active interaction the entire row until it finishes. */
  expandedItemId?: string | undefined;
  /** Keep empty contributions mounted without allocating space for them. */
  collapseEmpty?: boolean | undefined;
  className?: string | undefined;
}) {
  const [preferences, setPreferences] = useState(() =>
    readPreference(preferenceKey),
  );
  const [visible, setVisible] = useState<ReadonlySet<string>>();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [overflowHost, setOverflowHost] = useState<HTMLDivElement | null>(null);
  const layout = useActionBarLayoutStore();
  const bar = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const parking = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const ownEvents = useRef(new WeakSet<Event>());
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const popupId = useId();
  const vertical = orientation === "vertical";
  const stacked = stackLimit !== undefined;
  const combined = !!layout && !!editorGroup && !!preferenceKey;
  const editable = !!preferenceKey && !combined;
  const byId = new Map(items.map((item) => [item.id, item]));
  const saved = new Map(preferences.map((item) => [item.id, item.placement]));
  const placementOf = (id: string) =>
    saved.get(id) ?? byId.get(id)?.defaultPlacement ?? "auto";
  const order = [...new Set([...saved.keys(), ...byId.keys()])];
  const ordered = order.flatMap((id) => byId.get(id) ?? []);
  const available = ordered.filter((item) => placementOf(item.id) !== "hidden");
  const expanded = available.find((item) => item.id === expandedItemId);
  const groupKey = combined && items.length && !expanded ? preferenceKey : undefined;
  const overflow = available.filter((item) => visible && !visible.has(item.id));
  const showMore = items.length > 0 && (editable || overflow.length > 0);
  const measurementInputs = available.map((item) => ({
    id: item.id,
    minInlineSize: item.minInlineSize,
    priority: (item.grow ? 2 : 0) + (placementOf(item.id) === "pinned" ? 1 : 0),
  }));
  // With every fixed-size control inline, let the browser size the row as
  // soon as its plugins mount. Waiting for a resize callback here moves the
  // surrounding toolbar a frame after the controls become visible.
  const intrinsic = !vertical && !stacked && !expanded && widthBudget !== undefined &&
    !overflow.length && available.every(item => !item.grow && item.minInlineSize === undefined);
  const measurementKey = JSON.stringify(measurementInputs);
  const expandedId = expanded?.id;

  const register = useCallback((id: string, node: HTMLDivElement | null) => {
    if (node) nodes.current.set(id, node);
    else {
      nodes.current.get(id)?.remove();
      nodes.current.delete(id);
    }
  }, []);

  useLayoutEffect(() => {
    const destinations = new Map<HTMLElement, HTMLDivElement[]>();
    for (const item of ordered) {
      const node = nodes.current.get(item.id);
      const hidden = placementOf(item.id) === "hidden";
      const inline = expanded
        ? expanded.id === item.id
        : !hidden && (!visible || visible.has(item.id));
      const overflowTarget = open && !expanded && !editing ? overflowHost : null;
      const target = inline
        ? row.current
        : (hidden ? parking.current : overflowTarget ?? parking.current);
      if (!node || !target) continue;
      node.style.setProperty("--action-grow", String(item.grow ?? 0));
      node.toggleAttribute("data-growing", !!item.grow);
      if (node.parentNode !== target) target.appendChild(node);
      const siblings = destinations.get(target) ?? [];
      siblings.push(node);
      destinations.set(target, siblings);
    }
    for (const [target, siblings] of destinations) {
      let before = target.firstChild;
      for (const node of siblings) {
        if (node !== before) target.insertBefore(node, before);
        before = node.nextSibling;
      }
    }
  });

  // Element sizes are observed. A new React element with the same layout inputs
  // doesn't require another synchronous measurement or a new observer.
  useLayoutEffect(() => {
    const container = bar.current;
    if (!container || !row.current || expandedId) return;
    const measure = (initial = false) => {
      let emptySlots = initial;
      const candidates = measurementInputs.map((item) => {
        const node = nodes.current.get(item.id);
        // Empty plugin outlets have no intrinsic extent. Their first child
        // will deliver a size through the observer when it mounts.
        const empty = !node || !node.hasChildNodes() || node.hasAttribute("data-empty-content") ||
          (node.childNodes.length === 1 && node.firstElementChild?.hasAttribute("hidden"));
        const size = vertical || stacked
          ? empty ? 0 : node.offsetHeight
          : item.minInlineSize ?? (empty ? 0 : node.offsetWidth);
        if (size || !empty) emptySlots = false;
        return {
          id: item.id,
          size: Math.ceil(size),
          priority: item.priority,
        };
      });
      const empty = stacked || collapseEmpty
        ? candidates.filter((item) => item.size === 0)
        : [];
      const filled = empty.length
        ? candidates.filter((item) => item.size > 0)
        : candidates;
      let next: ReadonlySet<string>;
      if (stackLimit !== undefined) {
        filled.sort((a, b) => b.priority - a.priority);
        next = new Set(filled.slice(0, stackLimit).map((item) => item.id));
      } else {
        const total = filled.reduce((sum, item) => sum + item.size + 4, 0);
        const naturalSize = editable ? total + 28 : Math.max(0, total - 4);
        const limit = vertical ? 124 : widthBudget;
        if (limit !== undefined) {
          container.style.setProperty(
            "--action-bar-size",
            `${Math.min(limit, naturalSize)}px`,
          );
        } else {
          container.style.removeProperty("--action-bar-size");
        }
        if (emptySlots) return;
        const bounds = container.getBoundingClientRect();
        const size = vertical ? bounds.height : bounds.width;
        if (!size) return;
        next = placeActionBarItems(
          filled,
          Math.floor(size),
          4,
          28,
          editable,
        );
      }
      if (empty.length) next = new Set([...next, ...empty.map((item) => item.id)]);
      if (next.size === candidates.length) {
        setVisible(undefined);
        return;
      }
      setVisible((previous) =>
        previous?.size === next.size && [...next].every((id) => previous.has(id))
          ? previous
          : next,
      );
    };
    // Budgeted bars size themselves to the measured plugin content. Writing
    // that size during ResizeObserver delivery resizes an observed ancestor
    // and leaves notifications undelivered.
    let frame: number | undefined;
    const schedule = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        measure();
      });
    };
    const sizesItself = !stacked && (vertical || widthBudget !== undefined);
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(sizesItself ? schedule : () => measure());
    observer?.observe(container);
    for (const item of measurementInputs) {
      const node = nodes.current.get(item.id);
      if (node) observer?.observe(node);
    }
    // Fixed bars receive their initial measurement from ResizeObserver before
    // paint. Self-sizing bars must establish their budget even at zero size.
    let mounted = true;
    if (!observer || sizesItself) queueMicrotask(() => {
      if (mounted && container.isConnected) measure(!!observer && sizesItself);
    });
    return () => {
      mounted = false;
      observer?.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [measurementKey, vertical, stacked, collapseEmpty, widthBudget, stackLimit, editable, expandedId]);

  useLayoutEffect(() => {
    if (open && !editable && overflow.length === 0) setOpen(false);
  }, [open, editable, overflow.length]);

  useLayoutEffect(() => {
    if (expanded) {
      setOpen(false);
      setEditing(false);
    }
  }, [expanded?.id]);

  useLayoutEffect(() => {
    if (open) popup.current?.focus({ preventScroll: true });
  }, [open, editing]);

  const save = (next: Preference[]) => {
    setPreferences(next);
    if (!preferenceKey) return;
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(next));
    } catch {
      // Keep the current layout usable if browser storage is unavailable.
    }
  };
  const setPlacement = (id: string, value: Preference["placement"]) =>
    save(order.map((idInOrder) => ({
      id: idInOrder,
      placement: idInOrder === id ? value : placementOf(idInOrder),
    })));
  const move = (source: string, destination: string) => {
    if (source === destination || !byId.has(source) || !byId.has(destination)) return;
    const next = order.filter((id) => id !== source);
    next.splice(order.indexOf(destination), 0, source);
    save(next.map((id) => ({ id, placement: placementOf(id) })));
  };
  const close = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setEditing(false);
      if (popup.current?.contains(document.activeElement)) trigger.current?.focus();
    }
  };
  const itemName = (item: OverflowActionBarItem, index: number) =>
    [...(nodes.current.get(item.id)?.querySelectorAll("button") ?? [])]
      .map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim())
      .filter(Boolean)
      .join(" · ") || item.label || `${labels.unnamed} ${index + 1}`;
  const renderEditor = () => (
    <ActionBarEditor
      items={ordered.map((item, index) => ({
        id: item.id,
        label: itemName(item, index),
        placement: placementOf(item.id),
      }))}
      labels={labels}
      onMove={move}
      onPlacement={setPlacement}
    />
  );

  useLayoutEffect(() => {
    if (layout && groupKey) return () => layout.remove(groupKey);
  }, [layout, groupKey]);

  useLayoutEffect(() => {
    if (!layout || !groupKey || !editorGroup) return;
    layout.publish({
      key: groupKey,
      title: editorGroup.title,
      order: editorGroup.order,
      render: renderEditor,
      reset: () => save([]),
    });
  });

  if (!items.length) return null;
  return (
    <div
      className={`yomni-overflow-action-bar ${className ?? ""}`}
      data-orientation={orientation}
      style={intrinsic ? { inlineSize: "max-content", maxInlineSize: `min(100%, ${widthBudget}px)` } : undefined}
      data-stacked={stacked || undefined}
      data-collapse-empty={collapseEmpty || undefined}
      data-expanded-item={!!expanded || undefined}
      data-empty={(combined && available.length === 0) || undefined}
      ref={bar}
      onPointerDownCapture={(event) => {
        if (!bar.current?.contains(event.target as Node)) ownEvents.current.add(event.nativeEvent);
      }}
      onKeyDownCapture={(event) => {
        const target = event.target as Node;
        if (!bar.current?.contains(target) && !popup.current?.contains(target)) {
          ownEvents.current.add(event.nativeEvent);
        }
      }}
    >
      <div className="yomni-overflow-action-row" ref={row} />
      <div className="yomni-overflow-action-parking" aria-hidden="true" inert ref={parking} />
      {ordered.map((item) => (
        item.defaultPlacement !== "hidden" || placementOf(item.id) !== "hidden"
          ? <ManagedAction
              key={item.id}
              item={item}
              register={register}
              collapseEmpty={collapseEmpty}
            />
          : null
      ))}
      <IconButton
        ref={trigger}
        className="yomni-overflow-action-more"
        hidden={!!expanded || (!showMore && !open)}
        variant="ghost"
        size="icon"
        title={labels.more}
        aria-label={labels.more}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? popupId : undefined}
        onClick={() => close(!open)}
      >
        <Ellipsis size={16} aria-hidden />
      </IconButton>
      <PopoverMorph
        open={open && !expanded}
        onOpenChange={close}
        anchor={trigger.current}
        className="yomni-overflow-action-popup"
        ownsInteraction={(event) => ownEvents.current.has(event)}
        {...(placement ? { placement } : {})}
      >
        <div
          id={popupId}
          role="dialog"
          ref={popup}
          tabIndex={-1}
          aria-label={editing ? labels.edit : labels.more}
          className="yomni-overflow-action-popover yomni-menu-surface"
          data-stacked={stacked || undefined}
          data-collapse-empty={collapseEmpty || undefined}
        >
          {!editing && <div className="yomni-overflow-action-list" ref={setOverflowHost} />}
          {editable && !editing && <Button size="small" variant="ghost" onClick={() => setEditing(true)}>{labels.edit}</Button>}
          {editing && <>
            {renderEditor()}
            <div className="yomni-overflow-action-editor-footer">
              <Button variant="ghost" size="small" onClick={() => save([])}>{labels.reset}</Button>
              <Button variant="primary" size="small" onClick={() => close(false)}>{labels.done}</Button>
            </div>
          </>}
        </div>
      </PopoverMorph>
    </div>
  );
}
