import React, { useEffect, useState } from "react";
import { Button, Tooltip } from "@yomni/ui";
import { FileDiff } from "@yomni/ui/icons";
import { PullRequestEntry } from "./PullRequestEntry";
interface Api {
  signal: AbortSignal;
  command: { execute<T>(id: string, input: unknown): Promise<T> };
}
export default function ProjectReviewEntry({ api }: { api: Api }) {
  const [summary, setSummary] = useState<{
    repository: boolean;
    added: number;
    removed: number;
    files: number;
  }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let reading = false;
    const load = async () => {
      if (reading || api.signal.aborted) return;
      reading = true;
      try {
        const value = await api.command.execute<NonNullable<typeof summary>>(
          "yomni.git.project.load",
          {},
        );
        if (!api.signal.aborted) {
          setSummary(value);
          setError("");
        }
      } catch {
        if (!api.signal.aborted)
          setError("无法读取变更，请检查变更审查插件权限后重试。");
      } finally {
        reading = false;
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [api.signal]);
  const open = async () => {
    setBusy(true);
    try {
      await api.command.execute("yomni.git.project.open", {});
    } catch {
      if (!api.signal.aborted)
        setError("无法打开变更，请重新启用变更审查插件后重试。");
    } finally {
      if (!api.signal.aborted) setBusy(false);
    }
  };
  if (summary && !summary.repository) return null;
  return (
    <>
      <Tooltip
        content={summary ? `${summary.files} 个改动文件` : "读取工作区变更"}
      >
        <Button
          variant="ghost"
          className="project-row"
          disabled={busy}
          onClick={() => void open()}
        >
          <FileDiff size={16} />
          <span>变更</span>
          <span
            style={{
              flex: "none",
              display: "flex",
              gap: 6,
              fontSize: 11,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <span style={{ color: "var(--yomni-success,#15946c)" }}>
              +{summary?.added ?? 0}
            </span>
            <span style={{ color: "var(--yomni-danger,#d45169)" }}>
              −{summary?.removed ?? 0}
            </span>
          </span>
        </Button>
      </Tooltip>
      {summary?.repository && <PullRequestEntry api={api} />}
      {error && (
        <p
          role="alert"
          style={{ margin: "4px 8px", fontSize: 12, color: "var(--yomni-danger)" }}
        >
          {error}
        </p>
      )}
    </>
  );
}
