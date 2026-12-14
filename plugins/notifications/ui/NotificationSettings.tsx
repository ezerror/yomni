import { NotificationPreview } from "@yomni/ui/settings";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useState } from "react";
import { Button, Switch } from "@yomni/ui/primitives";
import {
  Form,
  FormItem,
  SettingsPage,
  SettingsPanel,
  SettingsSurface,
} from "@yomni/ui/settings";
import { useTranslation } from "react-i18next";
import { useNotifications } from "./useNotifications";

export function NotificationSettings() {
  const services = useApplicationServices();
  const { snapshot, error } = useNotifications();
  const [preview, replay] = useState(0);
  const [saveError, setSaveError] = useState("");
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  if (!snapshot) return error ? <p role="alert">{error}</p> : null;
  const preferences = snapshot.preferences;
  const save = (next: typeof preferences) => {
    setSaveError("");
    void services.notifications
      .preferences(next)
      .catch(() =>
        setSaveError(
          text(
            "无法保存通知设置，请重试。",
            "Could not save notification settings. Try again.",
          ),
        ),
      );
  };
  const sources = [
    ...new Map(
      snapshot.items.map((item) => [
        item.source,
        zh && item.sourceLabel === "User Interaction"
          ? "用户交互"
          : item.sourceLabel,
      ]),
    ).entries(),
  ];
  return (
    <SettingsSurface locale={zh ? "zh-CN" : "en"}>
      <SettingsPage
        title={text("通知", "Notifications")}
        actions={
          <Button variant="outline" onClick={() => replay((n) => n + 1)}>
            {text("预览提醒", "Preview notification")}
          </Button>
        }
      >
        <NotificationPreview
          key={preview}
          title={text("任务完成", "Task completed")}
          message={text(
            "设计稿已整理到项目文件夹",
            "Design files are ready in your project folder",
          )}
        />
        {(error || saveError) && <p role="alert">{error || saveError}</p>}
        <SettingsPanel title={text("提醒方式", "Delivery")}>
          <Form>
            <FormItem
              variant="inline"
              label={text("系统通知", "Desktop notifications")}
              help={text(
                "Yomni 在后台时通过系统提醒。",
                "Notify through the operating system while Yomni is in the background.",
              )}
            >
              <Switch
                label={text("系统通知", "Desktop notifications")}
                checked={preferences.desktop}
                onCheckedChange={(desktop) => save({ ...preferences, desktop })}
              />
            </FormItem>
            <FormItem variant="inline" label={text("通知声音", "Sound")}>
              <Switch
                label={text("通知声音", "Sound")}
                checked={preferences.sound}
                onCheckedChange={(sound) => save({ ...preferences, sound })}
              />
            </FormItem>
            <FormItem
              variant="inline"
              label={text("免打扰", "Do not disturb")}
              help={text(
                "停止弹出提醒，不影响待处理事项和消息记录。",
                "Suppress banners and desktop reminders; keep pending items and history.",
              )}
            >
              <Switch
                label={text("免打扰", "Do not disturb")}
                checked={preferences.doNotDisturb}
                onCheckedChange={(doNotDisturb) =>
                  save({ ...preferences, doNotDisturb })
                }
              />
            </FormItem>
          </Form>
        </SettingsPanel>
        {sources.length > 0 && (
          <SettingsPanel
            title={text("消息来源", "Sources")}
            help={text(
              "关闭某个来源的弹出提醒，仍可在消息中心查看。",
              "Mute a source without losing its messages.",
            )}
          >
            <Form>
              {sources.map(([id, label]) => (
                <FormItem key={id} variant="inline" label={label}>
                  <Switch
                    label={label}
                    checked={!preferences.mutedSources.includes(id)}
                    onCheckedChange={(enabled) =>
                      save({
                        ...preferences,
                        mutedSources: enabled
                          ? preferences.mutedSources.filter(
                              (source) => source !== id,
                            )
                          : [...preferences.mutedSources, id],
                      })
                    }
                  />
                </FormItem>
              ))}
            </Form>
          </SettingsPanel>
        )}
      </SettingsPage>
    </SettingsSurface>
  );
}
