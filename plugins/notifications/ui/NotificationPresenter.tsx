import { useEffect, useRef } from "react";
import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import {
  useApplicationServices,
  observeServiceEvents,
} from "@anypal/plugin-sdk/application-clients";
import { useTranslation } from "react-i18next";
import type { NotificationNavigation } from "@anypal/contracts/notifications-entry";
import {
  NOTIFICATIONS_OWNER,
  type NotificationPresentation,
} from "@anypal/contracts/notifications-entry";
import {
  readThemePreferences,
  resolvedThemeMode,
  themeAccent,
  THEME_CHANGE_EVENT,
  THEME_PACK_CHANGE_EVENT,
} from "@anypal/ui-runtime/theme";

export interface NotificationPresenterProps {
  clientId: string;
  projectId?: string | undefined;
  sessionId?: string | undefined;
  onNavigate?:
    | ((navigation: NotificationNavigation) => void | Promise<unknown>)
    | undefined;
}
/** This owner chooses its own overlay and reports navigation through its layout callback. */
export function NotificationPresenter({
  clientId,
  projectId,
  sessionId,
  onNavigate,
}: NotificationPresenterProps) {
  const platform = useApplicationPlatform();
  const { notifications } = useApplicationServices();
  const { i18n } = useTranslation();
  const navigate = useRef(onNavigate);
  navigate.current = onNavigate;
  useEffect(() => {
    if (!clientId) return;
    let active = true;
    let received = false;
    const update = (
      state: import("@anypal/contracts/platform-window").PlatformWindowState,
    ) => {
      if (!active) return;
      received = true;
      void notifications
        .context({
          clientId,
          focused: state.focused,
          visible: state.visible,
          ...(projectId ? { projectId } : {}),
          ...(sessionId ? { sessionId } : {}),
        })
        .catch(console.warn);
    };
    const stop = platform.window.onChanged(update);
    void platform.window
      .state()
      .then((state) => {
        if (!received) update(state);
      })
      .catch(console.warn);
    return () => {
      active = false;
      stop();
    };
  }, [platform, notifications, clientId, projectId, sessionId]);
  const themeAnchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!clientId) return;
    let active = true;
    let id: string | undefined;
    let opening: Promise<string> | undefined;
    let current: NotificationPresentation | undefined;
    let updates = Promise.resolve();
    let frame = 0;
    const input = () => {
      const preferences = readThemePreferences();
      const style = getComputedStyle(
        themeAnchor.current ?? document.documentElement,
      );
      const variables = Object.fromEntries(
        Array.from(style)
          .filter((key) => key.startsWith("--"))
          .map((key) => [key, style.getPropertyValue(key)]),
      );
      return {
        clientId: clientId,
        locale: i18n.language,
        theme: {
          mode: resolvedThemeMode(preferences.mode),
          accent: themeAccent(preferences),
          variables,
        },
      };
    };
    const ensure = () => {
      if (id) return Promise.resolve(id);
      return (opening ??= platform.overlays
        .open({
          owner: NOTIFICATIONS_OWNER,
          frontend: "overlay",
          input: input(),
        })
        .then(async (opened) => {
          if (!active) {
            await platform.overlays.close(opened.id);
            return opened.id;
          }
          id = opened.id;
          return opened.id;
        })
        .finally(() => {
          opening = undefined;
        }));
    };
    const sync = () => {
      updates = updates
        .then(async () => {
          if (!active || !current) return;
          if (!current.visible) {
            if (id)
              await platform.overlays.layout(id, {
                x: 0,
                y: 0,
                width: 1,
                height: 1,
                visible: false,
              });
            return;
          }
          const overlay = await ensure();
          if (!active || !current.visible) return;
          const viewportWidth = window.innerWidth,
            viewportHeight = window.innerHeight;
          const width = Math.max(1, Math.min(400, viewportWidth - 80));
          const height = Math.max(
            1,
            Math.min(
              current.mode === "center" ? 570 : (current.height ?? 190),
              viewportHeight - 100,
            ),
          );
          const anchor = current.mode === "banner" ? undefined : current.anchor;
          const x = anchor
            ? Math.max(
                48,
                Math.min(
                  anchor.x + anchor.width - width,
                  viewportWidth - width - 8,
                ),
              )
            : current.mode === "banner"
              ? viewportWidth - width - 16
              : 64;
          const y = anchor
            ? Math.max(
                8,
                Math.min(
                  anchor.y + anchor.height + 8,
                  viewportHeight - height - 8,
                ),
              )
            : viewportHeight - height - (current.mode === "banner" ? 16 : 70);
          await platform.overlays.setInput(overlay, input());
          await platform.overlays.layout(overlay, {
            x: Math.max(0, Math.min(x, viewportWidth - width)),
            y: Math.max(0, Math.min(y, viewportHeight - height)),
            width,
            height,
            visible: true,
            focus: current.mode === "center",
          });
        })
        .catch((error) => {
          if (active)
            console.warn("Notification presentation unavailable", error);
        });
    };
    const update = (value: NotificationPresentation) => {
      if (value.clientId === clientId) {
        current = value;
        sync();
      }
    };
    const unsubscribe = observeServiceEvents(
      (signal) => notifications.presentations({ signal }),
      update,
    );
    void notifications.overlay(clientId).then(update).catch(console.warn);
    const stopNavigation = observeServiceEvents(
      (signal) => notifications.navigations({ signal }),
      (value) => {
        if (
          (!value.clientId || value.clientId === clientId) &&
          navigate.current
        )
          void Promise.resolve()
            .then(() => navigate.current?.(value))
            .catch(console.warn);
      },
    );
    const closed = platform.overlays.onClosed((event) => {
      if (event.id !== id) return;
      id = undefined;
      if (active) void notifications.dismiss(clientId).catch(console.warn);
    });
    const dismiss = () => {
      if (current?.visible)
        void notifications.dismiss(clientId).catch(console.warn);
    };
    const outside = platform.overlays.onOutsidePointer((event) => {
      if (event.id === id) dismiss();
    });
    const pointer = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest(".notification-entry")
      )
        return;
      dismiss();
    };
    const refresh = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    };
    window.addEventListener("resize", refresh);
    document.addEventListener("pointerdown", pointer);
    window.addEventListener(THEME_CHANGE_EVENT, refresh);
    window.addEventListener(THEME_PACK_CHANGE_EVENT, refresh);
    i18n.on("languageChanged", refresh);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      unsubscribe();
      stopNavigation();
      closed();
      outside();
      window.removeEventListener("resize", refresh);
      document.removeEventListener("pointerdown", pointer);
      window.removeEventListener(THEME_CHANGE_EVENT, refresh);
      window.removeEventListener(THEME_PACK_CHANGE_EVENT, refresh);
      i18n.off("languageChanged", refresh);
      void updates
        .finally(() => {
          if (id) return platform.overlays.close(id);
        })
        .catch(console.warn);
      void notifications.releaseContext(clientId).catch(console.warn);
    };
  }, [platform, notifications, clientId, i18n]);
  return <span hidden aria-hidden="true" ref={themeAnchor} />;
}

export default NotificationPresenter;
