"use client";
import { BriefcaseBusiness, CodeXml, ArrowUpRight } from "lucide-react";
import { useLabel } from "./provider.js";
import { Button, Select } from "./primitives.js";
import { PierreFileIcon } from "./pierre-file-icon.js";

type Mode = "office" | "coding";

export function WorkModePicker({
  value,
  disabled,
  onChange,
}: {
  value: Mode;
  disabled?: boolean;
  onChange(value: Mode): void;
}) {
  const label = useLabel();
  return (
    <Select
      label={label("工作模式", "Work mode")}
      value={value}
      disabled={!!disabled}
      width="compact"
      className="yomni-work-mode"
      onValueChange={(mode) => {
        if (mode === "office" || mode === "coding") onChange(mode);
      }}
      options={[
        {
          value: "office",
          label: label("办公", "Office"),
          icon: <BriefcaseBusiness size={15} />,
        },
        {
          value: "coding",
          label: label("编程", "Coding"),
          icon: <CodeXml size={15} />,
        },
      ]}
    />
  );
}

/** The file provider owns opening and permissions. This component only presents the delivery. */
export function ArtifactCard({
  path,
  title,
  onOpen,
}: {
  path: string;
  title?: string | undefined;
  onOpen(): void;
}) {
  const label = useLabel();
  const name = path.split(/[\\/]/).pop() || path;
  const type = name.includes(".") ? name.split(".").pop()?.toUpperCase() : "";
  return (
    <Button
      className="yomni-artifact-card"
      variant="ghost"
      onClick={onOpen}
      aria-label={label("打开", "Open") + " " + name}
    >
      <span className="yomni-artifact-page">
        <PierreFileIcon path={name} />
      </span>
      <span className="yomni-artifact-label">
        <strong>{title || name}</strong>
        <small>
          {title && title !== name ? name : type || label("文件", "File")}
        </small>
      </span>
      <ArrowUpRight size={15} aria-hidden />
    </Button>
  );
}
