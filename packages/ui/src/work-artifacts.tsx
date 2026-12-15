"use client";
import {
  BriefcaseBusiness,
  CodeXml,
  FileText,
  FileSpreadsheet,
  Presentation,
  ChevronDown,
  Copy,
} from "lucide-react";
import { useState } from "react";
import { Menu } from "./menu.js";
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
  const [status, setStatus] = useState("");
  const type = name.includes(".") ? name.split(".").pop()?.toUpperCase() : "";
  const format =
    type === "DOCX"
      ? (["Word", FileText] as const)
      : type === "XLSX"
        ? (["Excel", FileSpreadsheet] as const)
        : type === "PPTX"
          ? (["PowerPoint", Presentation] as const)
          : undefined;
  const Icon = format?.[1];
  const open = label("打开", "Open");
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setStatus(label("已复制", "Copied"));
    } catch {
      setStatus(label("复制失败，请重试", "Could not copy. Try again."));
    }
    setTimeout(() => setStatus(""), 1800);
  };
  return (
    <div className="yomni-artifact-row">
      <Button
        className="yomni-artifact-card"
        variant="ghost"
        onClick={onOpen}
        aria-label={open + " " + name}
      >
        <span className="yomni-artifact-page" data-format={type}>
          {Icon ? (
            <Icon size={21} strokeWidth={1.65} />
          ) : (
            <PierreFileIcon path={name} />
          )}
        </span>
        <span className="yomni-artifact-label">
          <strong>{title || name}</strong>
          <small aria-live="polite">
            {status ||
              (title && title !== name
                ? name
                : (format?.[0] ?? (type || label("文件", "File"))))}
          </small>
        </span>
      </Button>
      <div className="yomni-artifact-open">
        <Button size="small" variant="quiet" onClick={onOpen}>
          {open}
        </Button>
        <Menu
          label={label("文件操作", "File actions") + " · " + name}
          popupAlign="end"
          size="compact"
          triggerContent={<ChevronDown size={14} />}
          items={[
            {
              label: label("复制文件名", "Copy file name"),
              icon: Copy,
              onSelect: () => void copy(name),
            },
            {
              label: label("复制路径", "Copy path"),
              icon: Copy,
              onSelect: () => void copy(path),
            },
          ]}
        />
      </div>
    </div>
  );
}
