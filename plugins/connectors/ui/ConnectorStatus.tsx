import type { ConnectorInstance, McpServerStatus } from "@yomni/contracts";
import { useTranslation } from "react-i18next";

export function ConnectorStatus({
  instance,
  zh,
}: {
  instance: ConnectorInstance | McpServerStatus;
  zh: boolean;
}) {
  const { t } = useTranslation();
  const state = ["error", "unavailable", "connecting"].includes(instance.state)
    ? instance.state
    : !instance.enabled
      ? "disabled"
      : instance.onDemand
        ? "on-demand"
        : instance.state;
  const labels: Record<string, string> = {
    connected: zh ? "已连接" : "Connected",
    disconnected: zh ? "未连接" : "Disconnected",
    disabled: zh ? "未启用" : "Disabled",
    connecting: zh ? "连接中" : "Connecting",
    error: zh ? "连接异常" : "Connection error",
    unavailable: zh ? "来源不可用" : "Source unavailable",
    "on-demand": t("mcp.onDemand"),
  };
  return (
    <span className={`connector-status connector-status-${state}`}>
      <span aria-hidden="true" />
      {labels[state]}
    </span>
  );
}
