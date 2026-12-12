import { useEffect, useState } from "react";
import { yomni } from "@yomni/plugin-sdk";
import { mountPlugin, usePluginSnapshot } from "@yomni/plugin-sdk/react";
import { Button, Select, ToggleRow, UiProvider } from "@yomni/ui";
import "@yomni/ui/styles.css";
import "./snapshot.css";

type WindowEntry = { pid: number; window_id: number; title: string };
type ShortcutState = {
  available: boolean;
  keys: string;
  other: boolean;
  target?: { pid: number; window_id: number; includeText: boolean };
  title?: string;
  status?: string;
};
const key = (window: Pick<WindowEntry, "pid" | "window_id">) =>
  window.pid + "/" + window.window_id;
function WindowSnapshot() {
  const { snapshot } = usePluginSnapshot();
  const zh = snapshot?.locale.startsWith("zh") ?? false;
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [windows, setWindows] = useState<WindowEntry[]>([]);
  const [selected, select] = useState("");
  const [includeText, setIncludeText] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [status, setStatus] = useState("");
  const info = (snapshot?.view.data as { shortcut?: ShortcutState } | undefined)
    ?.shortcut;
  const [shortcut, setShortcut] = useState<ShortcutState>();
  useEffect(() => {
    if (info) setShortcut(info);
  }, [info]);
  const selectedKey = shortcut?.target ? key(shortcut.target) : selected;
  const withText = shortcut?.target?.includeText ?? includeText;
  useEffect(() => {
    let live = true;
    setBusy(true);
    setStatus("");
    void yomni.command
      .execute<WindowEntry[]>("yomni.computer-use.snapshot-windows", {})
      .then((items) => {
        if (!live) return;
        setWindows(items);
        select((current) =>
          items.some((item) => key(item) === current) ? current : "",
        );
        if (!items.length) setStatus("empty");
      })
      .catch(() => {
        if (live) {
          setWindows([]);
          select("");
          setStatus("unavailable");
        }
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [revision]);
  async function capture() {
    const target = windows.find((item) => key(item) === selectedKey);
    if (!target || busy) return;
    setBusy(true);
    setStatus("");
    try {
      const result = await yomni.command.execute<{ status: string }>(
        "yomni.computer-use.snapshot-capture",
        { pid: target.pid, window_id: target.window_id, includeText: withText },
      );
      setStatus(result.status);
    } catch {
      setStatus("failed");
    } finally {
      setBusy(false);
    }
  }
  async function configure(enabled: boolean) {
    const target = windows.find((item) => key(item) === selectedKey);
    if (busy || (enabled && !target)) return;
    setBusy(true);
    setStatus("");
    try {
      const result = await yomni.command.execute<ShortcutState>(
        "yomni.computer-use.snapshot-shortcut",
        {
          enabled,
          ...(enabled && target
            ? {
                pid: target.pid,
                window_id: target.window_id,
                includeText: withText,
              }
            : {}),
        },
      );
      setShortcut(result);
    } catch {
      setStatus("shortcutFailed");
    } finally {
      setBusy(false);
    }
  }
  const messages: Record<string, string> = {
    staged: t("Snapshot added to your draft.", "窗口快照已添加到草稿。"),
    noText: t(
      "Image added. This window provided no accessible text.",
      "截图已添加，此窗口没有提供无障碍文字。",
    ),
    textFailed: t(
      "Image added. Open the conversation to add text.",
      "截图已添加，请打开会话补充文字。",
    ),
    empty: t(
      "Open the window you want to capture, then refresh.",
      "请打开要截图的窗口，然后刷新。",
    ),
    unavailable: t(
      "Open Computer Use settings to install or resume the driver, then refresh.",
      "请在「电脑操控」设置中安装或恢复驱动，然后刷新。",
    ),
    failed: t(
      "Keep the target window and conversation open, then refresh and retry.",
      "请保持目标窗口和会话打开，刷新后重试。",
    ),
    shortcutFailed: t(
      "Could not bind the shortcut. Check permissions and whether another app is using it.",
      "未能绑定快捷键。请检查权限及其他应用是否占用了此组合键。",
    ),
  };
  const feedback = messages[status || shortcut?.status || ""];
  const options = windows.map((item) => ({
    value: key(item),
    label: item.title,
  }));
  if (shortcut?.target && !options.some((item) => item.value === selectedKey)) {
    options.push({
      value: selectedKey,
      label: shortcut.title || t("Window", "窗口"),
    });
  }
  return (
    <UiProvider
      theme={snapshot?.theme?.mode ?? "system"}
      accent={snapshot?.theme?.accent}
      locale={zh ? "zh-CN" : "en"}
      density="compact"
      style={Object.fromEntries(
        Object.entries(snapshot?.theme?.colors ?? {}).map(([name, value]) => [
          "--yomni-" + name,
          value,
        ]),
      )}
    >
      <main className="window-snapshot">
        <Select
          label={t("Window", "窗口")}
          value={selectedKey}
          onValueChange={(value) => {
            select(value);
            setStatus("");
          }}
          disabled={busy || !windows.length || !!shortcut?.target}
          placeholder={t("Choose a window", "选择窗口")}
          options={options}
        />
        <ToggleRow
          checked={withText}
          disabled={busy || !!shortcut?.target}
          onCheckedChange={setIncludeText}
          label={t("Include accessible text", "附加无障碍文字")}
        />
        {shortcut?.available && (
          <ToggleRow
            checked={!!shortcut.target}
            disabled={busy || (!selectedKey && !shortcut.target)}
            onCheckedChange={(on) => void configure(on)}
            label={
              shortcut.other
                ? t(
                    "Move " + shortcut.keys + " to this chat",
                    "将 " + shortcut.keys + " 移至此会话",
                  )
                : t(
                    "Global shortcut · " + shortcut.keys,
                    "全局快捷键 · " + shortcut.keys,
                  )
            }
          />
        )}
        <div className="snapshot-actions">
          <Button
            disabled={busy || !selectedKey}
            onClick={() => void capture()}
          >
            {t("Add to draft", "添加到草稿")}
          </Button>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => refresh((n) => n + 1)}
          >
            {t("Refresh", "刷新")}
          </Button>
        </div>
        {feedback && <p role="status">{feedback}</p>}
      </main>
    </UiProvider>
  );
}
mountPlugin(<WindowSnapshot />);
