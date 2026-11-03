import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { useEffect, useRef, useState } from "react";
import type { ConversationStagePresentation } from "@anypal/contracts";
import { usePanels } from "../panels/PanelProvider";

/** Opaque-origin presentation only. No preload, DOM access or generic action/IPC forwarding. */
export function EmbeddedStage({
  id,
  projectId,
  presentation,
  onPlacement,
  onModal,
}: {
  id: string;
  projectId: string;
  presentation: ConversationStagePresentation;
  onPlacement: (placement: "immersive" | "sidebar") => void;
  onModal: (open: boolean) => void;
}) {
  const platform = useApplicationPlatform();
  const panels = usePanels();
  const frame = useRef<HTMLIFrameElement>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const visible = useRef(true);
  const latest = useRef({ presentation, onPlacement, onModal, panels });
  latest.current = { presentation, onPlacement, onModal, panels };
  const send = () =>
    frame.current?.contentWindow?.postMessage(
      {
        type: "stage:presentation",
        ...latest.current.presentation,
        visible: !document.hidden && visible.current,
      },
      "*",
    );
  useEffect(() => {
    let alive = true,
      created = "";
    setUrl("");
    setError("");
    void platform.surfaces
      .stageDocument({ id, projectId })
      .then((value) => {
        created = value;
        if (alive) setUrl(value);
        else void platform.surfaces.releaseDocument(value);
      })
      .catch((cause) => {
        if (alive) setError(String(cause));
      });
    return () => {
      alive = false;
      latest.current.onModal(false);
      if (created) void platform.surfaces.releaseDocument(created);
    };
  }, [id, projectId]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const data = event.data;
      if (data?.type === "stage:ready") send();
      if (
        data?.type === "stage:placement" &&
        ["immersive", "sidebar"].includes(data.placement)
      )
        latest.current.onPlacement(data.placement);
      if (data?.type === "stage:modal" && typeof data.open === "boolean")
        latest.current.onModal(data.open);
      if (
        data?.type === "stage:open-link" &&
        typeof data.url === "string" &&
        data.url.length < 4000
      ) {
        try {
          const url = new URL(data.url);
          if (
            ["https:", "http:"].includes(url.protocol) &&
            !url.username &&
            !url.password
          ) {
            latest.current.onModal(false);
            latest.current.onPlacement("sidebar");
            latest.current.panels.openWeb(url.href, url.hostname);
          }
        } catch {
          /* Unsupported links stay inert inside the guest. */
        }
      }
    };
    window.addEventListener("message", receive);
    document.addEventListener("visibilitychange", send);
    return () => {
      window.removeEventListener("message", receive);
      document.removeEventListener("visibilitychange", send);
    };
  }, []);
  useEffect(send, [presentation]);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => {
      visible.current = !!entries[0]?.isIntersecting;
      send();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [url]);
  if (error) return <p role="alert">{error}</p>;
  return url ? (
    <iframe
      ref={frame}
      title={id}
      data-plugin-stage={id}
      sandbox="allow-scripts"
      src={url}
      onLoad={send}
    />
  ) : null;
}
