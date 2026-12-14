import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";

const english = {
  root: "Worktree directory",
  default: "Default directory",
  choose: "Choose folder",
  save: "Save directory",
  reset: "Restore default",
  retry: "Retry",
  loading: "Loading…",
  loadError: "Could not read the worktree directory. Retry.",
  pickError: "Could not open the folder picker. Try again.",
  saveError: "Choose another writable directory or restore the default.",
};
const chinese: typeof english = {
  root: "工作树存放目录",
  default: "默认目录",
  choose: "选择文件夹",
  save: "保存目录",
  reset: "恢复默认",
  retry: "重试",
  loading: "加载中…",
  loadError: "无法读取工作树存放目录，请重试。",
  pickError: "无法打开文件夹选择窗口，请重试。",
  saveError: "请选择其他可写目录，或恢复默认目录。",
};

interface SlotApi {
  signal: AbortSignal;
  command: { execute<T>(id: string, input: unknown): Promise<T> };
}

export default function ProjectWorktreeSettings({
  api,
  projectId,
  locale,
  pickDirectory,
  disabled,
}: {
  api: SlotApi;
  projectId?: string;
  locale: string;
  pickDirectory(): Promise<string | undefined>;
  disabled: boolean;
}) {
  const t = locale.startsWith("zh") ? chinese : english;
  const [root, setRoot] = useState<string | null>();
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"loadError" | "pickError" | "saveError">();
  const pending = useRef(false);
  const currentApi = useRef(api);
  currentApi.current = api;

  const load = useCallback(async () => {
    const { signal, command } = currentApi.current;
    setError(undefined);
    try {
      const value = await command.execute<string | null>(
        "yomni.worktrees.root.read",
        { projectId },
      );
      if (!signal.aborted) setRoot(value);
    } catch {
      if (!signal.aborted) setError("loadError");
    }
  }, [projectId]);
  useEffect(() => {
    void load();
  }, [api.signal, load]);

  const perform = async (
    failure: "pickError" | "saveError",
    action: () => Promise<void>,
  ) => {
    if (disabled || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch {
      if (!api.signal.aborted) setError(failure);
    } finally {
      pending.current = false;
      if (!api.signal.aborted) setBusy(false);
    }
  };
  const pick = () =>
    perform("pickError", async () => {
      const path = await pickDirectory();
      if (!api.signal.aborted && path)
        setDraft(path === root ? undefined : path);
    });
  const save = (path: string | null) =>
    perform("saveError", async () => {
      const value = await api.command.execute<string | null>(
        "yomni.worktrees.root.update",
        { projectId, path },
      );
      if (!api.signal.aborted) {
        setRoot(value);
        setDraft(undefined);
      }
    });

  const locked = disabled || busy;
  const shown = draft ?? root;
  return (
    <div className="project-settings-location">
      <div className="project-settings-row">
        <span>{t.root}</span>
        <div className="project-settings-value">
          {shown ? (
            <span className="project-settings-path">{shown}</span>
          ) : (
            <span>{root === null ? t.default : error ? "" : t.loading}</span>
          )}
          {error === "loadError" ? (
            <Button
              size="small"
              type="button"
              disabled={locked}
              onClick={() => void load()}
            >
              {t.retry}
            </Button>
          ) : (
            <Button
              size="small"
              type="button"
              disabled={locked || root === undefined}
              onClick={() => void pick()}
            >
              {t.choose}
            </Button>
          )}
        </div>
      </div>
      {(draft || root) && (
        <div className="project-settings-row">
          <span aria-hidden="true" />
          <div
            className="project-settings-value"
            style={{ justifyContent: "flex-end", flexWrap: "wrap" }}
          >
            {root && (
              <Button
                size="small"
                type="button"
                disabled={locked}
                onClick={() => void save(null)}
              >
                {t.reset}
              </Button>
            )}
            {draft && (
              <Button
                size="small"
                type="button"
                disabled={locked}
                onClick={() => void save(draft)}
              >
                {t.save}
              </Button>
            )}
          </div>
        </div>
      )}
      {error && <DialogNotice tone="error">{t[error]}</DialogNotice>}
    </div>
  );
}
