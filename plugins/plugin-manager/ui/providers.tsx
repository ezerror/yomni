import { useTranslation } from "react-i18next";
import { DefaultProviderSettings } from "./DefaultProviderSettings";
export default function ProviderSettings() {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  return <DefaultProviderSettings zh={zh} />;
}
