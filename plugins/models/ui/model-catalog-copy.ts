import { useTranslation } from "react-i18next";

const en = {
  api: "API",
  account: "Accounts",
  subscription: "CLI subscriptions",
  cli: "CLI",
  local: "Local services",
  engine: "Execution engine",
  configure: "Connection settings",
  chat: "Chat models",
  spec: "All sizes",
  large: "1M or more",
  small: "Under 1M",
  only: "Enabled",
  models: "Models",
  search: "Search models",
  enabled: "Enabled models only",
  add: "Add model",
  refresh: "Refresh models",
  noMatches: "No matching providers",
  clearSearch: "Clear search",
  missing: "This connection is no longer available.",
  showProviders: "View providers",
};

const zh: Record<keyof typeof en, string> = {
  api: "API",
  account: "账户",
  subscription: "CLI 订阅",
  cli: "CLI",
  local: "本地服务",
  engine: "执行引擎",
  configure: "连接设置",
  chat: "对话模型",
  spec: "全部规格",
  large: "1M 及以上",
  small: "1M 以下",
  only: "仅已启用",
  models: "模型",
  search: "搜索模型",
  enabled: "仅看已启用模型",
  add: "添加模型",
  refresh: "刷新模型",
  noMatches: "没有匹配的供应商",
  clearSearch: "清除搜索",
  missing: "此连接已不可用。",
  showProviders: "查看供应商",
};

export function useModelCatalogCopy() {
  const { t, i18n } = useTranslation("core");
  const labels = i18n.language.startsWith("zh") ? zh : en;
  return (key: keyof typeof en) =>
    t(`modelCatalog.${key}`, { defaultValue: labels[key] });
}
