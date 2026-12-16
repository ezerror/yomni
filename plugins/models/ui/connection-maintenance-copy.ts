import { useTranslation } from "react-i18next";

const en = {
  CLI_EXECUTABLE_MISSING: "CLI not found. Check the program in Agent Launch, then refresh the saved models.",
  CLI_COMMAND_NOT_RUNNABLE: "This CLI cannot start. Select an executable in Agent Launch, then refresh the saved models.",
  credits: "Available reset credits",
  expires: "Next expires {{date}}",
  cardExpiry: "Expires {{date}}",
  cardGranted: "Received {{date}}",
  noExpiry: "No expiry",
  missingResetDetails: "Details unavailable for {{count}}",
  useCredit: "Use reset credit",
  retryCredit: "Retry reset",
  resetTitle: "Use a reset credit?",
  resetDescription:
    "This uses one reset credit from the signed-in account to reset eligible Codex limits.",
  reset: "Reset complete.",
  "nothing-to-reset": "There were no eligible limits to reset.",
  "no-credit": "This account has no reset credits available.",
  "refresh-required":
    "The account or available credit changed. Review the refreshed details before retrying.",
  retry:
    "The reset could not be confirmed. Retry the reset, or refresh the account to check its status.",
  version: "CLI version",
  checkVersion: "Check for updates",
  latest: "Latest stable {{version}}",
  current: "Up to date",
  "not-installed": "CLI executable not found.",
  unavailable: "Version check unavailable. Try again.",
  upgrade: "Upgrade",
  upgradeTitle: "Upgrade CLI?",
  upgradeDescription: "Use the existing installer to upgrade this CLI to {{version}}.",
  manual: "Update using the original installer.",
  releases: "View releases",
  upgradeFailed:
    "Could not verify the upgrade. Check the installed version and try again.",
};

const zh: typeof en = {
  CLI_EXECUTABLE_MISSING: "找不到 CLI。请在智能体启动设置中检查程序路径，再刷新已保存的模型列表。",
  CLI_COMMAND_NOT_RUNNABLE: "无法运行此 CLI。请在智能体启动设置中选择可执行程序，再刷新已保存的模型列表。",
  credits: "可用重置卡",
  expires: "最早到期于 {{date}}",
  cardExpiry: "到期于 {{date}}",
  cardGranted: "获得于 {{date}}",
  noExpiry: "无到期时间",
  missingResetDetails: "{{count}} 张重置卡的明细暂不可用",
  useCredit: "使用重置卡",
  retryCredit: "重试重置",
  resetTitle: "使用一张重置卡？",
  resetDescription:
    "这将消耗当前登录账号的一张重置卡，重置符合条件的 Codex 额度。",
  reset: "已重置额度。",
  "nothing-to-reset": "当前没有可重置的额度。",
  "no-credit": "该账号没有可用的重置卡。",
  "refresh-required": "账号或可用重置卡已变更，请查看刷新后的信息再操作。",
  retry: "未能确认重置结果。请重试重置，或刷新账号查看状态。",
  version: "CLI 版本",
  checkVersion: "检查更新",
  latest: "最新稳定版 {{version}}",
  current: "已是最新",
  "not-installed": "找不到 CLI 程序。",
  unavailable: "暂时无法检查版本，请重试。",
  upgrade: "升级",
  upgradeTitle: "升级 CLI？",
  upgradeDescription: "通过原安装方式将此 CLI 升级至 {{version}}。",
  manual: "请通过原安装方式更新。",
  releases: "查看发行版",
  upgradeFailed: "未能确认升级结果。请检查已安装版本后重试。",
};

export function useConnectionMaintenanceCopy() {
  const { t, i18n } = useTranslation("core");
  const copy = i18n.language.startsWith("zh") ? zh : en;
  return (key: keyof typeof en, values?: Record<string, string | number>) =>
    t(`connections.maintenance.${key}`, { defaultValue: copy[key], ...values });
}
