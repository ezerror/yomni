import React, { useRef } from "react";
export function NavigationResize({
  width,
  maxWidth,
  onResize,
  label,
}: {
  width: number;
  maxWidth: () => number;
  onResize: (width: number) => void;
  label: string;
}) {
  const drag = useRef<{ x: number; width: number } | undefined>(undefined);
  const resize = (value: number) =>
    onResize(Math.min(Math.max(value, 160), Math.max(160, maxWidth())));
  return (
    <div
      className="review-navigation-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={0}
      aria-valuemin={160}
      aria-valuemax={Math.max(160, maxWidth())}
      aria-valuenow={Math.round(width)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        drag.current = { x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current)
          resize(drag.current.width + drag.current.x - event.clientX);
      }}
      onPointerUp={(event) => {
        drag.current = undefined;
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
      }}
      onPointerCancel={() => {
        drag.current = undefined;
      }}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
          return;
        event.preventDefault();
        resize(
          event.key === "Home"
            ? 160
            : event.key === "End"
              ? maxWidth()
              : width + (event.key === "ArrowLeft" ? 16 : -16),
        );
      }}
    />
  );
}
