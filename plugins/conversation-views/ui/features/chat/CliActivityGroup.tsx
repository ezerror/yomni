import { useId, type ReactNode } from "react";
import { AgentToolFailureCount } from "@yomni/ui/agent-activity";
import { AgentDisclosure } from "@yomni/ui/agent-disclosure";
import { ChevronRight, ListChecks, LoaderCircle } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";

export function CliActivityGroup({
  summary,
  running = false,
  awaitingDecision = false,
  failedCount = 0,
  icon,
  open,
  onOpenChange,
  children,
}: {
  summary: string;
  running?: boolean;
  awaitingDecision?: boolean;
  failedCount?: number;
  icon?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="cli-tool-group">
      <Button
        size="small"
        variant="quiet"
        className="cli-tool-group-toggle"
        data-activity-review
        aria-expanded={open}
        aria-controls={id}
        aria-disabled={awaitingDecision || undefined}
        onClick={() => { if (!awaitingDecision) onOpenChange(!open); }}
      >
        {running ? (
          <LoaderCircle size={14} className="yomni-agent-spin" aria-hidden="true" />
        ) : icon ?? (
          <ListChecks size={14} className="cli-tool-group-icon" aria-hidden="true" />
        )}
        <span className="cli-tool-group-label" dir="auto">{summary}</span>
        {!open && <AgentToolFailureCount count={failedCount} />}
        <ChevronRight size={12} className="cli-tool-group-chevron" aria-hidden="true" />
      </Button>
      <AgentDisclosure open={open} id={id}>
        <div className="tool-timeline-list cli-tool-list">{children}</div>
      </AgentDisclosure>
    </div>
  );
}
