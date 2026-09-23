import { preferenceKey } from "../../app/preference-storage";
import { ToolApprovalSettings } from "./ToolApprovalSettings";
import { useTranslation } from "react-i18next";
import { Languages } from "lucide-react";
import { SettingsSelect } from "./SettingsSelect";

export function GeneralSettings(): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const languages = [
    { value: "zh-CN", label: "简体中文" },
    { value: "en", label: "English" },
  ];
  return (
    <div className="general-settings">
      <h1>{t("settings.general")}</h1>
      <p className="settings-description">{t("settings.generalDescription")}</p>
      <section className="settings-card general-preference-card">
        <div className="general-setting-icon">
          <Languages size={18} />
        </div>
        <label className="preference-row">
          <span>
            <strong>{t("settings.language")}</strong>
            <small>
              {i18n.language.startsWith("zh")
                ? "选择菜单、按钮和提示信息使用的语言"
                : "Choose the language used by menus, controls and messages"}
            </small>
          </span>
          <SettingsSelect
            ariaLabel={t("settings.language")}
            width="small"
            value={i18n.language.startsWith("en") ? "en" : "zh-CN"}
            options={languages}
            onChange={(value) => {
              localStorage.setItem(preferenceKey("locale"), value);
              void i18n.changeLanguage(value);
            }}
          />
        </label>
        <ToolApprovalSettings />
      </section>
    </div>
  );
}
