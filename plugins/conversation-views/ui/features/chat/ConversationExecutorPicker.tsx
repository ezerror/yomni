import { useEffect, useReducer } from "react";
import { useTranslation } from "react-i18next";
import { InlineChoice } from "@yomni/ui/conversation-welcome";
import {
  Bot,
  Users,
  Code2,
  Compass,
  BookOpen,
  Sparkles,
} from "@yomni/ui/icons";
import { usePluginUi, usePanels } from "@yomni/ui-runtime";
import {
  composerDraftKey,
  useComposerDrafts,
} from "@yomni/plugin-sdk/composer-ui";
import { useExecutorCatalog } from "./use-executor-catalog";
import type { ConversationExecutorItem } from "@yomni/contracts";

export function sortConversationExecutors<T extends ConversationExecutorItem>(
  items: readonly T[],
): T[] {
  const order = { default: 0, agent: 1, team: 2 };
  return [...items].sort((a, b) => order[a.kind] - order[b.kind]);
}

export function ConversationExecutorIcon({
  item,
}: {
  item: ConversationExecutorItem;
}) {
  const Icon = {
    bot: Bot,
    users: Users,
    code: Code2,
    compass: Compass,
    book: BookOpen,
    sparkles: Sparkles,
  }[item.icon ?? (item.kind === "team" ? "users" : "bot")];
  return <Icon size={15} />;
}

/** The same draft-scoped executor selection can sit beside the workspace controls. */
export function ConversationExecutorPicker({
  projectId,
  sessionId,
  disabled,
  variant = "compact",
}: {
  projectId: string;
  sessionId?: string | undefined;
  disabled?: boolean | undefined;
  variant?: "inline" | "compact";
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const { accountKey } = usePluginUi();
  const drafts = useComposerDrafts(accountKey);
  const { readComposerDraft, subscribeComposerDraft, updateComposerDraft } =
    drafts;
  const panels = usePanels();
  const [retry, reload] = useReducer((value: number) => value + 1, 0);
  const { catalog, loading, failed } = useExecutorCatalog({
    accountKey,
    projectId,
    sessionId,
    enabled: true,
    retry,
  });
  const [, redraw] = useReducer((value: number) => value + 1, 0);
  const key = composerDraftKey(projectId, sessionId);
  const selected = readComposerDraft(key).executor;
  useEffect(() => subscribeComposerDraft(key, redraw), [key, drafts]);
  const identity = (value: { source: string; id: string }) =>
    JSON.stringify([value.source, value.id]);
  const options = sortConversationExecutors(catalog?.items ?? []).map(
    (item) => {
      return {
        value: identity(item.reference),
        label: item.name,
        icon: <ConversationExecutorIcon item={item} />,
        group:
          item.kind === "default"
            ? undefined
            : item.kind === "team"
              ? zh
                ? "团队"
                : "Teams"
              : zh
                ? "智能体"
                : "Assistants",
      };
    },
  );
  const value = selected
    ? identity(selected)
    : catalog?.items.find((item) => item.kind === "default") &&
      identity(
        catalog.items.find((item) => item.kind === "default")!.reference,
      );
  return (
    <InlineChoice
      variant={variant}
      icon={<Bot size={15} />}
      label={zh ? "选择智能体或团队" : "Choose an assistant or team"}
      value={value}
      options={options}
      disabled={!!disabled || (loading && !catalog)}
      placeholder={selected ? (zh ? "重新选择" : "Choose again") : "Yomni"}
      error={
        (failed
          ? zh
            ? "无法加载智能体，请重试"
            : "Could not load assistants. Retry."
          : "") ||
        (catalog?.unavailable.length
          ? zh
            ? "部分智能体未能加载，请检查插件后重试"
            : "Some assistants could not load. Check their plugins and retry."
          : "")
      }
      onChange={(next) => {
        const item = catalog?.items.find(
          (entry) => identity(entry.reference) === next,
        );
        if (item)
          updateComposerDraft(key, {
            executor: item.kind === "default" ? undefined : item.reference,
            ...(item.kind === "default" ? {} : { turnAgent: undefined }),
          });
      }}
      actions={[
        ...(catalog?.managers ?? []).map((manager) => ({
          label: zh ? `管理${manager.title}` : `Manage ${manager.title}`,
          onSelect: () => {
            if (manager.settingsId)
              window.dispatchEvent(
                new CustomEvent("yomni.open-settings", {
                  detail: { pluginId: manager.settingsId },
                }),
              );
            else if (manager.panelId)
              panels.open(manager.panelId, manager.title);
          },
        })),
        { label: zh ? "刷新列表" : "Refresh", onSelect: reload },
      ]}
    />
  );
}
