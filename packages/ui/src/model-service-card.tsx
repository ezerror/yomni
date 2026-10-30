"use client";
import type { ReactNode } from "react";
import { Copy, Pencil, Trash2 } from "./icons.js";
import { ManageItem } from "./manage-item.js";
import { IconButton } from "./primitives.js";

export interface ModelServiceCardProps {
  title: string;
  description?: string;
  icon: ReactNode;
  enabled?: boolean;
  disabled?: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  onEdit: () => void;
  onCopy?: () => void;
  onDelete?: () => void;
  labels: { edit: string; copy?: string; remove?: string };
}

/** Shared compact service row for remote connections and local model runtimes. */
export function ModelServiceCard({
  title,
  description,
  icon,
  enabled,
  disabled,
  onEnabledChange,
  onEdit,
  onCopy,
  onDelete,
  labels,
}: ModelServiceCardProps) {
  return (
    <ManageItem
      variant="row"
      density="compact"
      title={title}
      description={description}
      icon={icon}
      enabled={enabled}
      onEnabledChange={onEnabledChange}
      onOpen={onEdit}
      disabled={disabled}
      actions={
        <>
          <IconButton
            variant="quiet"
            size="small"
            disabled={disabled}
            aria-label={labels.edit}
            title={labels.edit}
            onClick={onEdit}
          >
            <Pencil size={15} />
          </IconButton>
          {onCopy && (
            <IconButton
              variant="quiet"
              size="small"
              disabled={disabled}
              aria-label={labels.copy ?? "Duplicate"}
              title={labels.copy ?? "Duplicate"}
              onClick={onCopy}
            >
              <Copy size={15} />
            </IconButton>
          )}
          {onDelete && (
            <IconButton
              variant="quiet"
              size="small"
              disabled={disabled}
              aria-label={labels.remove ?? "Remove"}
              title={labels.remove ?? "Remove"}
              onClick={onDelete}
            >
              <Trash2 size={15} />
            </IconButton>
          )}
        </>
      }
    />
  );
}
