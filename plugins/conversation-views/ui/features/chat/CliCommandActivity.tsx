import { useId, type ReactNode } from "react";
import { AgentDisclosure } from "@yomni/ui/agent-disclosure";
import { ChevronRight, SquareTerminal } from "@yomni/ui/icons";
import { useLabel } from "@yomni/ui/provider";

export function CliCommandActivity({
  label,
  preview,
  status,
  state,
  open,
  onOpenChange,
  children,
}: {
  label: string;
  preview: string;
  status?: string | undefined;
  state: "running" | "done" | "failed" | "interrupted";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  const localize = useLabel();
  const outcome = state === "done" ? localize("成功", "Succeeded")
    : state === "failed" ? [localize("失败", "Failed"), status].filter(Boolean).join(" · ")
    : status ?? localize("执行中", "Running");
  return (
    <div className="cli-command-activity" data-kind="terminal" data-state={state}>
      <button
        type="button"
        className="yomni-tool-execution-summary cli-command-toggle"
        aria-expanded={open}
        aria-controls={id}
        aria-label={[label, preview, !open && status].filter(Boolean).join(" ")}
        onClick={() => onOpenChange(!open)}
      >
        <SquareTerminal size={14} aria-hidden="true" />
        {state === "done" && <span className="cli-command-status">{localize("已运行", "Ran")}</span>}
        {state === "failed" && <span className="cli-command-status">{label}</span>}
        <span className="cli-command-preview" dir="auto" data-activity-running={state === "running" || undefined}>{preview}</span>
        <ChevronRight size={12} className="cli-command-chevron" aria-hidden="true" />
      </button>
      <AgentDisclosure open={open} id={id} className="yomni-tool-execution-detail">
        <div className="cli-command-body" data-live-terminal-reading={state === "running" ? "" : undefined}>
          <div className="cli-command-heading">{localize("终端输出", "Terminal output")}</div>
          {children}
          <div className="cli-command-footer">
            <small className="cli-command-exit" role="status">{outcome}</small>
          </div>
        </div>
      </AgentDisclosure>
    </div>
  );
}
