import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useEffect, useRef, useState } from "react";
import type { PluginUiRequest } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import "./frontend.css";
import { frontendBounds } from "./frontend-layout";
import { OperationErrorCard } from "../errors/OperationErrorCard";
import { usePluginUi } from "./PluginUiProvider";
import {
  THEME_CHANGE_EVENT,
  THEME_PACK_CHANGE_EVENT,
  pluginThemeSnapshot,
} from "../../theme";

/** The placeholder owns layout; a plugin never sends geometry or styles to the application. */
export function PluginFrontend({
  request,
  panel = false,
  prewarm = false,
  stage,
  conversation,
  retainConversation = false,
}: {
  request: PluginUiRequest | import("@yomni/contracts").PluginSettingsRequest;
  panel?: boolean;
  prewarm?: boolean;
  stage?: import("@yomni/contracts").ConversationStageState;
  conversation?: import("@yomni/contracts").ConversationViewState;
  retainConversation?: boolean;
}): React.JSX.Element {
  const platform = useApplicationPlatform();
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const { projectId } = usePluginUi({ select: "scope" });
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const key = JSON.stringify(
    panel && !("kind" in request)
      ? { id: request.id, resource: request.resource }
      : retainConversation && !("kind" in request)
        ? { ...request, sessionId: "" }
        : request,
  );
  const requestRef = useRef(request);
  requestRef.current = request;
  const bindingKey = JSON.stringify(request);
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const conversationRef = useRef(conversation);
  conversationRef.current = conversation;
  const updateRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    const timer = setTimeout(() => updateRef.current?.(), 200);
    return () => clearTimeout(timer);
  }, [conversation]);
  useEffect(() => {
    updateRef.current?.();
  }, [bindingKey]);
  useEffect(() => {
    const element = ref.current!;
    let alive = true,
      mounting = false;
    let id = "",
      previous = "",
      hiddenSince = 0;
    let previousStage = "";
    let previousConversation = "";
    let boundSession = "";
    let boundRequest = "";
    let suspended = false;
    let theme = pluginThemeSnapshot();
    let updating = false;
    let queued = false;
    let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
    setError("");
    const updateOnce = async () => {
      if (!alive || mounting) return;
      if (
        panel &&
        id &&
        (suspended || boundRequest !== JSON.stringify(requestRef.current))
      ) {
        const nextRequest = requestRef.current as PluginUiRequest;
        const nextKey = JSON.stringify(nextRequest);
        const nextId = await platform.surfaces.switchPanel(id, nextRequest);
        if (!alive) {
          await platform.surfaces.close(nextId);
          return;
        }
        id = nextId;
        setError("");
        suspended = false;
        boundRequest = nextKey;
        previous = "";
        if (JSON.stringify(requestRef.current) !== nextKey) {
          if (
            !("projectId" in requestRef.current) ||
            requestRef.current.projectId !== nextRequest.projectId
          ) {
            await platform.surfaces.suspendPanel(nextId);
            suspended = true;
          }
          queued = true;
          return;
        }
      }
      theme = pluginThemeSnapshot();
      // Native documents cannot inherit the settings workspace's CSS variables.
      // Use the existing surface palette, leaving custom themes and accents intact.
      const studio = element.closest(".desktop-settings-ui.studio-default");
      if (studio && !theme.pluginId) {
        const styles = getComputedStyle(studio);
        const token = (key: string) =>
          styles.getPropertyValue("--studio-" + key).trim();
        const accent = token("a");
        const colors = { ...theme.colors };
        for (const [name, key] of [
          ["page", "paper"],
          ["card", "layer"],
          ["ink", "ink"],
          ["muted", "muted"],
          ["line", "hair"],
          ["soft", "hover"],
        ] as const) {
          const color = token(key);
          if (color && color.length <= 64) colors[name] = color;
        }
        theme = {
          ...theme,
          colors,
          accent:
            studio.classList.contains("studio-palette") &&
            /^#[\da-f]{6}$/i.test(accent)
              ? accent
              : theme.accent,
        };
      }
      const bounds = frontendBounds(element, theme);
      const { visible } = bounds;
      if (!id && !visible && !prewarm) return;
      if (!visible && id) {
        hiddenSince ||= Date.now();
        if (!panel && Date.now() - hiddenSince > 2000) {
          const closing = id;
          id = "";
          previous = "";
          await platform.surfaces.close(closing).catch(() => {});
          return;
        }
      } else hiddenSince = 0;
      if (!id) {
        mounting = true;
        try {
          const mountRequest = requestRef.current;
          const created = await platform.surfaces.mount(mountRequest);
          if (!alive) {
            await platform.surfaces.close(created);
            return;
          }
          id = created;
          boundRequest = JSON.stringify(mountRequest);
          boundSession = "kind" in mountRequest ? "" : mountRequest.sessionId;
          previousStage = "";
          previousConversation = "";
          setError("");
          if (panel && JSON.stringify(requestRef.current) !== boundRequest) {
            await platform.surfaces.suspendPanel(created);
            suspended = true;
            queued = true;
            return;
          }
          const mountedBounds = frontendBounds(element, theme);
          await platform.surfaces.layout(created, mountedBounds);
          previous = JSON.stringify(mountedBounds);
          const stageState = stageRef.current;
          if (stageState) {
            await platform.surfaces.updateStage(created, stageState);
            previousStage = JSON.stringify(stageState);
          }
          const mountedConversation = conversationRef.current;
          if (mountedConversation) {
            if (
              retainConversation &&
              mountedConversation.sessionId !== boundSession
            ) {
              await platform.surfaces.rebindConversation(
                created,
                mountedConversation.sessionId,
              );
              boundSession = mountedConversation.sessionId;
            }
            await platform.surfaces.updateConversation(
              created,
              mountedConversation,
            );
            previousConversation = JSON.stringify(mountedConversation);
          }
        } catch (cause) {
          if (alive) setError(String(cause));
          alive = false;
        } finally {
          mounting = false;
        }
        return;
      }
      const stageState = stageRef.current;
      const nativeState = conversationRef.current;
      if (
        retainConversation &&
        nativeState &&
        nativeState.sessionId !== boundSession
      ) {
        await platform.surfaces.rebindConversation(id, nativeState.sessionId);
        boundSession = nativeState.sessionId;
        previousConversation = "";
      }
      const nativeSignature = JSON.stringify(nativeState);
      if (nativeState && nativeSignature !== previousConversation) {
        await platform.surfaces.updateConversation(id, nativeState);
        previousConversation = nativeSignature;
      }
      if (stageState && JSON.stringify(stageState) !== previousStage) {
        try {
          await platform.surfaces.updateStage(id, stageState);
          previousStage = JSON.stringify(stageState);
        } catch (cause) {
          if (alive) setError(String(cause));
        }
      }
      const next = JSON.stringify(bounds);
      if (next === previous) return;
      previous = next;
      const layoutId = id;
      try {
        await platform.surfaces.layout(id, bounds);
      } catch (cause) {
        // A crash notification can race an in-flight layout. The recovery
        // callback owns that case and will mount a fresh surface.
        if (alive && id === layoutId) {
          setError(String(cause));
          alive = false;
        }
      }
    };
    const update = async () => {
      if (!alive) return;
      if (updating) {
        queued = true;
        return;
      }
      updating = true;
      try {
        await updateOnce();
      } catch (cause) {
        if (alive) setError(String(cause));
      } finally {
        updating = false;
        if (queued && alive) {
          queued = false;
          queueMicrotask(() => void update());
        }
      }
    };
    updateRef.current = () =>
      void update().catch((cause) => {
        if (alive) setError(String(cause));
      });
    // Resize, scroll and DOM observers handle normal changes immediately.
    // Keep a slower fallback for native-window visibility changes they miss.
    const timer = setInterval(() => void update(), 1500);
    const unsubscribe = platform.surfaces.onClosed((closed) => {
      if (alive && closed === id) {
        id = "";
        previous = "";
        previousStage = "";
        hiddenSince = 0;
        clearTimeout(recoveryTimer);
        recoveryTimer = setTimeout(() => void update(), 300);
      }
    });
    let frame = 0;
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          void update();
        });
    };
    const onScroll = schedule;
    const modalObserver = new MutationObserver((records) => {
      if (
        records.some(
          (record) =>
            record.type === "attributes" ||
            [...record.addedNodes, ...record.removedNodes].some(
              (node) =>
                node instanceof Element &&
                (node.matches('dialog, [aria-modal="true"]') ||
                  node.querySelector('dialog, [aria-modal="true"]')),
            ),
        )
      )
        schedule();
    });
    modalObserver.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open", "aria-modal"],
    });
    const observer = new MutationObserver(schedule);
    for (
      let ancestor: HTMLElement | null = element;
      ancestor;
      ancestor = ancestor.parentElement
    )
      observer.observe(ancestor, {
        attributes: true,
        childList: ancestor === document.body,
        attributeFilter: [
          "class",
          "style",
          "hidden",
          "open",
          "aria-expanded",
          "data-panel-resizing",
        ],
      });
    // ResizeObserver runs before paint. Avoid adding an extra animation frame,
    // otherwise the native child view visibly trails the DOM while dragging.
    const resizeObserver = new ResizeObserver(() => void update());
    resizeObserver.observe(element);
    document.addEventListener("pointerdown", schedule, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", schedule);
    const onThemeChange = () => {
      theme = pluginThemeSnapshot();
      previous = "";
      void update();
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    window.addEventListener(THEME_PACK_CHANGE_EVENT, onThemeChange);
    // Native mounts own external resources. An effect discarded by synchronous
    // setup/cleanup replay must not create a surface and then kill its PTY.
    queueMicrotask(() => void update());
    return () => {
      alive = false;
      updateRef.current = undefined;
      clearInterval(timer);
      clearTimeout(recoveryTimer);
      unsubscribe();
      document.removeEventListener("pointerdown", schedule, true);
      modalObserver.disconnect();
      observer.disconnect();
      resizeObserver.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
      window.removeEventListener(THEME_PACK_CHANGE_EVENT, onThemeChange);
      document.removeEventListener("scroll", onScroll, true);
      if (id) void platform.surfaces.close(id).catch(() => {});
    };
  }, [key, retry, panel, prewarm, retainConversation]);
  return (
    <div
      className={[
        "plugin-frontend",
        panel ? "panel" : "",
        !("kind" in request) &&
        "id" in request &&
        request.id.includes("terminal")
          ? "terminal"
          : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {!panel && !("kind" in request) && (
        <div className="plugin-frontend-label">
          {zh ? "插件自定义界面 · 隔离运行" : "Plugin interface · isolated"}
        </div>
      )}
      {error && (
        <OperationErrorCard
          cause={error}
          projectId={projectId}
          onRetry={() => setRetry((value) => value + 1)}
        />
      )}
      <div ref={ref} className="plugin-frontend-surface" hidden={!!error} />
    </div>
  );
}
