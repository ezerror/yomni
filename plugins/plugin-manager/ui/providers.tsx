import { useTranslation } from "react-i18next";
import { SettingsPage } from "@anypal/ui/settings";
import { DefaultProviderSettings } from "./DefaultProviderSettings";
export default function ProviderSettings() {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  return (
    <SettingsPage title={zh ? "默认提供者" : "Default providers"}>
      <DefaultProviderSettings zh={zh} />
    </SettingsPage>
  );
}
