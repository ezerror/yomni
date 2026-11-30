import {
  useApplicationServices,
  observeServiceEvents,
} from "@yomni/plugin-sdk/application-clients";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import {
  FormItem,
  SettingsPage,
  SettingsPanel,
  SettingsSurface,
} from "@yomni/ui/settings";
import { StorageBar } from "@yomni/ui/storage-bar";
import type {
  StorageConfigureBlockedReason,
  StorageSnapshot,
  StorageArea,
} from "@yomni/contracts/storage-usage";
import "./storage-settings.css";

const translations = {
  Storage: "存储",
  "This device": "此设备",
  Refresh: "刷新",
  "Refreshing…": "正在刷新…",
  "Measuring storage…": "正在统计存储空间…",
  Directories: "目录",
  "Cached files": "缓存文件",
  Open: "打开",
  "Change…": "更改…",
  Reset: "重置",
  "Clear…": "清理…",
  "Clear files?": "清理文件？",
  "Change directory?": "更改目录？",
  Cancel: "取消",
  Continue: "继续",
  Clear: "清理",
  "Could not measure storage. Refresh to retry.":
    "无法统计存储空间，请刷新重试。",
  "Could not complete this operation. Wait for active tasks to finish, check the directory and available space, then retry.":
    "无法完成此操作。请等待正在进行的任务结束，检查目录和可用空间后重试。",
  "Archive or remove the Git worktrees in the application data directory, then try again.":
    "请先归档或移除应用资料目录内的 Git 工作树，然后重试。",
  "Choose an empty directory outside the current application data directory.":
    "请选择当前应用资料目录之外的空目录。",
  "Yomni uses {{size}}": "Yomni 已占用 {{size}}",
  "Storage usage by category": "存储空间分类占用",
  Chats: "聊天",
  Attachments: "附件",
  Plugins: "插件",
  Workspaces: "工作区",
  Worktrees: "工作树",
  "App data": "应用数据",
  Cache: "缓存",
  Logs: "日志",
  Other: "其他",
};
const categoryNames = {
  chats: "Chats",
  attachments: "Attachments",
  plugins: "Plugins",
  workspaces: "Workspaces",
  worktrees: "Worktrees",
  electron: "App data",
  cache: "Cache",
  logs: "Logs",
  other: "Other",
};
const colors = {
  chats: "#e7b83b",
  attachments: "#cc8b54",
  plugins: "#a283cd",
  workspaces: "#6195be",
  worktrees: "#43b77b",
  electron: "#6ba7a0",
  cache: "#d18f8b",
  logs: "#9a9fb2",
  other: "#85878b",
};
export function formatBytes(value: number, locale: string) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let amount = value,
    index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: index && amount < 10 ? 1 : 0 }).format(amount)} ${units[index]}`;
}
type Decision = {
  area: StorageArea;
  operation: "clear" | "configure";
  reset?: boolean;
};
export function StorageSettings() {
  const { storage } = useApplicationServices();
  const { t, i18n } = useTranslation("yomni-storage");
  if (!i18n.hasResourceBundle("zh", "yomni-storage"))
    i18n.addResourceBundle("zh", "yomni-storage", translations);
  const locale = i18n.language;
  const localized = (source: string, locales?: Record<string, string>) =>
    locales?.[locale] ?? locales?.[locale.split("-")[0]!] ?? source;
  const [snapshot, setSnapshot] = useState<StorageSnapshot>();
  const [areas, setAreas] = useState<StorageArea[]>([]);
  const [failed, setFailed] = useState(false),
    [operationFailure, setOperationFailure] = useState<
      StorageConfigureBlockedReason | "failed"
    >();
  const [busy, setBusy] = useState(false),
    [decision, setDecision] = useState<Decision>();
  const lock = useRef(false);
  const loadAreas = () => storage.areas().then(setAreas);
  useEffect(() => {
    let alive = true;
    const unsubscribe = observeServiceEvents(
      (signal) => storage.withScope({ signal }).changes(),
      (next) => {
        if (alive) setSnapshot(next);
      },
    );
    void Promise.all([storage.read(), storage.areas()])
      .then(([next, locations]) => {
        if (alive) {
          setSnapshot((current) => current ?? next);
          setAreas(locations);
        }
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  const perform = async (action: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setOperationFailure(undefined);
    try {
      const result = await action();
      if (
        result &&
        typeof result === "object" &&
        "blockedReason" in result &&
        result.blockedReason === "registered-worktrees"
      ) {
        setOperationFailure(result.blockedReason);
        return;
      }
      await loadAreas();
      await storage.refresh();
    } catch (error) {
      console.warn("Storage operation failed", error);
      setOperationFailure("failed");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const refresh = () =>
    perform(async () => {
      setFailed(false);
      await loadAreas();
      setSnapshot(await storage.refresh());
    });
  const confirm = () => {
    const value = decision;
    setDecision(undefined);
    if (value)
      void perform(() =>
        value.operation === "clear"
          ? storage.clear(value.area.id)
          : storage.configure(value.area.id, value.reset),
      );
  };
  return (
    <SettingsSurface locale={locale.startsWith("zh") ? "zh-CN" : "en"}>
      <SettingsPage title={t("Storage")}>
        <div className="storage-settings">
          <SettingsPanel
            title={t("This device")}
            variant="preferences"
            actions={
              <Button
                size="small"
                variant="secondary"
                disabled={busy}
                onClick={refresh}
              >
                {t(busy ? "Refreshing…" : "Refresh")}
              </Button>
            }
          >
            <strong className="storage-settings-total">
              {snapshot?.usage
                ? t("Yomni uses {{size}}", {
                    size: formatBytes(snapshot.usage.totalBytes, locale),
                  })
                : t("Measuring storage…")}
            </strong>
            {(failed || snapshot?.status === "error") && (
              <DialogNotice tone="error">
                {t("Could not measure storage. Refresh to retry.")}
              </DialogNotice>
            )}
            {snapshot?.usage && (
              <StorageBar
                label={t("Storage usage by category")}
                segments={snapshot.usage.categories.map(
                  ({ category, bytes }) => ({
                    id: category,
                    label: t(categoryNames[category]),
                    value: bytes,
                    formattedValue: formatBytes(bytes, locale),
                    color: colors[category],
                  }),
                )}
              />
            )}
          </SettingsPanel>
          {operationFailure && (
            <DialogNotice tone="error">
              {t(
                operationFailure === "registered-worktrees"
                  ? "Archive or remove the Git worktrees in the application data directory, then try again."
                  : "Could not complete this operation. Wait for active tasks to finish, check the directory and available space, then retry.",
              )}
            </DialogNotice>
          )}
          {(["directory", "cache"] as const).map((kind) => (
            <SettingsPanel
              key={kind}
              title={t(kind === "directory" ? "Directories" : "Cached files")}
              variant="preferences"
            >
              {areas
                .filter((area) => area.kind === kind)
                .map((area) => (
                  <FormItem
                    className="storage-settings-row"
                    key={area.id}
                    variant="inline"
                    controlWidth="long"
                    label={localized(area.title, area.locales)}
                    description={
                      kind === "directory"
                        ? area.path
                        : formatBytes(area.bytes ?? 0, locale)
                    }
                  >
                    <div className="storage-settings-actions">
                      <Button
                        size="small"
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          void perform(() => storage.open(area.id))
                        }
                      >
                        {t("Open")}
                      </Button>
                      {area.configurable && (
                        <>
                          <Button
                            size="small"
                            variant="secondary"
                            disabled={busy}
                            onClick={() =>
                              setDecision({ area, operation: "configure" })
                            }
                          >
                            {t("Change…")}
                          </Button>
                          <Button
                            size="small"
                            variant="ghost"
                            disabled={busy}
                            onClick={() =>
                              setDecision({
                                area,
                                operation: "configure",
                                reset: true,
                              })
                            }
                          >
                            {t("Reset")}
                          </Button>
                        </>
                      )}
                      {area.clearable && (
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            setDecision({ area, operation: "clear" })
                          }
                        >
                          {t("Clear…")}
                        </Button>
                      )}
                    </div>
                  </FormItem>
                ))}
            </SettingsPanel>
          ))}
        </div>
        <Dialog
          open={!!decision}
          onOpenChange={(open) => {
            if (!open) setDecision(undefined);
          }}
          title={t(
            decision?.operation === "clear"
              ? "Clear files?"
              : "Change directory?",
          )}
          size="compact"
          footer={
            <>
              <Button variant="ghost" onClick={() => setDecision(undefined)}>
                {t("Cancel")}
              </Button>
              <Button onClick={confirm}>
                {t(decision?.operation === "clear" ? "Clear" : "Continue")}
              </Button>
            </>
          }
        >
          <p>
            {decision &&
              localized(
                decision.area.consequence ?? "",
                decision.area.consequenceLocales,
              )}
          </p>
          {decision?.area.restart && (
            <p>
              {t(
                "Choose an empty directory outside the current application data directory.",
              )}
            </p>
          )}
        </Dialog>
      </SettingsPage>
    </SettingsSurface>
  );
}
