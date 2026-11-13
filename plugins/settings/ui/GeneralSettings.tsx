import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { resolveLocale } from "@yomni/contracts";
import { Select } from "@yomni/ui/primitives";
import {
  Form,
  FormItem,
  SettingsPage,
  SettingsPanel,
} from "@yomni/ui/settings";
import { preferenceKey } from "@yomni/ui-runtime/preference-storage";
import {
  saveSettingsPresentation,
  useSettingsPresentation,
  type SettingsPresentation,
} from "./settings-presentation";
const languages = [
  { value: "en", label: "English" },
  { value: "zh-CN", label: "简体中文" },
];
export function GeneralSettings({ children }: { children?: ReactNode }) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const presentation = useSettingsPresentation();
  return (
    <SettingsPage title={t("settings.general")}>
      <SettingsPanel title={zh ? "界面与语言" : "Interface and language"}>
        <Form>
          <FormItem
            variant="inline"
            label={zh ? "设置打开方式" : "Open settings as"}
          >
            <Select
              label={zh ? "设置打开方式" : "Open settings as"}
              width="compact"
              value={presentation}
              options={[
                { value: "page", label: zh ? "页面" : "Page" },
                { value: "modal", label: zh ? "弹窗" : "Dialog" },
              ]}
              onValueChange={(value) =>
                saveSettingsPresentation(value as SettingsPresentation)
              }
            />
          </FormItem>
          <FormItem variant="inline" label={t("settings.language")}>
            <Select
              label={t("settings.language")}
              width="compact"
              value={resolveLocale(
                i18n.language,
                languages.map((item) => item.value),
              )}
              options={languages}
              onValueChange={(value) => {
                localStorage.setItem(preferenceKey("locale"), value);
                void i18n.changeLanguage(value);
              }}
            />
          </FormItem>
        </Form>
      </SettingsPanel>
      {children}
    </SettingsPage>
  );
}
