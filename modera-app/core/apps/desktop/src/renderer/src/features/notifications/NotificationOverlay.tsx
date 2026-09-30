import { useCallback, useEffect, useState } from "react";
import {
  NotificationBanner,
  NotificationCard,
  NotificationStack,
  UiProvider,
  Tooltip,
} from "@modera/ui";
import { CheckCheck, Settings, X, BellOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  NotificationRecord,
  NotificationsDesktopApi,
} from "@modera/contracts";
import {
  readThemePreferences,
  resolvedThemeMode,
  themeAppearance,
  themeAccent,
  THEME_CHANGE_EVENT,
} from "../../app/theme";
import "./notifications.css";

export function NotificationOverlay() {
  const [state, setState] =
    useState<Awaited<ReturnType<NotificationsDesktopApi["overlay"]>>>();
  const [filter, setFilter] = useState("all");
  const [expanded, setExpanded] = useState(false);
  const [all, setAll] = useState(false);
  const [error, setError] = useState("");
  const [theme, setTheme] = useState(() =>
    resolvedThemeMode(readThemePreferences().mode),
  );
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const refresh = useCallback(() => {
    void window.modera.notifications
      .overlay()
      .then(setState)
      .catch((error) => setError(String(error)));
  }, []);
  const dismiss = useCallback(() => {
    void window.modera.notifications.dismiss();
  }, []);
  const perform = (operation: () => Promise<void>) => {
    setError("");
    void operation().catch((error) => setError(String(error)));
  };
  useEffect(() => {
    document.documentElement.classList.add("notification-overlay-document");
    refresh();
    const changed = window.modera.notifications.onChanged(refresh);
    const overlay = window.modera.notifications.onOverlay(refresh);
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    const storage = () =>
      setTheme(resolvedThemeMode(readThemePreferences().mode));
    window.addEventListener("keydown", key);
    window.addEventListener("storage", storage);
    window.addEventListener(THEME_CHANGE_EVENT, storage);
    const media = matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", storage);
    return () => {
      changed();
      overlay();
      window.removeEventListener("keydown", key);
      window.removeEventListener("storage", storage);
      window.removeEventListener(THEME_CHANGE_EVENT, storage);
      media.removeEventListener("change", storage);
    };
  }, [refresh, dismiss]);
  useEffect(() => {
    if (state?.mode !== "banner") return;
    const element = document.querySelector(".mu-notification-banner");
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const height = Math.max(
        80,
        Math.min(400, Math.ceil(element.getBoundingClientRect().height) + 20),
      );
      void window.modera.notifications
        .fitBanner(height)
        .catch((error) => setError(String(error)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [state?.mode, state?.item?.id]);
  if (!state) return null;
  const card = (item: NotificationRecord) => (
    <NotificationCard
      key={item.id}
      title={item.title}
      description={item.body}
      level={item.level}
      unread={!item.read}
      pending={item.pending}
      pendingLabel={text("待处理", "Pending")}
      meta={`${item.sourceLabel}${item.projectId ? ` · ${item.projectLabel ?? item.projectId.slice(0, 8)}` : ""} · ${new Date(item.createdAt).toLocaleString(i18n.language, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`}
      actions={
        <>
          {item.target && (
            <button
              onClick={() =>
                perform(() =>
                  window.modera.notifications.change(item.id, "open"),
                )
              }
            >
              {item.pending ? text("前往处理", "Review") : text("查看", "View")}
            </button>
          )}
          {!item.read && (
            <button
              onClick={() =>
                perform(() =>
                  window.modera.notifications.change(item.id, "read"),
                )
              }
            >
              {text("标为已读", "Mark read")}
            </button>
          )}
          {!item.pending && state.mode === "center" && (
            <button
              onClick={() =>
                perform(() =>
                  window.modera.notifications.change(item.id, "remove"),
                )
              }
            >
              {text("删除", "Delete")}
            </button>
          )}
        </>
      }
      onClose={state.mode === "banner" ? dismiss : undefined}
      closeLabel={text("关闭提醒", "Dismiss")}
    />
  );
  const items = [...state.snapshot.items]
    .filter((item) =>
      filter === "pending"
        ? item.pending
        : filter === "unread"
          ? !item.read
          : true,
    )
    .sort(
      (a, b) =>
        Number(b.pending) - Number(a.pending) ||
        b.createdAt.localeCompare(a.createdAt),
    );
  return (
    <UiProvider
      theme={theme}
      appearance={themeAppearance(readThemePreferences())}
      accent={themeAccent(readThemePreferences())}
      locale={zh ? "zh-CN" : "en"}
      className="notification-overlay-ui"
    >
      {state.mode === "banner" ? (
        state.item && (
          <NotificationBanner
            key={state.item.id}
            persistent={state.item.pending}
            onDismiss={dismiss}
          >
            {card(state.item)}
            {state.queued > 0 && (
              <button
                className="notification-queued"
                onClick={() =>
                  perform(() => window.modera.notifications.center(true))
                }
              >
                {text(
                  `还有 ${state.queued} 条消息 · 查看全部`,
                  `${state.queued} more · View all`,
                )}
              </button>
            )}
            {error && <p role="alert">{error}</p>}
          </NotificationBanner>
        )
      ) : (
        <section
          className="notification-center"
          aria-label={text("消息中心", "Notification center")}
        >
          <header>
            <strong>{text("消息", "Notifications")}</strong>
            <div>
              <Tooltip content={text("全部已读", "Mark all read")}>
                <button
                  aria-label={text("全部已读", "Mark all read")}
                  onClick={() =>
                    perform(() => window.modera.notifications.readAll())
                  }
                >
                  <CheckCheck size={17} />
                </button>
              </Tooltip>
              <Tooltip content={text("消息设置", "Notification settings")}>
                <button
                  aria-label={text("消息设置", "Notification settings")}
                  onClick={() =>
                    perform(() => window.modera.notifications.settings())
                  }
                >
                  <Settings size={17} />
                </button>
              </Tooltip>
              <Tooltip content={text("关闭", "Close")}>
                <button aria-label={text("关闭", "Close")} onClick={dismiss}>
                  <X size={17} />
                </button>
              </Tooltip>
            </div>
          </header>
          <nav>
            {[
              ["all", text("全部", "All")],
              ["pending", text("待处理", "Pending")],
              ["unread", text("未读", "Unread")],
            ].map(([value, label]) => (
              <button
                key={value}
                aria-pressed={filter === value}
                onClick={() => {
                  setFilter(value!);
                  setExpanded(true);
                }}
              >
                {label}
              </button>
            ))}
          </nav>
          {error && <p role="alert">{error}</p>}
          <div className="notification-center-list">
            {items.length ? (
              <NotificationStack
                count={items.length}
                expanded={expanded || all}
                onExpandedChange={setExpanded}
                expandLabel={text("展开消息", "Expand")}
                collapseLabel={text("收起消息", "Collapse")}
              >
                {(all ? items : items.slice(0, 3)).map(card)}
              </NotificationStack>
            ) : (
              <p className="notification-empty">
                <BellOff size={24} />
                {text("暂时没有消息", "All caught up")}
              </p>
            )}
          </div>
          <footer>
            <button
              onClick={() => {
                setAll(!all);
                setExpanded(true);
              }}
            >
              {all ? text("最近消息", "Recent") : text("查看全部", "View all")}
            </button>
            <button
              onClick={() =>
                perform(() => window.modera.notifications.clearRead())
              }
            >
              {text("清除已读", "Clear read")}
            </button>
          </footer>
        </section>
      )}
    </UiProvider>
  );
}
