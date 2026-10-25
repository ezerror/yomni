import React, { useEffect, useRef, useState } from "react";
import { Button, PopoverMorph } from "@anypal/ui";
import type { PluginToolRendererProps } from "@anypal/contracts";

type IndicatorData = {
  kind: "indicator";
  reviewScope?: string;
  runId?: string;
  files: { path: string; added: number; removed: number }[];
  pendingPaths?: string[];
  added?: number;
  removed?: number;
};

export function TurnChangeIndicator(props: PluginToolRendererProps) {
  const anchor = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const [cardOpen, setCardOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(8);
  const data = props.data as IndicatorData;
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  useEffect(() => {
    setVisibleCount(8);
    setCardOpen(false);
  }, [data.runId]);
  if (!data.runId || !data.files?.length) return null;
  const chinese = props.locale === "zh";
  const pending = new Set(data.pendingPaths ?? []);
  const cancelClose = () => clearTimeout(closeTimer.current);
  const show = () => {
    cancelClose();
    setCardOpen(true);
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setCardOpen(false), 180);
  };
  const open = () => {
    setCardOpen(false);
    void props.act?.("open", data.runId);
  };
  const visible = data.files.slice(0, visibleCount);
  return (
    <>
      <Button
        ref={anchor}
        variant="ghost"
        size="small"
        className="turn-change-indicator"
        onClick={open}
        onMouseEnter={show}
        onMouseLeave={scheduleClose}
        onFocus={show}
        onBlur={scheduleClose}
        aria-label={
          chinese ? "打开本轮变更审查" : "Open this turn's change review"
        }
      >
        <span>
          {chinese
            ? `${data.files.length} 个文件已更改`
            : `${data.files.length} files changed`}
        </span>
        <span className="added">+{data.added ?? 0}</span>
        <span className="removed">−{data.removed ?? 0}</span>
      </Button>
      <PopoverMorph
        open={cardOpen}
        onOpenChange={setCardOpen}
        anchor={anchor.current}
        align="start"
        placement="above-start"
        className="turn-change-indicator-popover"
      >
        <div
          className="turn-change-indicator-card"
          role="region"
          aria-label={chinese ? "本轮更改文件" : "Changed files in this turn"}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          onFocus={cancelClose}
          onBlur={scheduleClose}
        >
          <div className="turn-change-indicator-files">
            {visible.map((file) => (
              <div key={file.path} className="turn-change-indicator-file">
                <span>
                  {file.path}
                  {pending.has(file.path)
                    ? chinese
                      ? " · 生成中"
                      : " · generating"
                    : ""}
                </span>
                <small>
                  <span className="added">+{file.added}</span>
                  <span className="removed">−{file.removed}</span>
                </small>
              </div>
            ))}
          </div>
          {data.files.length > 8 && (
            <Button
              variant="ghost"
              size="small"
              className="turn-change-indicator-expand"
              onClick={() =>
                setVisibleCount((count) =>
                  count >= data.files.length
                    ? 8
                    : Math.min(data.files.length, count + 40),
                )
              }
              aria-expanded={visibleCount > 8}
            >
              {visibleCount >= data.files.length
                ? chinese
                  ? "收起"
                  : "Show less"
                : chinese
                  ? `显示更多（剩余 ${data.files.length - visibleCount} 个）`
                  : `Show more (${data.files.length - visibleCount} remaining)`}
            </Button>
          )}
        </div>
      </PopoverMorph>
    </>
  );
}
