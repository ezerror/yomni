import { useEffect, useState } from "react";
import { yomni } from "@yomni/plugin-sdk";
import { mountPlugin, useSettings } from "@yomni/plugin-sdk/react";
import { Button, DialogNotice, Input, Switch, UiProvider } from "@yomni/ui";
import {
  FieldRow,
  Form,
  FormItem,
  SettingsPage,
  SettingsPanel,
  SettingsDisclosure,
} from "@yomni/ui/settings";
import "@yomni/ui/styles.css";
import "./style.css";

interface Status {
  installed: boolean;
  paused: boolean;
  managedInstallAvailable: boolean;
  requiredVersion: string;
  path?: string;
  error?: string;
  connections: number;
  active: { operation: string; startedAt: number } | null;
  history: { operation: string; at: number; status: string }[];
}
function Settings() {
  const s = useSettings({ autoSave: true });
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState("");
  const [installing, setInstalling] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [feedback, setFeedback] = useState("");
  const t = (zh: string, en: string) => (s.zh ? zh : en);
  const refresh = async () =>
    setStatus(await yomni.command.execute<Status>("yomni.computer-use.status", {}));
  useEffect(() => {
    let alive = true,
      pending = false;
    const update = async () => {
      if (pending) return;
      pending = true;
      try {
        const next = await yomni.command.execute<Status>(
          "yomni.computer-use.status",
          {},
        );
        if (alive) setStatus(next);
      } catch (cause) {
        if (alive) setError(String(cause));
      } finally {
        pending = false;
      }
    };
    void yomni.ready().catch(() => {});
    void update();
    const timer = setInterval(() => void update(), 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  const change = (key: string, value: string | boolean | number) =>
    s.setValues((old) => ({ ...old, [key]: value }));
  const control = async (operation: "stop" | "resume") => {
    setStopping(true);
    setError("");
    try {
      await yomni.command.execute("yomni.computer-use." + operation, {});
      await refresh();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setStopping(false);
    }
  };
  const install = async () => {
    setInstalling(true);
    setError("");
    setFeedback(t("正在下载并校验驱动…", "Downloading and verifying driver…"));
    try {
      const result = await yomni.command.execute<{ path: string }>(
        "yomni.computer-use.install",
        {},
      );
      change("driverPath", result.path);
      setFeedback(
        t(
          "驱动已安装。开始任务时会连接并检查版本。",
          "Driver installed. The next task connects and checks its version.",
        ),
      );
      await refresh();
    } catch (cause) {
      setError(String(cause));
      setFeedback("");
    } finally {
      setInstalling(false);
    }
  };
  return (
    <UiProvider
      theme={s.snapshot?.theme?.mode ?? "system"}
      locale={s.zh ? "zh-CN" : "en"}
      className="computer-settings yomni-settings-codex"
    >
      <SettingsPage
        title={t("电脑操控", "Computer Use")}
        description={t(
          "让助手读取与操作原生应用窗口。网页任务优先使用浏览器插件。",
          "Let the assistant inspect and operate native app windows. Prefer the browser plugin for web tasks.",
        )}
      >
        <SettingsPanel title={t("连接与控制", "Connection and control")}>
          <div className="computer-status" role="status" aria-live="polite">
            <strong>
              {status?.paused
                ? t("已停止", "Stopped")
                : status?.active
                  ? t("正在操作", "Working")
                  : status?.installed
                    ? t("驱动已就绪", "Driver found")
                    : t("尚未配置驱动", "Driver not configured")}
            </strong>
            <span>
              {status?.active?.operation ||
                (status?.connections
                  ? t(
                      `${status.connections} 个会话已连接`,
                      `${status.connections} connected sessions`,
                    )
                  : t(
                      "任务开始时连接；空闲后自动释放",
                      "Connects on demand; releases idle sessions",
                    ))}
            </span>
            <Button
              data-tone={status?.paused ? undefined : "warning"}
              variant="outline"
              disabled={stopping}
              onClick={() => void control(status?.paused ? "resume" : "stop")}
            >
              {status?.paused
                ? t("恢复使用", "Resume")
                : t("停止所有操作", "Stop all operations")}
            </Button>
          </div>
          <Form>
            <FormItem
              variant="inline"
              label={t("桌面驱动", "Desktop driver")}
              description={t(
                "Cua Driver 0.38.0。Windows 安装包经校验后保存在插件目录。",
                "Cua Driver 0.38.0. Windows downloads are verified and stored in plugin storage.",
              )}
            >
              <Button
                variant="outline"
                disabled={installing || !status?.managedInstallAvailable}
                onClick={() => void install()}
              >
                {installing
                  ? t("正在安装…", "Installing…")
                  : t("安装驱动", "Install driver")}
              </Button>
            </FormItem>
            <FormItem
              variant="stacked"
              label={t("驱动路径", "Driver path")}
              description={t(
                "留空检测已有驱动。macOS / Linux 请先按官方文档安装，macOS 需要授予辅助功能与屏幕录制权限。",
                "Leave empty to detect an installed driver. On macOS/Linux follow the official installation guide; macOS needs Accessibility and Screen Recording permissions.",
              )}
            >
              <FieldRow>
                <Input
                  label={t("驱动程序路径", "Driver executable path")}
                  hideLabel
                  value={String(s.values.driverPath ?? "")}
                  onChange={(value) => change("driverPath", value)}
                />
                <Button
                  variant="outline"
                  disabled={s.busy}
                  onClick={() =>
                    void s.run(async () => {
                      const path = await yomni.settings.pickFile();
                      if (path) change("driverPath", path);
                    })
                  }
                >
                  {t("浏览", "Browse")}
                </Button>
              </FieldRow>
            </FormItem>
          </Form>
          <SettingsDisclosure
            title={t("驱动详情与帮助", "Driver details and help")}
          >
            <p className="computer-help">
              <a
                href="https://cua.ai/docs/cua-driver"
                target="_blank"
                rel="noreferrer"
              >
                {t(
                  "驱动安装与系统权限说明",
                  "Driver installation and system permissions",
                )}
              </a>
            </p>
            {status?.path && <p className="computer-path">{status.path}</p>}
          </SettingsDisclosure>
          {feedback && <p role="status">{feedback}</p>}
        </SettingsPanel>
        <SettingsPanel title={t("操作范围", "Access scope")}>
          <Form>
            {[
              [
                "allowForeground",
                t("允许前台输入", "Allow foreground input"),
                t(
                  "后台操作不支持时，可临时切换前台并使用系统键盘鼠标。",
                  "Allows explicit foreground fallback when background input is unavailable.",
                ),
              ],
              [
                "allowDesktop",
                t("允许全桌面访问", "Allow full desktop access"),
                t(
                  "允许读取整个桌面；桌面输入还需开启前台输入。默认仅操作指定窗口。",
                  "Allows full desktop capture. Desktop input also requires foreground access. Default access is to exact windows.",
                ),
              ],
              [
                "allowClipboard",
                t("允许剪贴板访问", "Allow clipboard access"),
                t(
                  "允许读取和替换系统剪贴板内容。",
                  "Allows reading and replacing the system clipboard.",
                ),
              ],
            ].map(([key, title, description]) => (
              <FormItem
                key={key}
                variant="inline"
                label={title}
                description={description}
              >
                <Switch
                  label={title!}
                  checked={s.values[key!] === true}
                  onCheckedChange={(value) => change(key!, value)}
                />
              </FormItem>
            ))}
            <FormItem
              variant="inline"
              label={t("操作超时（秒）", "Operation timeout (seconds)")}
            >
              <Input
                label={t("操作超时（秒）", "Operation timeout (seconds)")}
                hideLabel
                type="number"
                min={5}
                max={120}
                value={Number(s.values.timeoutSeconds ?? 30)}
                onChange={(v) => {
                  if (v && Number.isFinite(Number(v)))
                    change(
                      "timeoutSeconds",
                      Math.max(5, Math.min(120, Number(v))),
                    );
                }}
              />
            </FormItem>
          </Form>
        </SettingsPanel>
        {!!status?.history.length && (
          <SettingsPanel title={t("最近活动", "Recent activity")}>
            <ol className="computer-history">
              {status.history.slice(0, 8).map((entry, index) => (
                <li key={`${entry.at}-${index}`}>
                  <time>{new Date(entry.at).toLocaleTimeString()}</time>
                  <code>{entry.operation}</code>
                  <span>
                    {entry.status === "error"
                      ? t("失败或中断", "Failed or interrupted")
                      : t("已返回结果", "Result returned")}
                  </span>
                </li>
              ))}
            </ol>
            <p className="computer-help">
              {t(
                "仅显示本次运行中的操作名称和时间，不保留截图、输入文本或剪贴板内容。",
                "Shows operation names and times from this runtime only; screenshots, typed text and clipboard contents are not retained here.",
              )}
            </p>
          </SettingsPanel>
        )}
        {(error || status?.error || s.error || s.failed) && (
          <DialogNotice tone="error">
            {error || status?.error || s.error || s.message}
          </DialogNotice>
        )}
      </SettingsPage>
    </UiProvider>
  );
}
mountPlugin(<Settings />);
