import { useCallback, useEffect, useRef, useState } from "react";
import {
  NotificationBanner,
  NotificationCard,
  NotificationStack,
  NotificationForm,
} from "@anypal/ui/notifications";
import { UiProvider } from "@anypal/ui/provider";
import { Tooltip } from "@anypal/ui/tooltip";
import { CheckCheck, Settings, X, BellOff } from "@anypal/ui/icons";
import { Button } from "@anypal/ui";
import {
  notifications,
  readOverlayInput,
  onOverlayInput,
  type NotificationOverlayState,
} from "./client";
import type { NotificationRecord } from "@anypal/contracts";
import "./notifications.css";

export function NotificationOverlay() {
  const [state, setState] = useState<NotificationOverlayState>();
  const [filter, setFilter] = useState("pending");
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const [input, setInput] = useState(readOverlayInput());
  const locale = input?.locale ?? "en";
  const zh = locale.startsWith("zh");
  const theme = input?.theme?.mode ?? "light";
  const text = (cn: string, en: string) => (zh ? cn : en);
  const refreshVersion = useRef(0);
  const refresh = useCallback(() => {
    const version = ++refreshVersion.current;
    void notifications
      .overlay()
      .then((next) => {
        if (version === refreshVersion.current) setState(next);
      })
      .catch((error) => {
        if (version === refreshVersion.current)
          setError(
            text(
              "通知服务暂不可用，请重新打开消息中心后再试。",
              "Notifications are unavailable. Reopen the notification center and try again.",
            ),
          );
      });
  }, []);
  const dismiss = useCallback((id?: string) => {
    void notifications.dismiss(id);
  }, []);
  const perform = (operation: () => Promise<void>) => {
    setError("");
    void operation().catch((error) =>
      setError(
        text(
          "通知服务暂不可用，请重新打开消息中心后再试。",
          "Notifications are unavailable. Reopen the notification center and try again.",
        ),
      ),
    );
  };
  useEffect(() => {
    setExpanded(false);
    if (state?.mode === "center") setFilter("pending");
  }, [state?.mode]);
  useEffect(() => {
    document.documentElement.classList.add("notification-overlay-document");
    refresh();
    const changed = notifications.onChanged(refresh);
    const overlay = notifications.onOverlay(refresh);
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    const stopInput = onOverlayInput(setInput);
    window.addEventListener("keydown", key);
    return () => {
      refreshVersion.current++;
      changed();
      overlay();
      window.removeEventListener("keydown", key);
      stopInput();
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
      void notifications
        .fitBanner(height)
        .catch((error) =>
          setError(
            text(
              "通知服务暂不可用，请重新打开消息中心后再试。",
              "Notifications are unavailable. Reopen the notification center and try again.",
            ),
          ),
        );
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
      meta={`${item.sourceLabel}${item.projectLabel ? ` · ${item.projectLabel}` : ""} · ${new Date(item.createdAt).toLocaleString(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`}
      actions={
        <>
          {item.target && (
            <Button
              onClick={() =>
                perform(() => notifications.change(item.id, "open"))
              }
            >
              {item.pending ? text("前往处理", "Review") : text("查看", "View")}
            </Button>
          )}
          {!item.read && (
            <Button
              onClick={() =>
                perform(() => notifications.change(item.id, "read"))
              }
            >
              {text("标为已读", "Mark read")}
            </Button>
          )}
          {!item.pending && state.mode === "center" && (
            <Button
              onClick={() =>
                perform(() => notifications.change(item.id, "remove"))
              }
            >
              {text("删除", "Delete")}
            </Button>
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
            notifications.action(item.id, actionId, values)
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
      accent={input?.theme?.accent ?? "#ef6624"}
      inheritTheme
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
            void notifications.preview(true);
          }}
          onPointerLeave={() => {
            void notifications.preview(false);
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
                perform(() => notifications.center(true));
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
                <Button
                  aria-label={text("全部已读", "Mark all read")}
                  onClick={() => perform(() => notifications.readAll())}
                >
                  <CheckCheck size={17} />
                </Button>
              </Tooltip>
              <Tooltip content={text("消息设置", "Notification settings")}>
                <Button
                  aria-label={text("消息设置", "Notification settings")}
                  onClick={() => perform(() => notifications.settings())}
                >
                  <Settings size={17} />
                </Button>
              </Tooltip>
              <Tooltip content={text("关闭", "Close")}>
                <Button
                  aria-label={text("关闭", "Close")}
                  onClick={() => dismiss()}
                >
                  <X size={17} />
                </Button>
              </Tooltip>
            </div>
          </header>
          <nav>
            {[
              ["all", text("全部", "All")],
              ["pending", text("待处理", "Pending")],
              ["unread", text("未读", "Unread")],
            ].map(([value, label]) => (
              <Button
                key={value}
                aria-pressed={filter === value}
                onClick={() => {
                  setFilter(value!);
                  setExpanded(true);
                }}
              >
                {label}
              </Button>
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
            <Button onClick={() => perform(() => notifications.clearRead())}>
              {text("清除已读", "Clear read")}
            </Button>
          </footer>
        </section>
      )}
    </UiProvider>
  );
}
