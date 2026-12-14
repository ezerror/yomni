import { Tabs, TabsList, TabsTrigger } from "@yomni/ui";
import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { resolveLocale } from "@yomni/contracts";
import {
  WORK_POWER_POLICIES,
  type WorkPowerPolicy,
} from "@yomni/contracts/platform-window";
import { Select, Switch } from "@yomni/ui/primitives";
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
import { InputSettings } from "./InputSettings";
import { useWorkPower } from "./use-work-power";
const languages = [
  { value: "en", label: "English" },
  { value: "zh-CN", label: "简体中文" },
];

function WorkPowerSettings() {
  const { state, configure, saving, failed, text } = useWorkPower();
  if (!state) return null;
  return (
    <SettingsPanel title={text("heading")}>
      <Form>
        <FormItem variant="inline" label={text("label")}>
          <Select
            label={text("label")}
            width="compact"
            value={state.policy}
            disabled={saving}
            options={WORK_POWER_POLICIES.map((value) => ({
              value,
              label: text(value),
            }))}
            onValueChange={(policy) =>
              void configure({ policy: policy as WorkPowerPolicy })
            }
          />
        </FormItem>
        {state.policy === "agent" && (
          <FormItem variant="inline" label={text("acOnly")}>
            <Switch
              label={text("acOnly")}
              checked={state.agentOnAcOnly}
              disabled={saving}
              onCheckedChange={(agentOnAcOnly) =>
                void configure({ agentOnAcOnly })
              }
            />
          </FormItem>
        )}
        {failed && <p role="alert">{text("error")}</p>}
      </Form>
    </SettingsPanel>
  );
}

export function GeneralSettings({
  top,
  children,
}: {
  top?: ReactNode;
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const presentation = useSettingsPresentation();
  return (
    <SettingsPage title={t("settings.general")}>
      {top}
      <SettingsPanel title={zh ? "界面" : "Interface"}>
        <Form>
          <FormItem
            variant="inline"
            label={zh ? "设置打开方式" : "Open settings as"}
          >
            <Tabs
              variant="quiet"
              className="atlas-segment"
              value={presentation}
              onValueChange={(v) =>
                saveSettingsPresentation(v as SettingsPresentation)
              }
            >
              <TabsList aria-label={zh ? "设置打开方式" : "Open settings as"}>
                <TabsTrigger value="page">{zh ? "页面" : "Page"}</TabsTrigger>
                <TabsTrigger value="modal">
                  {zh ? "弹窗" : "Dialog"}
                </TabsTrigger>
              </TabsList>
            </Tabs>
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
          <InputSettings zh={zh} />
        </Form>
      </SettingsPanel>
      <WorkPowerSettings />
      {children}
    </SettingsPage>
  );
}
