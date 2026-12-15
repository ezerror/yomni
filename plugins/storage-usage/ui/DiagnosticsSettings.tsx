import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import type { DiagnosticRange, DiagnosticSummary } from "@yomni/contracts";
import { Button, Select, Switch } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import {
  FormItem,
  SettingsPage,
  SettingsPanel,
  SettingsSurface,
} from "@yomni/ui/settings";
import "./storage-settings.css";

const zh = {
  "Logs and diagnostics": "日志与诊断",
  "Export ZIP": "导出 ZIP",
  "Exporting…": "正在导出…",
  "Diagnostic report": "诊断报告",
  "Time range": "时间范围",
  "Last hour": "最近 1 小时",
  "Last 24 hours": "最近 24 小时",
  "Last 7 days": "最近 7 天",
  "System information": "系统信息",
  Copy: "复制",
  Copied: "已复制",
  "Local logs": "本地日志",
  "Open folder": "打开目录",
  "Clear logs": "清理日志",
  "Clear local logs?": "清理本地日志？",
  Cancel: "取消",
  Clear: "清理",
  "This permanently removes diagnostic logs. Conversations and exported reports are kept.":
    "本地诊断日志将永久删除。会话和已导出的报告会保留。",
  "Detailed logging until restart": "详细日志（重启后关闭）",
  "Includes successful service calls and renderer warnings.":
    "额外记录成功的服务调用和界面警告。",
  "Includes system information and diagnostic events. No chat text or attachments are exported. Nothing is uploaded.":
    "包含系统信息和诊断事件，不导出聊天正文和附件，不自动上传。",
  "Report saved": "诊断包已保存",
  "Logs cleared": "日志已清理",
  Retry: "重试",
  "Could not complete the operation. Check available space and folder access, then retry.":
    "操作未完成，请检查磁盘空间和目录权限后重试。",
  "Some events could not be recorded. Check available space and folder access.":
    "部分事件未能记录，请检查磁盘空间和目录权限。",
  "Log storage": "日志占用",
  "{{used}} of {{limit}} MB · {{days}} days":
    "{{used}} / {{limit}} MB · 保留 {{days}} 天",
};
type Props = {
  api: { command: { execute(id: string, input: unknown): Promise<unknown> } };
};
export function DiagnosticsSettings({ api }: Props) {
  const { diagnostics } = useApplicationServices();
  const platform = useApplicationPlatform();
  const { t, i18n } = useTranslation("yomni-diagnostics");
  if (!i18n.hasResourceBundle("zh", "yomni-diagnostics"))
    i18n.addResourceBundle("zh", "yomni-diagnostics", zh);
  const [summary, setSummary] = useState<DiagnosticSummary>();
  const [hours, setHours] = useState<DiagnosticRange>(24);
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let alive = true;
    void diagnostics.summary().then(
      (value) => {
        if (alive) setSummary(value);
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [diagnostics]);
  const system = summary
    ? ["Yomni", summary.version, summary.platform, summary.arch].join(" · ")
    : "";
  async function perform(name: string, action: () => Promise<string | void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(name);
    setFailed(false);
    try {
      const text = await action();
      if (text)
        void api.command
          .execute("yomni.toast.show", { level: "success", text })
          .catch(() => {});
      setSummary(await diagnostics.summary());
    } catch {
      setFailed(true);
    } finally {
      lock.current = false;
      setBusy("");
    }
  }
  const row = {
    className: "storage-settings-row",
    variant: "inline",
    controlWidth: "long",
  } as const;
  return (
    <SettingsSurface locale={i18n.language.startsWith("zh") ? "zh-CN" : "en"}>
      <SettingsPage
        title={t("Logs and diagnostics")}
        actions={
          <Button
            size="small"
            disabled={!!busy || !summary}
            onClick={() =>
              void perform("export", async () => {
                if ((await diagnostics.export(hours)).saved)
                  return t("Report saved");
              })
            }
          >
            {t(busy === "export" ? "Exporting…" : "Export ZIP")}
          </Button>
        }
      >
        <div className="storage-settings">
          {failed && (
            <DialogNotice tone="error">
              {t(
                "Could not complete the operation. Check available space and folder access, then retry.",
              )}
              <Button
                size="small"
                variant="ghost"
                onClick={() => void perform("retry", async () => {})}
              >
                {t("Retry")}
              </Button>
            </DialogNotice>
          )}
          {!!summary?.dropped && (
            <DialogNotice tone="error">
              {t(
                "Some events could not be recorded. Check available space and folder access.",
              )}
            </DialogNotice>
          )}
          <SettingsPanel title={t("Diagnostic report")} variant="preferences">
            <FormItem
              {...row}
              label={t("Time range")}
              help={t(
                "Includes system information and diagnostic events. No chat text or attachments are exported. Nothing is uploaded.",
              )}
            >
              <div className="storage-settings-actions">
                <Select
                  width="compact"
                  label={t("Time range")}
                  value={String(hours)}
                  disabled={!!busy}
                  onValueChange={(value) =>
                    setHours(Number(value) as DiagnosticRange)
                  }
                  options={[
                    { value: "1", label: t("Last hour") },
                    { value: "24", label: t("Last 24 hours") },
                    { value: "168", label: t("Last 7 days") },
                  ]}
                />
              </div>
            </FormItem>
            <FormItem
              {...row}
              label={t("System information")}
              description={system}
            >
              <div className="storage-settings-actions">
                <Button
                  variant="secondary"
                  size="small"
                  disabled={!!busy || !summary}
                  onClick={() =>
                    void perform("copy", async () => {
                      await platform.clipboard.writeText(system);
                      return t("Copied");
                    })
                  }
                >
                  {t("Copy")}
                </Button>
              </div>
            </FormItem>
          </SettingsPanel>
          <SettingsPanel title={t("Local logs")} variant="preferences">
            <FormItem
              {...row}
              label={t("Detailed logging until restart")}
              help={t(
                "Includes successful service calls and renderer warnings.",
              )}
            >
              <div className="storage-settings-actions">
                <Switch
                  label={t("Detailed logging until restart")}
                  checked={!!summary?.verbose}
                  disabled={!!busy || !summary}
                  onCheckedChange={(enabled) =>
                    void perform("verbose", () =>
                      diagnostics.setVerbose(enabled),
                    )
                  }
                />
              </div>
            </FormItem>
            <FormItem
              {...row}
              label={t("Log storage")}
              description={
                summary
                  ? t("{{used}} of {{limit}} MB · {{days}} days", {
                      used: (summary.bytes / 1048576).toFixed(2),
                      limit: summary.maxBytes / 1048576,
                      days: summary.days,
                    })
                  : ""
              }
            >
              <div className="storage-settings-actions">
                <Button
                  size="small"
                  variant="secondary"
                  disabled={!!busy || !summary}
                  onClick={() => void perform("open", () => diagnostics.open())}
                >
                  {t("Open folder")}
                </Button>
                <Button
                  size="small"
                  variant="secondary"
                  disabled={!!busy || !summary?.files}
                  onClick={() => setConfirm(true)}
                >
                  {t("Clear logs")}
                </Button>
              </div>
            </FormItem>
          </SettingsPanel>
        </div>
        <Dialog
          open={confirm}
          onOpenChange={setConfirm}
          title={t("Clear local logs?")}
          size="compact"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirm(false)}>
                {t("Cancel")}
              </Button>
              <Button
                onClick={() => {
                  setConfirm(false);
                  void perform("clear", async () => {
                    await diagnostics.clear();
                    return t("Logs cleared");
                  });
                }}
              >
                {t("Clear")}
              </Button>
            </>
          }
        >
          <p>
            {t(
              "This permanently removes diagnostic logs. Conversations and exported reports are kept.",
            )}
          </p>
        </Dialog>
      </SettingsPage>
    </SettingsSurface>
  );
}
