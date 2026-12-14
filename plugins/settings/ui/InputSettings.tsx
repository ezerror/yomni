import { useState } from "react";
import { Button, Select, Switch } from "@yomni/ui/primitives";
import { Dialog } from "@yomni/ui/dialog";
import { Keyboard, MessageCircle, ChevronRight } from "@yomni/ui/icons";
import { Form, FormItem, SettingsPanel } from "@yomni/ui/settings";
import {
  defaultInputPreferences,
  keyChord,
  saveInputPreferences,
  useInputPreferences,
  validWindowBinding,
  windowBindings,
  type WindowBinding,
} from "@yomni/ui-runtime/preference-storage";

export function InputSettings({ zh }: { zh: boolean }) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [view, setView] = useState<"keys" | "input" | null>(null);
  const [edit, setEdit] = useState<WindowBinding | null>(null);
  const [error, setError] = useState("");
  const prefs = useInputPreferences();
  const titles = {
    keys: t("Keyboard shortcuts", "快捷键"),
    input: t("Conversation & input", "会话与输入"),
  };
  const labels = {
    newChat: t("New chat", "新对话"),
    palette: t("Search", "搜索"),
    sidebar: t("Sidebar", "侧边栏"),
    settings: t("Settings", "设置"),
  };
  const flags = {
    tools: t("Show tool calls", "显示工具调用"),
    drafts: t("Keep unsent drafts after restart", "保留未发送草稿"),
    follow: t("Follow incoming replies", "自动跟随回复"),
    collapse: t("Collapse reasoning by default", "自动折叠思考过程"),
    voice: t("Show voice input", "显示语音输入"),
  };
  const toggle = (name: keyof typeof flags) => (
    <FormItem variant="inline" label={flags[name]}>
      <Switch
        label={flags[name]}
        checked={prefs[name]}
        onCheckedChange={(v) => saveInputPreferences({ [name]: v })}
      />
    </FormItem>
  );
  const send = t("Send shortcut", "发送快捷键");
  const cancel = () => {
    setEdit(null);
    setError("");
  };
  const sendSelect = (
    <Select
      label={send}
      width="compact"
      value={prefs.send}
      options={[
        { label: "Enter", value: "Enter" },
        { label: "Ctrl + Enter", value: "Ctrl+Enter" },
      ]}
      onValueChange={(send) => saveInputPreferences({ send })}
    />
  );
  return (
    <>
      {(["keys", "input"] as const).map((name) => (
        <button
          key={name}
          className="atlas-preference-link"
          type="button"
          onClick={() => setView(name)}
        >
          {name === "keys" ? (
            <Keyboard size={15} />
          ) : (
            <MessageCircle size={15} />
          )}
          {titles[name]}
          <ChevronRight size={14} />
        </button>
      ))}
      <Dialog
        title={view ? titles[view] : ""}
        open={!!view}
        className="atlas-input-dialog"
        onEscapeKeyDown={(event) => {
          if (edit) {
            event.preventDefault();
            cancel();
          }
        }}
        onOpenChange={(open) => {
          if (!open) {
            setView(null);
            cancel();
          }
        }}
      >
        {view === "keys" ? (
          <>
            <Form>
              {windowBindings.map((name) => (
                <FormItem key={name} variant="inline" label={labels[name]}>
                  <Button
                    variant="outline"
                    aria-label={labels[name]}
                    onClick={() => {
                      setError("");
                      setEdit(name);
                    }}
                    onBlur={cancel}
                    onKeyDown={(event) => {
                      if (edit !== name || event.key === "Tab") return;
                      event.stopPropagation();
                      event.preventDefault();
                      if (event.key === "Escape") {
                        cancel();
                        return;
                      }
                      if (
                        event.repeat ||
                        event.nativeEvent.isComposing ||
                        ["Control", "Meta", "Shift", "Alt"].includes(event.key)
                      )
                        return;
                      const chord = keyChord(event);
                      if (!validWindowBinding(chord))
                        return setError(
                          t(
                            "Use Ctrl with a letter or number. System and editing shortcuts are reserved.",
                            "请使用 Ctrl 加字母或数字，避开系统和编辑快捷键。",
                          ),
                        );
                      const owner = windowBindings.find(
                        (other) => other !== name && prefs[other] === chord,
                      );
                      if (owner)
                        return setError(
                          t("Already used by ", "已用于") + labels[owner],
                        );
                      saveInputPreferences({ [name]: chord });
                      cancel();
                    }}
                  >
                    {edit === name
                      ? t("Press keys…", "按下组合键…")
                      : prefs[name].split("+").join(" + ")}
                  </Button>
                </FormItem>
              ))}
              <FormItem variant="inline" label={t("Send message", "发送消息")}>
                {sendSelect}
              </FormItem>
              <FormItem variant="inline" label={t("New line", "换行")}>
                <kbd>Shift + Enter</kbd>
              </FormItem>
              <FormItem
                variant="inline"
                label={t("Stop generation", "停止生成")}
              >
                <kbd>Esc</kbd>
              </FormItem>
            </Form>
            {error && <div role="alert">{error}</div>}
            <Button
              variant="quiet"
              onClick={() => {
                const { newChat, palette, sidebar, settings, send } =
                  defaultInputPreferences;
                saveInputPreferences({
                  newChat,
                  palette,
                  sidebar,
                  settings,
                  send,
                });
              }}
            >
              {t("Restore defaults", "恢复默认")}
            </Button>
          </>
        ) : (
          <>
            <SettingsPanel title={t("Conversation", "会话")}>
              <Form>
                {toggle("follow")}
                {toggle("tools")}
                {toggle("collapse")}
              </Form>
            </SettingsPanel>
            <SettingsPanel title={t("Input", "输入框")}>
              <Form>
                <FormItem variant="inline" label={send}>
                  {sendSelect}
                </FormItem>
                {toggle("drafts")}
                {toggle("voice")}
              </Form>
            </SettingsPanel>
          </>
        )}
      </Dialog>
    </>
  );
}
