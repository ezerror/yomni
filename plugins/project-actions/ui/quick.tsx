import React, { useEffect, useState, useRef } from "react";
import { mountPlugin, usePluginSnapshot } from "@yomni/plugin-sdk/react";
import { yomni } from "@yomni/plugin-sdk";
import { IconButton, Textarea, UiProvider } from "@yomni/ui";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  Check,
  ExternalLink,
  ArrowUpRight,
  Plus,
  BookOpen,
  ListChecks,
} from "@yomni/ui/icons";
import type { PluginSurfaceTheme } from "@yomni/contracts";
import "@yomni/ui/styles.css";
import "./quick-panel.css";

interface State {
  kind: "clips" | "checklist";
  items: { id: string; text: string; done: boolean }[];
  windowAvailable?: boolean;
  locale: string;
  theme?: PluginSurfaceTheme;
}
type Message = Partial<State> & { error?: boolean; saved?: boolean };
const win = (
  window as Window & {
    yomniDesktop?: {
      onData: (fn: (data: Message) => void) => () => void;
      send: (message: unknown) => void;
    };
  }
).yomniDesktop;

function QuickPanel() {
  const { snapshot, error } = usePluginSnapshot();
  const [view, setView] = useState<State>();
  useEffect(() => {
    if (!snapshot?.view.data) return;
    setView({
      ...(snapshot.view.data as State),
      theme: snapshot.theme,
      locale: snapshot.locale,
    });
  }, [snapshot]);
  const appearance = JSON.stringify(snapshot?.theme ?? null);
  useEffect(() => {
    if (snapshot?.theme)
      void yomni.action("appearance", appearance).catch(() => {});
  }, [appearance, snapshot?.locale]);
  if (error)
    return (
      <p role="alert">
        {snapshot?.locale.startsWith("zh")
          ? "请重新打开面板"
          : "Reopen the panel to retry"}
      </p>
    );
  if (!view) return null;
  return (
    <Quick
      view={view}
      submit={async (action, value) => {
        const result = await yomni.action(action, value);
        setView((old) => ({ ...old!, ...(result.view.data as State) }));
      }}
    />
  );
}
function Detached() {
  const [view, setView] = useState<State>();
  const pending = useRef<
    { resolve: () => void; reject: () => void } | undefined
  >(undefined);
  useEffect(() => {
    const off = win!.onData(({ error, saved, ...data }) => {
      if (error || saved) {
        if (error) pending.current?.reject();
        else pending.current?.resolve();
        pending.current = undefined;
      }
      if (data.items || data.theme)
        setView((old) => ({ ...old, ...data }) as State);
    });
    win!.send({ action: "ready" });
    return off;
  }, []);
  if (!view?.items || !view.locale) return null;
  return (
    <Quick
      view={view}
      submit={(action, value) =>
        new Promise<void>((resolve, reject) => {
          pending.current = { resolve, reject };
          win!.send({ action, value });
        })
      }
    />
  );
}

function Quick({
  view,
  submit,
}: {
  view: State;
  submit: (action: string, value: string) => Promise<void>;
}) {
  const { items, kind, theme, locale } = view;
  const [staged, setStaged] = useState("");
  useEffect(() => {
    if (!staged) return;
    const timer = setTimeout(() => setStaged(""), 1800);
    return () => clearTimeout(timer);
  }, [staged]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState(false);
  const clips = kind === "clips";
  const t = (en: string, cn: string) => (locale.startsWith("zh") ? cn : en);
  const title = clips ? t("Clippings", "摘录簿") : t("Checklist", "核对清单");
  const open = t("Open in a separate window", "在独立窗口中打开");
  const input = clips
    ? t("Add a clipping", "添加摘录")
    : t("Add a task", "添加待办");
  const Icon = clips ? BookOpen : ListChecks;
  async function act(action: string, value: string) {
    if (busy || !value.trim()) return;
    setBusy(true);
    fail(false);
    try {
      await submit(action, value);
      if (action === "add") setDraft("");
      if (action === "stage") setStaged(value);
    } catch {
      fail(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <UiProvider
      theme={theme?.mode ?? "system"}
      accent={theme?.accent}
      density="compact"
      locale={locale.startsWith("zh") ? "zh-CN" : "en"}
      style={Object.fromEntries(
        Object.entries(theme?.colors ?? {}).map(([k, v]) => [
          "--yomni-" + k,
          v,
        ]),
      )}
    >
      <main className="quick-panel yomni-workspace-reveal">
        <header>
          <Icon size={16} />
          <strong>{title}</strong>
          <small>
            {clips
              ? items.length
              : items.filter((item) => item.done).length + " / " + items.length}
          </small>
          {!win && view.windowAvailable && (
            <Tooltip content={open}>
              <IconButton
                aria-label={open}
                disabled={busy}
                variant="ghost"
                onClick={() =>
                  void act("popout", JSON.stringify(theme ?? null))
                }
              >
                <ExternalLink size={15} />
              </IconButton>
            </Tooltip>
          )}
        </header>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void act("add", draft);
          }}
        >
          <Textarea
            label={input}
            hideLabel
            rows={clips ? 3 : 1}
            value={draft}
            readOnly={busy}
            placeholder={input}
            aria-label={input}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                void act("add", draft);
              }
            }}
          />
          <Tooltip content={input}>
            <IconButton
              type="submit"
              aria-label={input}
              disabled={busy || !draft.trim()}
              variant="ghost"
            >
              <Plus size={15} />
            </IconButton>
          </Tooltip>
        </form>
        {failure && (
          <p role="alert">
            {t(
              "Reopen the conversation and check plugin permissions",
              "请重新打开原会话并检查插件权限",
            )}
          </p>
        )}
        {items.map((item) => (
          <article key={item.id} data-done={item.done}>
            {!clips && (
              <IconButton
                role="checkbox"
                aria-checked={item.done}
                aria-label={item.text}
                variant="ghost"
                disabled={busy}
                onClick={() => void act("toggle", item.id)}
              >
                {item.done ? <Check size={14} /> : <span />}
              </IconButton>
            )}
            <span>{item.text}</span>
            <Tooltip
              content={
                staged === item.id
                  ? t("Added to draft", "已加入草稿")
                  : t("Add to original draft", "加入原会话草稿")
              }
            >
              <IconButton
                className="quick-stage"
                variant="ghost"
                aria-label={t("Add to original draft", "加入原会话草稿")}
                disabled={busy}
                onClick={() => void act("stage", item.id)}
              >
                {staged === item.id ? (
                  <Check size={14} />
                ) : (
                  <ArrowUpRight size={14} />
                )}
              </IconButton>
            </Tooltip>
          </article>
        ))}
      </main>
    </UiProvider>
  );
}
mountPlugin(win ? <Detached /> : <QuickPanel />);
