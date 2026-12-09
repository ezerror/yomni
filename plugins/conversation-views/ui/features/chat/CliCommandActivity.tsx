import { useId, useState, type ReactNode } from "react";
import { AgentDisclosure, useDisclosureVisibility } from "@yomni/ui/agent-disclosure";
import { Braces, ChevronRight, LoaderCircle, Terminal } from "@yomni/ui/icons";
import { useLabel } from "@yomni/ui/provider";

export function CliCommandActivity({
  label,
  preview,
  status,
  state,
  input,
  result,
  open,
  onOpenChange,
  children,
}: {
  label: string;
  preview: string;
  status?: string | undefined;
  state: "running" | "done" | "failed" | "interrupted";
  input: unknown;
  result: unknown;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  const localize = useLabel();
  const visible = useDisclosureVisibility();
  const [detailsOpen, setDetailsOpen] = useState(false);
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
        {state === "running" ? (
          <LoaderCircle size={14} className="yomni-agent-spin" aria-hidden="true" />
        ) : <Terminal size={14} aria-hidden="true" />}
        <span className="cli-command-preview" dir="auto">{preview}</span>
        {!open && status && <small className="cli-command-status">{status}</small>}
        <ChevronRight size={12} className="cli-command-chevron" aria-hidden="true" />
      </button>
      <AgentDisclosure open={open} id={id} className="yomni-tool-execution-detail">
        <div className="cli-command-body" data-live-terminal-reading={state === "running" ? "" : undefined}>
          {children}
          <details className="cli-command-diagnostics yomni-tool-execution-raw" onToggle={(event) => setDetailsOpen(event.currentTarget.open)}>
            <summary><Braces size={13} aria-hidden="true" />{localize("调用详情", "Call details")}</summary>
            {open && visible && detailsOpen && (
              <>
                <p>{localize("参数", "Arguments")}</p>
                <pre>{JSON.stringify(input, null, 2)}</pre>
                {result !== undefined && (
                  <>
                    <p>{localize("原始结果", "Raw output")}</p>
                    <pre>{typeof result === "string" ? result : JSON.stringify(result, null, 2)}</pre>
                  </>
                )}
              </>
            )}
          </details>
        </div>
      </AgentDisclosure>
    </div>
  );
}
