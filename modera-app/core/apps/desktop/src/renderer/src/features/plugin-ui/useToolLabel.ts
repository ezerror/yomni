import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@modera/contracts";
import { usePluginUi } from "./PluginUiProvider";
export function useToolLabel() {
  const { tools, toolsReady } = usePluginUi();
  const { i18n } = useTranslation();
  return (id: string, fallback: string) => {
    const tool = tools.find((item) => item.id === id.replace(/-/g, "_"));
    return tool
      ? localizeMetadata(tool, i18n.language).title
      : toolsReady
        ? fallback
        : "…";
  };
}
