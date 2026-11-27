import { useEffect, useEffectEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatComposerProps } from "@yomni/plugin-sdk/composer-ui";
import { ComposerModePicker } from "@yomni/ui/chat";
import type { MenuItem } from "@yomni/ui/menu";
import { useMountedUiSlot, usePluginView } from "@yomni/ui-runtime";

const slot = "yomni.composer.mode-settings";
type Settings = NonNullable<ChatComposerProps["modeSettings"]>;

export function ComposerModeSettings({
  projectId,
  sessionId: conversationId,
  prepareSession,
  onAction,
  menu,
  running,
}: Settings & { menu: HTMLElement | null; running: boolean }) {
  const [draftSessionId, setDraftSessionId] = useState<string>();
  const sessionId = conversationId ?? draftSessionId ?? "";
  const items = useMountedUiSlot(slot, { projectId, sessionId });
  const shouldPrepare = !sessionId && !!prepareSession && items.length > 0;
  const prepare = useEffectEvent(() => prepareSession?.());
  useEffect(() => {
    if (!shouldPrepare) return;
    let active = true;
    void prepare()
      ?.then((id) => {
        if (active && id) setDraftSessionId(id);
      })
      .catch((error) =>
        console.warn("Could not prepare conversation settings", error),
      );
    return () => {
      active = false;
    };
  }, [shouldPrepare]);
  if (!sessionId) return null;
  return items.map((item) => (
    <ComposerModeSetting
      key={`${sessionId}:${item.id}`}
      id={item.id}
      sessionId={sessionId}
      menu={menu}
      onAction={onAction}
      running={running}
    />
  ));
}

function ComposerModeSetting({
  id,
  sessionId,
  menu,
  onAction,
  running,
}: {
  id: string;
  sessionId: string;
  menu: HTMLElement | null;
  onAction: Settings["onAction"];
  running: boolean;
}) {
  const { i18n } = useTranslation();
  const { view, act, busy, error } = usePluginView(
    id,
    undefined,
    undefined,
    undefined,
    sessionId,
  );
  const choices = view?.children.find((node) => node.type === "choice-list");
  const message = error && (
    <span className="composer-mode-settings-error" role="alert">
      {i18n.language.startsWith("zh")
        ? "无法更新会话设置，请重试"
        : "Could not update the conversation setting. Try again."}
    </span>
  );
  if (!choices || view?.hidden) return message || null;
  const options = choices.groups.flatMap((group) => group.options);
  const current = options.find(
    (option) => option.value === choices.selectedValue,
  );
  const data = view?.data as
    | {
        icon?: unknown;
        badgeIcon?: unknown;
        active?: unknown;
        applyOnNextRun?: unknown;
        disableAction?: unknown;
      }
    | undefined;
  const disableAction =
    typeof data?.disableAction === "string" ? data.disableAction : undefined;
  const hint =
    running && data?.applyOnNextRun === true
      ? i18n.language.startsWith("zh")
        ? "更改从下一轮生效"
        : "Changes apply on the next turn"
      : undefined;
  const items = choices.groups.flatMap<MenuItem>((group) => {
    const entries = group.options.map((option) => ({
      label: option.label,
      checked: option.value === choices.selectedValue,
      disabled: busy,
      onSelect: () => {
        if (option.value !== choices.selectedValue)
          onAction(act(choices.action, option.value));
      },
    }));
    return group.label && entries.length
      ? [{ label: group.label, children: entries, separatorBefore: true }]
      : entries;
  });
  return (
    <>
      <ComposerModePicker
        title={choices.title}
        value={current?.label ?? choices.title}
        icon={typeof data?.icon === "string" ? data.icon : undefined}
        menu={menu}
        items={items}
        disabled={busy}
        active={data?.active !== false}
        badgeIcon={typeof data?.badgeIcon === "string" ? data.badgeIcon : undefined}
        onDisable={disableAction ? () => onAction(act(disableAction)) : undefined}
        disableLabel={
          i18n.language.startsWith("zh")
            ? `关闭${choices.title}`
            : `Turn off ${choices.title}`
        }
        hint={hint}
      />
      {message}
    </>
  );
}
