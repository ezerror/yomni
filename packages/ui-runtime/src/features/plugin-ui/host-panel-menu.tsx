import { createRoot } from "react-dom/client";
import type { PanelMenuRequest } from "@yomni/contracts";
import { PanelMenuContent } from "./PanelMenuContent";
import menuCss from "./panel-menu-entry.css?inline";

/** Shared menu content in the host DOM plane, without a second renderer/window. */
export function createHostPanelMenu(portal: HTMLElement) {
  // Most panels never open a menu. Allocate its React root and native
  // event listeners only for an actual request.
  let mounted: ReturnType<typeof mount> | undefined;
  let disposed = false;
  function mount() {
    const container = document.createElement("div");
    const style = document.createElement("style");
    style.textContent = menuCss;
    portal.append(style, container);
    return { container, style, root: createRoot(container) };
  }
  let current:
    | {
        request: PanelMenuRequest;
        previousFocus: HTMLElement | null;
        resolve(value: string | null): void;
        update?: ((id: string) => Promise<PanelMenuRequest | void>) | undefined;
      }
    | undefined;
  const dismiss = () => {
    const old = current;
    current = undefined;
    mounted?.root.render(null);
    if (
      old?.previousFocus?.isConnected &&
      document.activeElement === (portal.getRootNode() as ShadowRoot).host
    )
      old.previousFocus.focus({ preventScroll: true });
    old?.resolve(null);
  };
  const render = () => {
    const session = current;
    if (!session || disposed) return;
    const { root } = (mounted ??= mount());
    root.render(
      <PanelMenuContent
        embedded
        request={session.request}
        choose={(id) => {
          if (current !== session) return;
          const leaf =
            id === null ||
            session.request.items.some(
              (item) =>
                !item.disabled &&
                (item.children
                  ? item.children.some(
                      (child) => child.id === id && !child.disabled,
                    )
                  : item.id === id && !item.controls && !item.separator),
            );
          if (!leaf) return;
          current = undefined;
          root.render(null);
          if (session.previousFocus?.isConnected)
            session.previousFocus.focus({ preventScroll: true });
          session.resolve(id);
        }}
        action={(id) => {
          if (
            !session.request.items.some(
              (item) =>
                !item.disabled &&
                item.controls?.buttons.some(
                  (button) => button.id === id && !button.disabled,
                ),
            )
          )
            return;
          void session
            .update?.(id)
            .then((request) => {
              if (current === session && request) {
                session.request = request;
                render();
              }
            })
            .catch(() => dismiss());
        }}
      />,
    );
  };
  return {
    api: {
      prepare: async () => {},
      dismiss,
      show: (
        request: PanelMenuRequest,
        update?: (id: string) => Promise<PanelMenuRequest | void>,
      ) => {
        if (disposed) return Promise.resolve(null);
        dismiss();
        return new Promise<string | null>((resolve) => {
          current = {
            request,
            resolve,
            update,
            previousFocus:
              document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null,
          };
          render();
        });
      },
    },
    dispose: () => {
      disposed = true;
      dismiss();
      if (!mounted) return;
      const { root, container, style } = mounted;
      mounted = undefined;
      // Parent panel teardown can run in another React root's commit phase.
      queueMicrotask(() => root.unmount());
      container.remove();
      style.remove();
    },
  };
}
