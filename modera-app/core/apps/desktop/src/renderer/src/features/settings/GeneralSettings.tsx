import { preferenceKey } from "../../app/preference-storage";
import { ToolApprovalSettings } from "./ToolApprovalSettings";
import { useTranslation } from "react-i18next";
import { Select } from "@modera/ui";
import {
  Form,
  FormItem,
  SettingsColumns,
  SettingsPage,
  SettingsPanel,
} from "@modera/ui/settings";

export function GeneralSettings(): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const languages = [
    { value: "zh-CN", label: "简体中文" },
    { value: "en", label: "English" },
  ];
  return (
    <SettingsPage
      title={t("settings.general")}
      description={t("settings.generalDescription")}
    >
      <SettingsColumns columns={2}>
        <SettingsPanel
          title={
            i18n.language.startsWith("zh")
              ? "界面与语言"
              : "Interface and language"
          }
          description={
            i18n.language.startsWith("zh")
              ? "适用于所有工作区。"
              : "Applies to every workspace."
          }
        >
          <Form>
            <FormItem
              variant="inline"
              label={t("settings.language")}
              description={
                i18n.language.startsWith("zh")
                  ? "菜单、按钮和提示信息使用的语言"
                  : "Language used by menus, controls, and messages."
              }
            >
              <Select
                label={t("settings.language")}
                width="compact"
                value={i18n.language.startsWith("en") ? "en" : "zh-CN"}
                options={languages}
                onValueChange={(value) => {
                  localStorage.setItem(preferenceKey("locale"), value);
                  void i18n.changeLanguage(value);
                }}
              />
            </FormItem>
          </Form>
        </SettingsPanel>
        <SettingsPanel
          title={
            i18n.language.startsWith("zh") ? "操作确认" : "Action approvals"
          }
          description={
            i18n.language.startsWith("zh")
              ? "管理已记住的工具授权。"
              : "Manage remembered tool approvals."
          }
        >
          <ToolApprovalSettings />
        </SettingsPanel>
      </SettingsColumns>
    </SettingsPage>
  );
}
