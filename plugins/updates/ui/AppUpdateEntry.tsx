import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";
import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@anypal/ui/primitives";
import { Dialog, DialogNotice } from "@anypal/ui/dialog";
import { Tooltip } from "@anypal/ui/tooltip";
import { Download, RefreshCw } from "@anypal/ui/icons";
import type { AppUpdateState } from "@anypal/contracts/updates";
import "./app-updates.css";
const MarkdownView = lazy(() =>
  import("@anypal/ui/markdown").then((module) => ({
    default: module.MarkdownView,
  })),
);
export function AppUpdateEntry() {
  const { updates } = useApplicationServices();
  const { i18n } = useTranslation("core"),
    zh = i18n.language.startsWith("zh");
  const [state, setState] = useState<AppUpdateState | null>(null),
    [open, setOpen] = useState(false),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  useEffect(() => {
    let revision = 0,
      active = true;
    const unsubscribe = updates.onChanged((value) => {
      revision++;
      if (active) setState(value);
    });
    void updates
      .snapshot()
      .then((value) => {
        if (active && revision === 0) setState(value);
      })
      .catch(() => {});
    return () => {
      active = false;
      unsubscribe();
    };
  }, [updates]);
  if (!state) return null;
  const label = zh ? "应用更新" : "Application updates";
  const transfer = state.phase === "downloading" || state.phase === "verifying";
  const ready = state.phase === "ready",
    available = !!state.release;
  const status = {
    idle: zh ? "尚未检查更新" : "Updates have not been checked",
    checking: zh ? "正在检查新版本…" : "Checking for updates…",
    current: zh ? "暂未发现新版本" : "You are up to date",
    available: zh ? "发现新版本" : "A new version is available",
    downloading: zh ? "正在下载更新" : "Downloading update",
    verifying: zh ? "正在校验安装包…" : "Verifying installer…",
    ready: zh ? "更新已就绪" : "Update is ready",
    installing: zh ? "正在准备重启安装…" : "Preparing to restart and install…",
    error: zh ? "更新未完成" : "Update did not complete",
  }[state.phase];
  const perform = async (
    operation: "check" | "download" | "install" | "cancel",
  ) => {
    setError("");
    setPending(true);
    try {
      await updates[operation]();
      if (operation === "download") setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };
  const notes = zh
    ? state.release?.notes.zhCN
    : state.release?.notes.en || state.release?.notes.zhCN;
  return (
    <>
      <Tooltip
        content={`${label} · ${status}${transfer ? ` ${state.progress}%` : ""}`}
        side="right"
      >
        <button
          type="button"
          className={`app-update-entry${available ? " app-update-active" : ""}`}
          aria-label={label}
          onClick={() => setOpen(true)}
        >
          <Download size={18} />
          {available && !transfer && <span className="app-update-dot" />}
          {transfer && (
            <span
              className="app-update-entry-progress"
              aria-label={`${state.progress}%`}
            >
              {state.progress}%
            </span>
          )}
        </button>
      </Tooltip>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        size="wide"
        title={label}
        icon={<Download size={21} />}
        description={`${state.currentVersion}${state.release ? ` → ${state.release.version}` : ""}`}
        footerStart={
          <span className="app-update-status" role="status">
            {status}
          </span>
        }
        footer={
          <>
            <Button variant="quiet" onClick={() => setOpen(false)}>
              {zh ? "稍后" : "Later"}
            </Button>
            {transfer ? (
              <Button
                variant="quiet"
                disabled={pending}
                onClick={() => void perform("cancel")}
              >
                {zh ? "取消下载" : "Cancel download"}
              </Button>
            ) : (
              <Button
                variant="quiet"
                disabled={
                  pending ||
                  state.phase === "checking" ||
                  state.phase === "installing"
                }
                onClick={() => void perform("check")}
              >
                <RefreshCw size={14} />
                {zh ? "检查更新" : "Check for updates"}
              </Button>
            )}
            {ready ? (
              <Button
                variant="primary"
                disabled={
                  pending || !state.canInstall || !!state.warnings.length
                }
                onClick={() => void perform("install")}
              >
                {zh ? "重启并安装" : "Restart and install"}
              </Button>
            ) : (
              available &&
              !transfer &&
              state.phase !== "installing" && (
                <Button
                  variant="primary"
                  disabled={
                    pending ||
                    state.phase === "checking" ||
                    !!state.warnings.length
                  }
                  onClick={() => void perform("download")}
                >
                  {zh ? "下载更新" : "Download update"}
                </Button>
              )
            )}
          </>
        }
      >
        {!state.automatic && (
          <p className="app-update-hint">
            {zh
              ? "开发版不会后台自动更新。"
              : "Automatic checks are disabled in development."}
          </p>
        )}
        {state.warnings.length > 0 && (
          <DialogNotice tone="warning">
            {zh
              ? "这些插件与新版本不兼容，请先处理后再更新："
              : "Resolve these incompatible plugins before updating:"}
            <ul>
              {state.warnings.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </DialogNotice>
        )}
        {(error || state.error) && (
          <DialogNotice tone="error">{error || state.error}</DialogNotice>
        )}
        {ready && !state.canInstall && (
          <DialogNotice>
            {zh
              ? "当前为开发版或便携版，请使用安装包完成升级。"
              : "Use the installer to update a development or portable copy."}
          </DialogNotice>
        )}
        {(transfer || ready) && (
          <div className="app-update-transfer" aria-live="polite">
            <progress
              aria-label={zh ? "更新下载进度" : "Update download progress"}
              max={100}
              value={state.progress}
            />
            <span>
              {state.progress}% · {(state.received / 1048576).toFixed(1)} /{" "}
              {(state.total / 1048576).toFixed(1)} MiB
            </span>
          </div>
        )}
        {notes ? (
          <section className="app-update-notes">
            <h3>{zh ? "发布说明" : "Release notes"}</h3>
            <div>
              <Suspense fallback={null}>
                <MarkdownView
                  components={{
                    img: () => null,
                    a: ({ children }) => <span>{children}</span>,
                  }}
                >
                  {notes}
                </MarkdownView>
              </Suspense>
            </div>
          </section>
        ) : (
          <p className="app-update-hint">{status}</p>
        )}
      </Dialog>
    </>
  );
}

export default AppUpdateEntry;
