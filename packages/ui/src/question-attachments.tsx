import type { Attachment } from "@yomni/contracts";
import { Paperclip, X } from "./icons.js";
import { Button, IconButton } from "./primitives.js";
import { Tooltip } from "./tooltip.js";
import { useUi } from "./provider.js";

export function QuestionAttachments({
  files,
  onPick,
  onRemove,
  error,
  compact,
}: {
  files: readonly Attachment[];
  onPick?: () => void;
  onRemove?: (id: string) => void;
  error?: boolean;
  compact?: boolean;
}) {
  const zh = useUi().locale.startsWith("zh");
  const label = zh ? "添加附件" : "Attach files";
  if (compact && onPick)
    return (
      <Tooltip content={label}>
        <IconButton
          type="button"
          aria-label={label}
          variant="quiet"
          onClick={onPick}
        >
          <Paperclip size={14} aria-hidden />
        </IconButton>
      </Tooltip>
    );
  return (
    <div className="yomni-question-attachments">
      {onPick && (
        <Button type="button" size="small" variant="quiet" onClick={onPick}>
          <Paperclip size={14} aria-hidden />
          {label}
        </Button>
      )}
      {files.map((file) => {
        const remove = zh ? `移除 ${file.name}` : `Remove ${file.name}`;
        return (
          <span className="yomni-question-attachment" key={file.id}>
            <Tooltip content={file.name}>
              <span>{file.name}</span>
            </Tooltip>
            {onRemove && (
              <Tooltip content={remove}>
                <IconButton
                  size="small"
                  variant="quiet"
                  type="button"
                  aria-label={remove}
                  onClick={() => onRemove(file.id)}
                >
                  <X size={13} aria-hidden />
                </IconButton>
              </Tooltip>
            )}
          </span>
        );
      })}
      {error && (
        <span role="alert">
          {zh
            ? "未能添加文件，请重新选择。"
            : "Couldn’t attach files. Choose them again."}
        </span>
      )}
    </div>
  );
}
