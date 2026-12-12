import React, { useEffect, useState } from "react";
import { Button, Tooltip, useLabel } from "@yomni/ui";
import { FileDiff } from "@yomni/ui/icons";
import { PullRequestEntry, type EntryApi } from "./PullRequestEntry";

type Repository = { id: string; name: string; kind: string };
type Summary = {
  repository: boolean;
  added: number;
  removed: number;
  files: number;
};
type Entry = Repository & { summary?: Summary };

export default function ProjectReviewEntry({ api }: { api: EntryApi }) {
  const label = useLabel();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState<"read" | "open">();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let reading = false;
    let mounted = true;
    const load = async () => {
      if (reading || !mounted || api.signal.aborted) return;
      reading = true;
      try {
        let repos: Repository[];
        try {
          const result = await api.command.execute<{ items: Repository[] }>(
            "yomni.git.project.repositories",
            {},
          );
          repos = result.items.filter((item) => item.kind === "git");
        } catch {
          const primary = await api.command.execute<Summary>(
            "yomni.git.project.load",
            {},
          );
          repos = primary.repository
            ? [{ id: ".", name: "", kind: "git" }]
            : [];
        }
        const next = await Promise.all(
          repos.map(async (repo) => ({
            ...repo,
            summary: await api.command
              .execute<Summary>("yomni.git.project.load", {
                repositoryId: repo.id,
              })
              .catch(() => undefined),
          })),
        );
        if (mounted) {
          setEntries(next);
          setError(undefined);
        }
      } catch {
        if (mounted) setError("read");
      } finally {
        reading = false;
      }
    };
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [api.signal]);
  const open = async (id: string) => {
    setBusy(true);
    try {
      await api.command.execute(
        "yomni.git.project.open",
        id === "." && entries.length === 1 ? {} : { repositoryId: id },
      );
    } catch {
      if (!api.signal.aborted) setError("open");
    } finally {
      if (!api.signal.aborted) setBusy(false);
    }
  };
  return (
    <>
      {entries.map(({ id, name, summary }) => (
        <Tooltip
          key={id}
          content={
            summary
              ? label(
                  `${summary.files} 个改动文件`,
                  `${summary.files} changed files`,
                )
              : label("打开仓库以查看改动", "Open repository changes")
          }
        >
          <Button
            variant="ghost"
            className="project-row"
            disabled={busy}
            onClick={() => void open(id)}
          >
            <FileDiff size={16} />
            <span>
              {entries.length === 1 && id === "."
                ? label("变更", "Changes")
                : name}
            </span>
            {summary && (
              <span
                style={{
                  flex: "none",
                  display: "flex",
                  gap: 6,
                  fontSize: 11,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                <span style={{ color: "var(--yomni-success)" }}>
                  +{summary.added}
                </span>
                <span style={{ color: "var(--yomni-danger)" }}>
                  −{summary.removed}
                </span>
              </span>
            )}
          </Button>
        </Tooltip>
      ))}
      {entries.some((repo) => repo.id === ".") && (
        <PullRequestEntry api={api} />
      )}
      {error && (
        <p role="alert" className="project-error">
          {error === "read"
            ? label(
                "请检查变更审查权限后重试。",
                "Check change review permissions and try again.",
              )
            : label(
                "请重新打开项目以查看变更。",
                "Reopen the project to review changes.",
              )}
        </p>
      )}
    </>
  );
}
