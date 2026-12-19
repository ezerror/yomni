import { bindPresenter } from "./presenter-client";
import { useEffect, useRef } from "react";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import {
  useApplicationServices,
  observeServiceEvents,
} from "@yomni/plugin-sdk/application-clients";
import { useTranslation } from "react-i18next";
import type { NotificationNavigation } from "@yomni/contracts/notifications-entry";
import {
  NOTIFICATIONS_OWNER,
  type NotificationPresentation,
} from "@yomni/contracts/notifications-entry";
import {
  readThemePreferences,
  resolvedThemeMode,
  themeAccent,
  THEME_CHANGE_EVENT,
  THEME_PACK_CHANGE_EVENT,
} from "@yomni/ui-runtime/theme";

export interface NotificationPresenterProps {
  api?: { readonly signal?: AbortSignal | undefined } | undefined;
  clientId: string;
  projectId?: string | undefined;
  sessionId?: string | undefined;
  onNavigate?:
    | ((navigation: NotificationNavigation) => void | Promise<unknown>)
    | undefined;
}
/** This owner chooses its own overlay and reports navigation through its layout callback. */
export function NotificationPresenter({
  api,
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
  const themeAnchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!clientId) return;
    const controller = new AbortController();
    const signal = api?.signal
      ? AbortSignal.any([api.signal, controller.signal])
      : controller.signal;
    if (signal.aborted) return;
    // View work shares the existing slot/effect scope. Owner cleanup below
    // deliberately retains the original client, beyond this effect's abort.
    const scoped = notifications.withScope({ signal });
    let active = true;
    let providerStopped = false;
    const cancelled = (error: unknown) =>
      error !== null &&
      typeof error === "object" &&
      (("name" in error && error.name === "AbortError") ||
        ("code" in error && error.code === "CANCELLED"));
    const report = (error: unknown) => {
      if (active && !signal.aborted)
        console.warn("Notification presentation unavailable", error);
    };
    const reportCleanup = (error: unknown) => {
      if (!cancelled(error))
        console.warn("Notification cleanup unavailable", error);
    };
    let received = false;
    const updateContext = (
      state: import("@yomni/contracts/platform-window").PlatformWindowState,
    ) => {
      if (!active || signal.aborted) return;
      received = true;
      void scoped
        .context({
          clientId,
          focused: state.focused,
          visible: state.visible,
          ...(projectId ? { projectId } : {}),
          ...(sessionId ? { sessionId } : {}),
        })
        .catch(report);
    };
    const stopWindow = platform.window.onChanged(updateContext);
    void platform.window
      .state()
      .then((state) => {
        if (!received) updateContext(state);
      })
      .catch(report);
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
          if (!active || signal.aborted) {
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
          if (!active || signal.aborted || !current) return;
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
          if (!active || signal.aborted || !current.visible) return;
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
        .catch(report);
    };
    const update = (value: NotificationPresentation) => {
      if (active && !signal.aborted && value.clientId === clientId) {
        current = value;
        sync();
      }
    };
    const unsubscribe = observeServiceEvents(
      (observerSignal) =>
        (async function* () {
          try {
            yield* scoped.presentations({
              signal: AbortSignal.any([signal, observerSignal]),
            });
          } catch (error) {
            if (!signal.aborted && cancelled(error)) providerStopped = true;
            throw error;
          } finally {
            // The remote owner may stop before React unmounts this view. Stop
            // window callbacks immediately instead of writing through a dead slot.
            if (active && !signal.aborted) {
              active = false;
              controller.abort(
                new DOMException("Notification source ended", "AbortError"),
              );
            }
          }
        })(),
      update,
    );
    void scoped.overlay(clientId).then(update).catch(report);
    const unbind = bindPresenter(document, clientId);
    const stopNavigation = observeServiceEvents(
      (observerSignal) =>
        scoped.navigations({
          signal: AbortSignal.any([signal, observerSignal]),
        }),
      (value) => {
        if (
          active &&
          !signal.aborted &&
          (!value.clientId || value.clientId === clientId) &&
          navigate.current
        )
          void Promise.resolve()
            .then(() => {
              if (!signal.aborted) return navigate.current?.(value);
            })
            .catch(report);
      },
    );
    const closed = platform.overlays.onClosed((event) => {
      if (event.id !== id) return;
      id = undefined;
      if (active && !signal.aborted)
        void scoped.dismiss(clientId).catch(report);
    });
    const dismiss = () => {
      if (active && !signal.aborted && current?.visible)
        void scoped.dismiss(clientId).catch(report);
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
      unbind();
      controller.abort(
        new DOMException("Notification view closed", "AbortError"),
      );
      stopWindow();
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
        .catch(reportCleanup);
      // A stopped provider releases presentations in its owner lifetime. A normal
      // view unmount still releases its client context using the owner client.
      if (!providerStopped)
        void notifications.releaseContext(clientId).catch(reportCleanup);
    };
  }, [
    platform,
    notifications,
    clientId,
    i18n,
    projectId,
    sessionId,
    api?.signal,
  ]);
  return <span hidden aria-hidden="true" ref={themeAnchor} />;
}

export default NotificationPresenter;
