import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RotateCcw, X } from "@anypal/ui/icons";
import { Tooltip } from "@anypal/ui/tooltip";

export function PluginAudioFeedback({
  anchor,
  label,
  detail,
  percent,
  error,
  zh,
  onRetry,
  onDismiss,
}: {
  anchor: HTMLElement | null;
  label: string;
  detail?: string;
  percent?: number;
  error?: string;
  zh: boolean;
  onRetry(): void;
  onDismiss(): void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0, visible: false });
  useLayoutEffect(() => {
    if (!anchor || !panel.current) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const bounds = panel.current!.getBoundingClientRect();
      const left = Math.max(
        12,
        Math.min(
          rect.right - bounds.width,
          window.innerWidth - bounds.width - 12,
        ),
      );
      const above = rect.top - bounds.height - 10;
      const top = Math.max(
        12,
        Math.min(
          above >= 12 ? above : rect.bottom + 10,
          window.innerHeight - bounds.height - 12,
        ),
      );
      setPosition({ left, top, visible: true });
    };
    const observer = new ResizeObserver(place);
    observer.observe(panel.current);
    observer.observe(anchor);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    place();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor]);
  return createPortal(
    <div
      ref={panel}
      className={`plugin-audio-feedback${error ? " plugin-audio-feedback-error" : ""}`}
      role={error ? "alert" : "status"}
      style={{
        left: position.left,
        top: position.top,
        visibility: position.visible ? "visible" : "hidden",
      }}
    >
      <div className="plugin-audio-feedback-heading">
        <strong>{label}</strong>
        {error && (
          <Tooltip content={zh ? "关闭" : "Dismiss"}>
            <button
              type="button"
              aria-label={zh ? "关闭语音错误提示" : "Dismiss voice error"}
              onClick={onDismiss}
            >
              <X size={14} />
            </button>
          </Tooltip>
        )}
      </div>
      {percent !== undefined && !error && (
        <progress max={100} value={percent} aria-label={label} />
      )}
      {detail && !error && (
        <span className="plugin-audio-feedback-detail">{detail}</span>
      )}
      {error && (
        <>
          <p>{error}</p>
          <button
            type="button"
            className="plugin-audio-retry"
            onClick={onRetry}
          >
            <RotateCcw size={14} />
            {zh ? "重试" : "Retry"}
          </button>
        </>
      )}
    </div>,
    document.querySelector(".desktop-appearance") ?? document.body,
  );
}
