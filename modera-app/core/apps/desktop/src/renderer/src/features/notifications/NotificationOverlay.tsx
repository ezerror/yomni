import { useCallback, useEffect, useRef, useState } from "react";
import {
  NotificationBanner,
  NotificationCard,
  NotificationStack,
  NotificationForm,
  UiProvider,
  Tooltip,
} from "@modera/ui";
import { CheckCheck, Settings, X, BellOff } from "@modera/ui/icons";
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
  const [filter, setFilter] = useState("pending");
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const [theme, setTheme] = useState(() =>
    resolvedThemeMode(readThemePreferences().mode),
  );
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const refreshVersion = useRef(0);
  const refresh = useCallback(() => {
    const version = ++refreshVersion.current;
    void window.modera.notifications
      .overlay()
      .then((next) => {
        if (version === refreshVersion.current) setState(next);
      })
      .catch((error) => {
        if (version === refreshVersion.current) setError(String(error));
      });
  }, []);
  const dismiss = useCallback((id?: string) => {
    void window.modera.notifications.dismiss(id);
  }, []);
  const perform = (operation: () => Promise<void>) => {
    setError("");
    void operation().catch((error) => setError(String(error)));
  };
  useEffect(() => {
    setExpanded(false);
    if (state?.mode === "center") setFilter("pending");
  }, [state?.mode]);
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
      refreshVersion.current++;
      changed();
      overlay();
      window.removeEventListener("keydown", key);
      window.removeEventListener("storage", storage);
      window.removeEventListener(THEME_CHANGE_EVENT, storage);
      media.removeEventListener("change", storage);
    };
  }, [refresh, dismiss]);
  useEffect(() => {
    if (state?.mode === "center" || !state) return;
    const element = document.querySelector(
      state.mode === "banner"
        ? ".notification-banner-list"
        : ".notification-preview",
    );
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const height = Math.max(
        80,
        Math.min(
          state.mode === "preview" ? 570 : 400,
          Math.ceil(element.getBoundingClientRect().height) + 20,
        ),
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
      status={
        item.pending
          ? undefined
          : item.resolvedAt
            ? "processed"
            : item.read
              ? "read"
              : undefined
      }
      statusLabel={
        !item.pending && item.resolvedAt
          ? text("已处理", "Handled")
          : text("已阅", "Read")
      }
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
      onClose={state.mode === "banner" ? () => dismiss(item.id) : undefined}
      closeLabel={text("关闭提醒", "Dismiss")}
    >
      {item.pending && item.interaction && (
        <NotificationForm
          key={item.id}
          {...item.interaction}
          optionsLabel={text("选择答案", "Choose an option")}
          busyLabel={text("处理中…", "Working…")}
          onAction={(actionId, values) =>
            window.modera.notifications.action(item.id, actionId, values)
          }
        />
      )}
    </NotificationCard>
  );
  const sorted = [...state.snapshot.items].sort(
    (a, b) =>
      Number(b.pending) - Number(a.pending) ||
      b.createdAt.localeCompare(a.createdAt),
  );
  const needsAttention = (item: NotificationRecord) =>
    item.pending || (!item.read && !item.resolvedAt);
  const attention = sorted.filter(needsAttention);
  const items = sorted.filter((item) =>
    filter === "pending"
      ? needsAttention(item)
      : filter === "unread"
        ? !item.read
        : true,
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
        <div className="notification-banner-list">
          {state.banners.map((item) => (
            <NotificationBanner
              key={item.id}
              persistent={item.pending}
              onDismiss={() => dismiss(item.id)}
            >
              {card(item)}
            </NotificationBanner>
          ))}
          {error && <p role="alert">{error}</p>}
        </div>
      ) : state.mode === "preview" ? (
        <section
          className="notification-preview"
          aria-label={text("消息预览", "Notification preview")}
          onPointerEnter={() => {
            void window.modera.notifications.preview(true);
          }}
          onPointerLeave={() => {
            void window.modera.notifications.preview(false);
          }}
        >
          {attention.length ? (
            <NotificationStack
              count={attention.length}
              expanded={expanded}
              onExpandedChange={setExpanded}
              hoverExpand
              onViewAll={() => {
                setFilter("pending");
                perform(() => window.modera.notifications.center(true));
              }}
              expandLabel={text("消息", "Notifications")}
              collapseLabel={text("查看待处理", "View pending")}
            >
              {attention.slice(0, 3).map((item) => (
                <NotificationCard
                  key={item.id}
                  title={item.title}
                  description={item.body}
                  level={item.level}
                  unread={!item.read}
                  pending={item.pending}
                  meta={item.sourceLabel}
                />
              ))}
            </NotificationStack>
          ) : (
            <p className="notification-empty">
              {text("暂时没有消息", "All caught up")}
            </p>
          )}
        </section>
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
                <button
                  aria-label={text("关闭", "Close")}
                  onClick={() => dismiss()}
                >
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
              items.map(card)
            ) : (
              <p className="notification-empty">
                <BellOff size={24} />
                {text("暂时没有消息", "All caught up")}
              </p>
            )}
          </div>
          <footer>
            <span>
              {text(`${items.length} 条消息`, `${items.length} notifications`)}
            </span>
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
