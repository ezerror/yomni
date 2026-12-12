import React, { useEffect, useState } from "react";
import { Button, Dialog, Input, useLabel, useUi } from "@yomni/ui";
import { GitFork } from "@yomni/ui/icons";

export interface EntryApi {
  signal: AbortSignal;
  command: { execute<T>(id: string, input: unknown): Promise<T> };
}
type Watch = {
  repository: string;
  number: number;
  state: "open" | "closed" | "merged";
};
type Status = { repository?: string; watch: Watch | null };

export function PullRequestEntry({ api }: { api: EntryApi }) {
  const label = useLabel();
  const { locale } = useUi();
  const [status, setStatus] = useState<Status>();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let mounted = true;
    void api.command
      .execute<Status>("yomni.git.pull-request.status", {})
      .then((result) => {
        if (mounted) setStatus(result);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [api.signal, open]);
  if (!status?.repository && !status?.watch) return null;
  const watch = status.watch;
  const title = watch
    ? `${watch.repository} #${watch.number}`
    : label("跟踪拉取请求", "Follow pull request");
  async function submit(stop: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await api.command.execute<Watch | null>(
        stop ? "yomni.git.pull-request.stop" : "yomni.git.pull-request.follow",
        stop ? {} : { value: value.trim(), locale },
      );
      setStatus((current) => ({ ...current, watch: updated }));
      setOpen(false);
      setValue("");
    } catch {
      setError(
        stop
          ? label("请重试停止跟踪。", "Try stopping this subscription again.")
          : label(
              "请检查此仓库的公开拉取请求编号、网络连接和通知权限，然后重试。",
              "Check the public pull request number, network connection and notification access, then try again.",
            ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        className="project-row"
        variant="ghost"
        onClick={() => {
          setError("");
          setOpen(true);
        }}
      >
        <GitFork size={16} />
        <span>{title}</span>
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        title={title}
        size="compact"
        footer={
          <Button
            disabled={busy || (!watch && !value.trim())}
            onClick={() => void submit(Boolean(watch))}
          >
            {watch
              ? label("移除跟踪", "Remove subscription")
              : label("跟踪", "Follow")}
          </Button>
        }
      >
        {watch ? (
          <p>
            {watch.state === "merged"
              ? label("已合并", "Merged")
              : watch.state === "closed"
                ? label("已关闭", "Closed")
                : label("正在跟踪", "Following")}
          </p>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (value.trim()) void submit(false);
            }}
          >
            <Input
              label={label("拉取请求编号或链接", "Pull request number or URL")}
              value={value}
              onChange={setValue}
              placeholder="#123"
              maxLength={500}
            />
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </Dialog>
    </>
  );
}
