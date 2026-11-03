import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";
import { useEffect, useRef, useState } from "react";
import { observeServiceEvents } from "@anypal/plugin-sdk/application-clients";
import { useTranslation } from "react-i18next";
import { Button } from "@anypal/ui/primitives";
import { DialogNotice } from "@anypal/ui/dialog";
import { StorageBar } from "@anypal/ui/storage-bar";
import { SettingsPage } from "@anypal/ui/settings";
import type { StorageCategory, StorageSnapshot } from "@anypal/contracts";
import "./storage-settings.css";

const colors: Record<StorageCategory, string> = {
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
const labels: Record<StorageCategory, [string, string]> = {
  chats: ["聊天", "Chats"],
  attachments: ["附件", "Attachments"],
  plugins: ["插件", "Plugins"],
  workspaces: ["工作区", "Workspaces"],
  worktrees: ["工作树", "Worktrees"],
  electron: ["应用数据", "App data"],
  cache: ["缓存", "Cache"],
  logs: ["日志", "Logs"],
  other: ["其他", "Other"],
};
function formatBytes(value: number, locale: string) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let amount = value,
    index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: index && amount < 10 ? 1 : 0 }).format(amount)} ${units[index]}`;
}
export function StorageSettings() {
  const services = useApplicationServices();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [snapshot, setSnapshot] = useState<StorageSnapshot>();
  const [failed, setFailed] = useState(false);
  const version = useRef(0);
  useEffect(() => {
    let alive = true;
    const previous = version.current;
    const unsubscribe = observeServiceEvents(
      (signal) => services.storage.withScope({ signal }).changes(),
      (next) => {
        if (alive) {
          version.current++;
          setSnapshot(next);
          setFailed(false);
        }
      },
    );
    void services.storage
      .read()
      .then((next) => {
        if (alive && version.current === previous) {
          setSnapshot(next);
          setFailed(false);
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
  const refresh = async () => {
    try {
      setFailed(false);
      const previous = version.current;
      const next = await services.storage.refresh();
      if (version.current === previous) setSnapshot(next);
    } catch {
      setFailed(true);
    }
  };
  const usage = snapshot?.usage;
  const updating = !failed && (!snapshot || snapshot.status === "scanning");
  return (
    <SettingsPage title={zh ? "存储空间" : "Storage"}>
      <div className="storage-settings">
        <div className="storage-settings-heading">
          <h2>{zh ? "此设备" : "This device"}</h2>
        </div>
        <div className="storage-settings-total">
          <strong>
            {usage
              ? zh
                ? `PAL 已占用 ${formatBytes(usage.totalBytes, i18n.language)}`
                : `PAL uses ${formatBytes(usage.totalBytes, i18n.language)}`
              : failed || snapshot?.status === "error"
                ? zh
                  ? "存储空间统计失败"
                  : "Storage measurement failed"
                : zh
                  ? "正在统计存储空间"
                  : "Measuring storage"}
          </strong>
          <Button
            size="small"
            variant="secondary"
            disabled={updating}
            onClick={() => void refresh()}
          >
            {updating
              ? zh
                ? "正在更新…"
                : "Updating…"
              : zh
                ? "刷新"
                : "Refresh"}
          </Button>
        </div>
        {(failed || snapshot?.status === "error") && (
          <DialogNotice tone="error">
            {zh
              ? "无法完整统计存储空间，请刷新重试。"
              : "Could not finish measuring storage. Refresh to try again."}
          </DialogNotice>
        )}
        {usage && (
          <StorageBar
            label={zh ? "存储空间分类占用" : "Storage usage by category"}
            segments={usage.categories.map(({ category, bytes }) => ({
              id: category,
              label: labels[category][zh ? 0 : 1],
              value: bytes,
              formattedValue: formatBytes(bytes, i18n.language),
              color: colors[category],
            }))}
          />
        )}
      </div>
    </SettingsPage>
  );
}
