import { useTranslation } from "react-i18next";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { localizeMetadata, resolveLocale } from "@yomni/contracts";
import {
  WORK_POWER_MODES,
  type WorkPowerMode,
} from "@yomni/contracts/platform-window";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { createFrontendServiceHandle } from "@yomni/plugin-sdk/frontend-services";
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

const workPowerCopy = {
  heading: { title: "Agent work", locales: { zh: { title: "Agent 工作" } } },
  label: {
    title: "Prevent idle sleep while agents work",
    locales: { zh: { title: "Agent 工作时防止系统休眠" } },
  },
  whenPluggedIn: {
    title: "When plugged in",
    locales: { zh: { title: "仅接通电源时" } },
  },
  always: { title: "Always", locales: { zh: { title: "始终" } } },
  never: { title: "Off", locales: { zh: { title: "关闭" } } },
  error: {
    title: "Could not save the sleep setting. Try again.",
    locales: { zh: { title: "无法保存休眠设置，请重试。" } },
  },
};

function WorkPowerSettings() {
  const { i18n } = useTranslation("core");
  const platform = useApplicationPlatform();
  const service = useMemo(
    () => createFrontendServiceHandle(platform.services, "workPower"),
    [platform.services],
  );
  const [mode, setMode] = useState<WorkPowerMode>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void service
      .call("get", {}, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setMode(value as WorkPowerMode);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [service]);
  if (!mode) return null;
  const text = (key: keyof typeof workPowerCopy) =>
    localizeMetadata(workPowerCopy[key], i18n.language).title;
  return (
    <SettingsPanel title={text("heading")}>
      <Form>
        <FormItem variant="inline" label={text("label")}>
          <Select
            label={text("label")}
            width="compact"
            value={mode}
            disabled={saving}
            options={WORK_POWER_MODES.map((value) => ({
              value,
              label: text(value),
            }))}
            onValueChange={(value) => {
              setSaving(true);
              setFailed(false);
              void service
                .call("set", value)
                .then((next) => {
                  setMode(next as WorkPowerMode);
                })
                .catch(() => setFailed(true))
                .finally(() => setSaving(false));
            }}
          />
        </FormItem>
        {failed && <p role="alert">{text("error")}</p>}
      </Form>
    </SettingsPanel>
  );
}

export function GeneralSettings({ children }: { children?: ReactNode }) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const presentation = useSettingsPresentation();
  return (
    <SettingsPage title={t("settings.general")}>
      <SettingsPanel title={zh ? "界面" : "Interface"}>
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
      <WorkPowerSettings />
      {children}
    </SettingsPage>
  );
}
