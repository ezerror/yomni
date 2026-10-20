import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { UiProvider } from "@modera/ui/provider";
import { IconButton, PanelTabList } from "@modera/ui";
import { Tooltip } from "@modera/ui/tooltip";
import { MenuSurface, MenuPanel, MenuAction } from "@modera/ui/menu";
import {
  X,
  ArrowLeft,
  ArrowRight,
  PanelBottom,
  PanelRight,
  Columns2,
  Rows2,
  Globe,
  File,
  Terminal,
  Box,
  Folder,
  ChevronRight,
  Plus,
  RefreshCw,
} from "@modera/ui/icons";
import type { PanelMenuRequest } from "@modera/contracts";

function MenuImage({ src, fallback }: { src: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return failed ? (
    fallback
  ) : (
    <img
      className="menu-item-image"
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}
export function PanelMenuContent({
  request,
  choose,
  action,
  fit,
  embedded = false,
}: {
  request: PanelMenuRequest;
  choose(action: string | null): void;
  action(id: string): void;
  fit?: ((height: number) => void) | undefined;
  embedded?: boolean;
}) {
  const [origin, setOrigin] = useState({
    left: Math.max(
      8,
      Math.min(request.x, window.innerWidth - (request.width ?? 256) - 8),
    ),
    top: request.y,
  });
  const ref = useRef<HTMLDivElement>(null);
  const [submenu, setSubmenu] = useState<string | null>(null);
  const childRef = useRef<HTMLDivElement>(null);
  const focusChild = useRef(false);
  const [childTop, setChildTop] = useState(8);
  const parent = request.items.find((item) => item.id === submenu);
  const items = request.items;
  const [closedTabs, setClosedTabs] = useState<string[]>([]);
  const reserve = request.items.some((item) => item.children?.length) ? 220 : 0;
  const returnToParent = () => {
    const trigger = Array.from(
      ref.current?.querySelectorAll<HTMLElement>("[data-menu-branch]") ?? [],
    )
      .find((node) => node.dataset.menuBranch === submenu)
      ?.querySelector<HTMLButtonElement>("button");
    setSubmenu(null);
    trigger?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!parent || !childRef.current) return;
    const row = Array.from(
      ref.current?.querySelectorAll<HTMLElement>("[data-menu-branch]") ?? [],
    ).find((node) => node.dataset.menuBranch === parent.id);
    setChildTop(
      Math.max(
        8,
        Math.min(
          row?.getBoundingClientRect().top ?? 8,
          window.innerHeight - childRef.current.offsetHeight - 8,
        ),
      ),
    );
    if (focusChild.current) {
      focusChild.current = false;
      childRef.current
        .querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus({ preventScroll: true });
    }
  }, [parent, submenu, origin.top]);
  useLayoutEffect(() => {
    if (!ref.current) return;

    let previousHeight = 0;
    const measure = () => {
      const height =
        Math.max(
          Math.ceil(ref.current?.getBoundingClientRect().height ?? 0),
          childRef.current?.offsetHeight ?? 0,
        ) + 16;
      if (height <= 16 || height === previousHeight) return;
      previousHeight = height;
      if (embedded)
        setOrigin((point) => ({
          ...point,
          top: Math.max(
            8,
            Math.min(request.y, window.innerHeight - height - 8),
          ),
        }));
      else fit?.(height);
    };
    measure();
    if (
      !request.tabList &&
      (embedded ||
        (ref.current?.getRootNode() instanceof ShadowRoot
          ? (ref.current.getRootNode() as ShadowRoot).activeElement
          : document.activeElement) === document.body)
    )
      ref.current.parentElement?.focus({ preventScroll: true });
    const observer = new ResizeObserver(measure);
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [submenu, embedded, fit]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (
        !event
          .composedPath()
          .some(
            (node) =>
              node instanceof Element && node.classList.contains("menu-window"),
          )
      )
        choose(null);
    };
    window.addEventListener("pointerdown", outside);
    const blur = () => choose(null);
    window.addEventListener("blur", blur);
    // Guest document clicks do not bubble into the embedder. Losing menu focus dismisses it.
    const focus = (event: FocusEvent) => {
      if (
        !event
          .composedPath()
          .some(
            (node) =>
              node instanceof Element && node.classList.contains("menu-window"),
          )
      )
        choose(null);
    };
    window.addEventListener("focusin", focus);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", blur);
      window.removeEventListener("focusin", focus);
    };
  }, [choose]);
  return (
    <UiProvider
      theme={
        request.tokens?.["--mu-color-scheme"] === "dark"
          ? "dark"
          : request.tokens?.["--mu-color-scheme"] === "light"
            ? "light"
            : "system"
      }
      density="compact"
      style={
        {
          ...request.tokens,
          colorScheme: "var(--mu-color-scheme, inherit)",
        } as CSSProperties
      }
    >
      <div
        className="menu-window"
        style={{
          width: request.width ?? 256,
          marginLeft: embedded
            ? 0
            : request.submenuSide === "right"
              ? 0
              : reserve,
          ...(embedded
            ? ({
                position: "fixed",
                left: origin.left,
                top: origin.top,
                zIndex: 1000,
                pointerEvents: "auto",
              } as CSSProperties)
            : {}),
          outline: "none",
        }}
        onPointerDown={(event) => {
          if (!(event.target as Element).closest(".mu-menu-surface"))
            choose(null);
        }}
        tabIndex={-1}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            if (submenu) returnToParent();
            else choose(null);
          }
          if (request.tabList) return;
          if (event.key === "ArrowLeft" && submenu) {
            event.preventDefault();
            returnToParent();
            return;
          }
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
            return;
          event.preventDefault();
          const items = Array.from(
            (childRef.current?.contains(
              ref.current?.getRootNode() instanceof ShadowRoot
                ? (ref.current.getRootNode() as ShadowRoot).activeElement
                : document.activeElement,
            )
              ? childRef.current
              : ref.current
            )?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ??
              [],
          );
          const current = items.indexOf(
            (ref.current?.getRootNode() instanceof ShadowRoot
              ? (ref.current.getRootNode() as ShadowRoot).activeElement
              : document.activeElement) as HTMLButtonElement,
          );
          const index =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? items.length - 1
                : current < 0
                  ? event.key === "ArrowDown"
                    ? 0
                    : items.length - 1
                  : (current +
                      (event.key === "ArrowDown" ? 1 : -1) +
                      items.length) %
                    items.length;
          items[index]?.focus();
        }}
      >
        <MenuSurface
          ref={ref}
          variant={request.variant ?? "context"}
          className={request.maxHeight ? "menu-bounded" : undefined}
          style={
            embedded || request.maxHeight
              ? {
                  maxHeight: Math.min(
                    request.maxHeight ?? window.innerHeight - 16,
                    window.innerHeight - 16,
                  ),
                  overflowY: "auto",
                }
              : undefined
          }
        >
          {request.tabList ? (
            <PanelTabList
              {...request.tabList}
              activeId={
                closedTabs.includes(request.tabList.activeId)
                  ? items.filter((item) => !closedTabs.includes(item.id)).at(-1)
                      ?.id
                  : request.tabList.activeId
              }
              items={items
                .filter((item) => !closedTabs.includes(item.id))
                .map((item) => {
                  const Icon =
                    item.icon === "globe"
                      ? Globe
                      : item.icon === "terminal"
                        ? Terminal
                        : item.icon === "folder"
                          ? Folder
                          : item.icon === "file"
                            ? File
                            : Box;
                  return {
                    id: item.id,
                    label: item.label,
                    icon: item.image ? (
                      <MenuImage
                        src={item.image}
                        fallback={<Icon size={16} />}
                      />
                    ) : (
                      <Icon size={16} />
                    ),
                  };
                })}
              onSelect={choose}
              onClose={(id) => {
                const control = items.find((item) => item.id === id)?.controls
                  ?.buttons[0];
                if (!control) return;
                action(control.id);
                setClosedTabs((previous) => [...previous, id]);
              }}
            />
          ) : (
            <MenuPanel label="Menu">
              {items.map((raw) => {
                const item = raw as PanelMenuRequest["items"][number];
                if (item.separator)
                  return (
                    <div
                      key={item.id}
                      className="mu-menu-separator"
                      role="separator"
                    />
                  );
                if (item.controls)
                  return (
                    <div
                      key={item.id}
                      className="menu-control-row"
                      role="group"
                      aria-label={item.label}
                    >
                      <span>{item.label}</span>
                      <div className="menu-control-buttons">
                        {item.controls.buttons.map((button, index) => (
                          <span key={button.id}>
                            {index === 1 && (
                              <output>{item.controls!.value}</output>
                            )}
                            <Tooltip content={button.label}>
                              <IconButton
                                variant="ghost"
                                size="icon"
                                type="button"
                                aria-label={button.label}
                                disabled={item.disabled || button.disabled}
                                onClick={() => action(button.id)}
                              >
                                {index === 0 ? (
                                  "−"
                                ) : index === 1 ? (
                                  <Plus size={15} />
                                ) : (
                                  <RefreshCw size={15} />
                                )}
                              </IconButton>
                            </Tooltip>
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                const Icon = item.icon
                  ? {
                      globe: Globe,
                      file: File,
                      terminal: Terminal,
                      box: Box,
                      folder: Folder,
                    }[item.icon]
                  : (
                      {
                        close: X,
                        left: ArrowLeft,
                        right: ArrowRight,
                        horizontal: Columns2,
                        vertical: Rows2,
                        move:
                          item.label.includes("底部") ||
                          item.label.includes("bottom")
                            ? PanelBottom
                            : PanelRight,
                      } as Record<string, typeof X>
                    )[item.id];
                return (
                  <div
                    key={item.id}
                    data-menu-branch={item.id}
                    className={
                      submenu === item.id ? "menu-branch-open" : undefined
                    }
                    onMouseEnter={() =>
                      setSubmenu(
                        item.children && !item.disabled ? item.id : null,
                      )
                    }
                    onKeyDown={(event) => {
                      if (
                        event.key === "ArrowRight" &&
                        item.children &&
                        !item.disabled
                      ) {
                        event.preventDefault();
                        focusChild.current = true;
                        setSubmenu(item.id);
                        requestAnimationFrame(() => {
                          childRef.current
                            ?.querySelector<HTMLButtonElement>(
                              "button:not(:disabled)",
                            )
                            ?.focus({ preventScroll: true });
                        });
                      }
                    }}
                  >
                    <MenuAction
                      hasPopup={item.children ? "menu" : undefined}
                      expanded={item.children ? submenu === item.id : undefined}
                      disabled={!!item.disabled}
                      icon={
                        item.image ? (
                          <MenuImage
                            src={item.image}
                            fallback={Icon ? <Icon size={16} /> : null}
                          />
                        ) : Icon ? (
                          <Icon size={16} />
                        ) : undefined
                      }
                      onSelect={() =>
                        item.children ? setSubmenu(item.id) : choose(item.id)
                      }
                    >
                      {item.children ? (
                        <span className="menu-submenu-label">
                          {item.label}
                          <ChevronRight size={14} />
                        </span>
                      ) : (
                        item.label
                      )}
                    </MenuAction>
                  </div>
                );
              })}
            </MenuPanel>
          )}
        </MenuSurface>
        {parent?.children && (
          <MenuSurface
            ref={childRef}
            variant={request.variant ?? "context"}
            className="menu-cascade"
            style={{
              position: "fixed",
              left: embedded
                ? origin.left + (request.width ?? 256) + 212 <
                  window.innerWidth - 8
                  ? origin.left + (request.width ?? 256)
                  : Math.max(8, origin.left - 212)
                : request.submenuSide === "right"
                  ? (request.width ?? 256)
                  : 8,
              top: childTop,
              width: 212,
              maxHeight: "calc(100vh - 16px)",
              overflowY: "auto",
            }}
          >
            <MenuPanel label={parent.label}>
              {parent.children.map((child) => (
                <MenuAction
                  key={child.id}
                  disabled={!!child.disabled || !!parent.disabled}
                  onSelect={() => choose(child.id)}
                >
                  {child.label}
                </MenuAction>
              ))}
            </MenuPanel>
          </MenuSurface>
        )}
      </div>
    </UiProvider>
  );
}
