import { useEffect, useRef } from "react";
import { applicationPlatform } from "@anypal/plugin-sdk/application";
import {
  NOTIFICATIONS_OWNER,
  type NotificationPresentation,
} from "@anypal/contracts/notifications-entry";
import { i18n } from "../../i18n";
import { observeServiceEvents, workbenchServices } from "../../services";
import { notificationClientId } from "./notification-client";
import {
  readThemePreferences,
  resolvedThemeMode,
  themeAccent,
  THEME_CHANGE_EVENT,
  THEME_PACK_CHANGE_EVENT,
} from "../../app/theme";

/** Workbench chooses the notification page; native layering remains a generic platform operation. */
export function NotificationPresenter() {
  const themeAnchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const platform = applicationPlatform();
    const notifications = workbenchServices().notifications;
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
        clientId: notificationClientId,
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
      if (value.clientId === notificationClientId) {
        current = value;
        sync();
      }
    };
    const unsubscribe = observeServiceEvents(
      (signal) => notifications.presentations({ signal }),
      update,
    );
    void notifications
      .overlay(notificationClientId)
      .then(update)
      .catch(console.warn);
    const closed = platform.overlays.onClosed((event) => {
      if (event.id !== id) return;
      id = undefined;
      if (active)
        void notifications.dismiss(notificationClientId).catch(console.warn);
    });
    const dismiss = () => {
      if (current?.visible)
        void notifications.dismiss(notificationClientId).catch(console.warn);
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
      void notifications
        .releaseContext(notificationClientId)
        .catch(console.warn);
    };
  }, []);
  return <span hidden aria-hidden="true" ref={themeAnchor} />;
}
