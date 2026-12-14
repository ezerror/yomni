import { NotificationPreview } from "@yomni/ui/settings";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useState } from "react";
import { Button, Select, Switch } from "@yomni/ui/primitives";
import {
  Form,
  FormItem,
  SettingsPage,
  SettingsPanel,
  SettingsSurface,
} from "@yomni/ui/settings";
import { Play } from "@yomni/ui/icons";
import { Tooltip } from "@yomni/ui/tooltip";
import { useTranslation } from "react-i18next";
import { useNotifications } from "./useNotifications";

export function NotificationSettings() {
  const services = useApplicationServices();
  const { snapshot, error } = useNotifications();
  const [preview, replay] = useState(0);
  const [example, setExample] = useState(0);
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
  const events = [
    [
      "result",
      text("任务完成", "Task completed"),
      text(
        "设计稿已整理到项目文件夹",
        "Design files are ready in your project folder",
      ),
    ],
    [
      "approval",
      text("需要批准", "Approval needed"),
      text("有一项操作正在等待批准", "An action needs approval"),
    ],
    [
      "question",
      text("需要回复", "Reply needed"),
      text("有一个问题正在等待你答复", "A question is waiting for your reply"),
    ],
    [
      "message",
      text("其他消息", "Other messages"),
      text("消息中心收到一条新消息", "A new message arrived in your inbox"),
    ],
  ] as const;
  const muted = preferences.mutedKinds ?? [];
  const until = preferences.quietUntil;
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
          title={events[example]![1]}
          message={events[example]![2]}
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
            {preferences.doNotDisturb && (
              <FormItem variant="inline" label={text("结束时间", "Resume")}>
                <Select
                  width="compact"
                  label={text("结束时间", "Resume")}
                  value={until ? "current" : "manual"}
                  options={[
                    ...(until
                      ? [
                          {
                            value: "current",
                            label: new Date(until).toLocaleString(
                              i18n.language,
                              {
                                month: "numeric",
                                day: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                              },
                            ),
                          },
                        ]
                      : []),
                    { value: "hour", label: text("1 小时后", "In 1 hour") },
                    {
                      value: "morning",
                      label: text("明天 08:00", "Tomorrow at 08:00"),
                    },
                    { value: "manual", label: text("手动结束", "Manually") },
                  ]}
                  onValueChange={(value) => {
                    if (value === "current") return;
                    const tomorrow = new Date();
                    tomorrow.setDate(tomorrow.getDate() + 1);
                    tomorrow.setHours(8, 0, 0, 0);
                    save({
                      ...preferences,
                      quietUntil:
                        value === "hour"
                          ? Date.now() + 3600000
                          : value === "morning"
                            ? tomorrow.getTime()
                            : undefined,
                    });
                  }}
                />
              </FormItem>
            )}
          </Form>
        </SettingsPanel>
        <SettingsPanel title={text("通知事件", "Notification events")}>
          <Form>
            {events.map(([kind, label], i) => {
              const action =
                text("预览提醒 · ", "Preview notification · ") + label;
              return (
                <FormItem key={kind} variant="inline" label={label}>
                  <Tooltip content={action}>
                    <Button
                      aria-label={action}
                      variant="quiet"
                      onClick={(e) => {
                        setExample(i);
                        replay((n) => n + 1);
                        e.currentTarget
                          .closest(".yomni-settings-page")
                          ?.querySelector(".atlas-notice")
                          ?.scrollIntoView({ block: "nearest" });
                      }}
                    >
                      <Play size={14} />
                    </Button>
                  </Tooltip>
                  <Switch
                    label={label}
                    checked={!muted.includes(kind)}
                    onCheckedChange={(enabled) =>
                      save({
                        ...preferences,
                        mutedKinds: enabled
                          ? muted.filter((k) => k !== kind)
                          : [...muted, kind],
                      })
                    }
                  />
                </FormItem>
              );
            })}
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
