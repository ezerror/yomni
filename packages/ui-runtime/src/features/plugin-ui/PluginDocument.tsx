import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelSelection, PluginUiDescriptor } from "@yomni/contracts";
import { usePluginView } from "./usePluginView";
import { PluginView } from "./PluginView";
import { ChatOverlayCard } from "@yomni/ui/chat";

// Keep title-bar dragging disabled until the last full-window document
// detaches. A body :has() selector ending in * invalidates every workspace
// element on ordinary conversation changes, even with no overlay mounted.
const overlayDocuments = new WeakMap<Document, Set<HTMLIFrameElement>>();

/** Opaque-origin guest. The shell supplies layout/context, never guest styling or behavior. */
export function PluginDocument({
  id,
  mounted,
  overlay = false,
  selection,
  disabled = false,
  projectScope = false,
}: {
  id: string;
  mounted?: PluginUiDescriptor;
  overlay?: boolean;
  selection?: ModelSelection;
  disabled?: boolean;
  projectScope?: boolean;
}) {
  const platform = useApplicationPlatform();
  const { view, busy, error, act } = usePluginView(
    id,
    undefined,
    undefined,
    undefined,
    undefined,
    projectScope,
    true, undefined, mounted,
  );
  const [url, setUrl] = useState("");
  const html = view?.surface?.html;
  useEffect(() => {
    let alive = true,
      created = "";
    setUrl("");
    if (html)
      void platform.surfaces
        .document(html)
        .then((value) => {
          created = value;
          if (alive) setUrl(value);
          else void platform.surfaces.releaseDocument(value);
        })
        .catch(() => {});
    return () => {
      alive = false;
      if (created) void platform.surfaces.releaseDocument(created);
    };
  }, [html]);
  const frame = useRef<HTMLIFrameElement>(null);
  const bindFrame = useCallback((node: HTMLIFrameElement | null) => {
    frame.current = node;
    if (!node || !overlay) return;
    const owner = node.ownerDocument;
    let active = overlayDocuments.get(owner);
    if (!active) {
      active = new Set();
      overlayDocuments.set(owner, active);
    }
    active.add(node);
    owner.body.toggleAttribute("data-yomni-overlay-document", true);
    return () => {
      frame.current = null;
      active.delete(node);
      if (!active.size) owner.body.removeAttribute("data-yomni-overlay-document");
    };
  }, [overlay]);
  const latest = useRef({ view, busy, error, act, selection, disabled });
  latest.current = { view, busy, error, act, selection, disabled };
  const { i18n } = useTranslation();
  const send = () => {
    const { view, busy, error, selection, disabled } = latest.current;
    if (!view) return;
    const { surface: _surface, ...snapshot } = view;
    frame.current?.contentWindow?.postMessage(
      {
        type: "yomni.plugin.snapshot",
        view: snapshot,
        busy,
        error,
        context: {
          selection,
          disabled,
          locale: i18n.language,
          theme: document.documentElement.dataset.theme ?? "light",
        },
      },
      "*",
    );
  };
  useEffect(() => {
    let lastAction = 0;
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === "yomni.plugin.ready") send();
      if (event.data?.type !== "yomni.plugin.action" || latest.current.disabled)
        return;
      const { action, value } = event.data;
      if (
        typeof action !== "string" ||
        action.length > 200 ||
        (value !== undefined &&
          (typeof value !== "string" || value.length > 100000))
      )
        return;
      if (Date.now() - lastAction < 100) return;
      lastAction = Date.now();
      void latest.current.act(action, value);
    };
    window.addEventListener("message", receive);
    const observer = new MutationObserver(send);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => {
      window.removeEventListener("message", receive);
      observer.disconnect();
    };
  }, [id, overlay, i18n.language]);
  useEffect(send, [view, busy, error, selection, disabled, i18n.language]);
  if (!view || view.hidden) return error ? <p role="alert">{error}</p> : null;
  if (!view.surface) {
    const content = (
      <PluginView nodes={view.children} busy={busy || disabled} act={act} />
    );
    return overlay ? (
      <ChatOverlayCard title={view.title ?? ""}>{content}</ChatOverlayCard>
    ) : (
      content
    );
  }
  if (!url) return null;
  return (
    <iframe
      ref={bindFrame}
      title={view.title || id}
      data-plugin-document={id}
      sandbox="allow-scripts"
      tabIndex={overlay ? 0 : undefined}
      onLoad={send}
      src={url}
      style={{
        ...(overlay
          ? ({ position: "fixed", inset: 0, pointerEvents: "auto" } as const)
          : {}),
        border: 0,
        display: "block",
        background: "transparent",
        width: overlay ? "100%" : (view.surface.width ?? 80),
        height: overlay ? "100%" : (view.surface.height ?? 120),
      }}
    />
  );
}
