import { Button } from "@anypal/ui/primitives";
import { Tooltip } from "@anypal/ui/tooltip";
import { Clock, UserRound, Workflow } from "@anypal/ui/icons";

interface Props {
  executorName?: string | undefined;
  sourceLabel?: string | undefined;
  sourceIcon?: "role" | "workflow" | "clock" | undefined;
  openSourceLabel: string;
  onOpenSource?: (() => void) | undefined;
}

/** Execution identity and task provenance remain independently visible. */
export function ConversationSourceBadges({
  executorName,
  sourceLabel,
  sourceIcon,
  openSourceLabel,
  onOpenSource,
}: Props) {
  if (!executorName && !sourceLabel) return null;
  const sourceClass = `scheduled-conversation-badge${sourceIcon === "role" ? " role-task-conversation-badge" : ""}`;
  const sourceContent = (
    <>
      {sourceIcon === "role" ? (
        <UserRound size={12} aria-hidden />
      ) : sourceIcon === "workflow" ? (
        <Workflow size={12} aria-hidden />
      ) : (
        <Clock size={12} aria-hidden />
      )}
      <span>{sourceLabel}</span>
    </>
  );
  return (
    <span className="conversation-source-badges">
      {executorName && (
        <Tooltip content={executorName}>
          <span className="scheduled-conversation-badge role-task-conversation-badge scheduled-conversation-badge-static">
            <UserRound size={12} aria-hidden />
            <span>{executorName}</span>
          </span>
        </Tooltip>
      )}
      {sourceLabel &&
        (onOpenSource ? (
          <Tooltip content={openSourceLabel}>
            <Button
              variant="quiet"
              size="small"
              className={sourceClass}
              aria-label={openSourceLabel}
              onClick={onOpenSource}
            >
              {sourceContent}
            </Button>
          </Tooltip>
        ) : (
          <span
            className={`${sourceClass} scheduled-conversation-badge-static`}
          >
            {sourceContent}
          </span>
        ))}
    </span>
  );
}
