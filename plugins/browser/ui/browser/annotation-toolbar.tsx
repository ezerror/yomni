import React, { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, PopoverMorph, Tooltip } from "@yomni/ui";
import {
  Eye,
  EyeOff,
  GripVertical,
  SplitSquareHorizontal,
  Trash2,
  X,
} from "@yomni/ui/icons";

export function AnnotationToolbar({
  viewport,
  count,
  zh,
  markersVisible,
  previewOriginal,
  busy,
  editing,
  canSend,
  onMarkers,
  onOriginal,
  onDiscard,
  onSend,
  onExit,
}: {
  viewport: HTMLElement;
  count: number;
  zh: boolean;
  markersVisible: boolean;
  previewOriginal: boolean;
  busy: boolean;
  editing: boolean;
  canSend: boolean;
  onMarkers(): void;
  onOriginal(value: boolean): void;
  onDiscard(): void;
  onSend(): void;
  onExit(): void;
}) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const [position, setPosition] = useState({ x: 0.5, y: 1 });
  const drag = useRef<{
    pointerId: number;
    x: number;
    y: number;
    start: { x: number; y: number };
    width: number;
    height: number;
  } | null>(null);
  const label = (chinese: string, english: string) => (zh ? chinese : english);
  return (
    <>
      {createPortal(
        <span
          ref={setAnchor}
          className="browser-annotation-toolbar-anchor"
          style={{
            left: `${position.x * 100}%`,
            top: `calc(${position.y * 100}% - 28px)`,
          }}
        />,
        viewport,
      )}
      <PopoverMorph
        open={!!anchor}
        anchor={anchor}
        placement="above-center"
        repositionKey={`${position.x}:${position.y}`}
        onOpenChange={() => {}}
        className="browser-annotation-toolbar"
      >
        <div
          className="browser-annotation-toolbar-items"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Tooltip content={label("拖动工具栏", "Move toolbar")}>
            <Button
              variant="ghost"
              size="icon"
              aria-label={label("移动工具栏", "Move toolbar")}
              onPointerDown={(event) => {
                const panel = event.currentTarget.closest(
                  ".browser-annotation-toolbar",
                ) as HTMLElement | null;
                drag.current = {
                  pointerId: event.pointerId,
                  x: event.clientX,
                  y: event.clientY,
                  start: position,
                  width: panel?.offsetWidth ?? 0,
                  height: panel?.offsetHeight ?? 0,
                };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                const current = drag.current;
                if (
                  !current ||
                  current.pointerId !== event.pointerId ||
                  !event.currentTarget.hasPointerCapture(event.pointerId)
                )
                  return;
                const rect = viewport.getBoundingClientRect();
                const half = Math.min(
                  0.5,
                  (current.width / 2 + 8) / rect.width,
                );
                const top = Math.min(1, (current.height + 34) / rect.height);
                setPosition({
                  x: Math.max(
                    half,
                    Math.min(
                      1 - half,
                      current.start.x +
                        (event.clientX - current.x) / rect.width,
                    ),
                  ),
                  y: Math.max(
                    top,
                    Math.min(
                      1,
                      current.start.y +
                        (event.clientY - current.y) / rect.height,
                    ),
                  ),
                });
              }}
              onPointerUp={() => {
                drag.current = null;
              }}
              onPointerCancel={() => {
                drag.current = null;
              }}
              onLostPointerCapture={() => {
                drag.current = null;
              }}
              onKeyDown={(event) => {
                if (event.key === "Home") {
                  event.preventDefault();
                  setPosition({ x: 0.5, y: 1 });
                  return;
                }
                const delta = {
                  ArrowLeft: [-0.02, 0],
                  ArrowRight: [0.02, 0],
                  ArrowUp: [0, -0.02],
                  ArrowDown: [0, 0.02],
                }[event.key];
                if (delta) {
                  event.preventDefault();
                  setPosition((p) => ({
                    x: Math.max(0, Math.min(1, p.x + delta[0]!)),
                    y: Math.max(0, Math.min(1, p.y + delta[1]!)),
                  }));
                }
              }}
            >
              <GripVertical size={15} />
            </Button>
          </Tooltip>
          <span className="browser-annotation-toolbar-status">
            {label("正在批注", "Annotating")} · {count}
          </span>
          <Tooltip
            content={
              markersVisible
                ? label("隐藏标记", "Hide markers")
                : label("显示标记", "Show markers")
            }
          >
            <Button
              variant="ghost"
              size="icon"
              aria-label={
                markersVisible
                  ? label("隐藏标记", "Hide markers")
                  : label("显示标记", "Show markers")
              }
              aria-pressed={!markersVisible}
              onClick={onMarkers}
            >
              {markersVisible ? <EyeOff size={15} /> : <Eye size={15} />}
            </Button>
          </Tooltip>
          <Tooltip content={label("按住查看原网页", "Hold to view original")}>
            <Button
              variant="ghost"
              size="icon"
              aria-label={label("按住查看原网页", "Hold to view original")}
              aria-pressed={previewOriginal}
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                onOriginal(true);
              }}
              onPointerUp={() => onOriginal(false)}
              onPointerCancel={() => onOriginal(false)}
              onLostPointerCapture={() => onOriginal(false)}
              onKeyDown={(event) => {
                if (event.key === " " || event.key === "Enter") {
                  event.preventDefault();
                  onOriginal(true);
                }
              }}
              onKeyUp={(event) => {
                if (event.key === " " || event.key === "Enter")
                  onOriginal(false);
              }}
              onBlur={() => onOriginal(false)}
            >
              <SplitSquareHorizontal size={15} />
            </Button>
          </Tooltip>
          <Tooltip content={label("丢弃批注", "Discard annotations")}>
            <Button
              variant="ghost"
              size="icon"
              aria-label={label("丢弃批注", "Discard annotations")}
              disabled={busy || editing || !count}
              onClick={onDiscard}
            >
              <Trash2 size={15} />
            </Button>
          </Tooltip>
          <Button
            variant="primary"
            size="small"
            disabled={busy || editing || !count || !canSend}
            onClick={onSend}
          >
            {label("发送", "Send")}
          </Button>
          <Tooltip content={label("退出批注模式", "Exit annotation mode")}>
            <Button
              variant="ghost"
              size="icon"
              aria-label={label("退出批注模式", "Exit annotation mode")}
              disabled={busy}
              onClick={onExit}
            >
              <X size={15} />
            </Button>
          </Tooltip>
        </div>
      </PopoverMorph>
    </>
  );
}
