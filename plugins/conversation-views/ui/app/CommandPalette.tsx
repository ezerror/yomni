import { keyChord, readInputPreferences } from "@yomni/ui-runtime/preference-storage";
import { scopedCommands } from "@yomni/plugin-sdk/application-clients";
import { scopedPlugins } from "@yomni/plugin-sdk/application-clients";
import { observePluginChanges } from "@yomni/plugin-sdk/application-clients";
import {
  CommandMenuDialog,
  type CommandMenuItem,
} from "@yomni/ui/command-menu";
import { useEffect, useMemo, useState } from "react";
import { MessageSquare } from "@yomni/ui/icons";
import type {
  ConversationSearchMessageMatch,
  ConversationSearchResult,
  PluginCommandDescriptor,
  PluginUiDescriptor,
} from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { useUiSlotDirectory } from "@yomni/ui-runtime";
import { usePanels } from "@yomni/ui-runtime";
import { collectCommands, type HostCommand } from "./command-catalog";
import { conversationApi } from "./conversation-api";
import { QuickOpenFiles } from "./QuickOpenFiles";

const RECENT_KEY = "yomni.recent-commands";
type LocatedConversationSearchResult = ConversationSearchResult & {
  readonly matchedText?: string;
  readonly matchedRole?: ConversationSearchMessageMatch["role"];
};

function conversationOptionId(item: LocatedConversationSearchResult) {
  return `conversation:${item.id}${item.matchedMessageId ? `:${item.matchedMessageId}` : ""}`;
}

function readRecent(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(value)
      ? value
          .filter((item): item is string => typeof item === "string")
          .slice(0, 5)
      : [];
  } catch {
    return [];
  }
}

export function CommandPalette({
  projectId,
  projectIds,
  projectLabels,
  sessionId,
  commands,
  workbenches,
  onWorkbench,
  onConversation,
}: {
  projectId: string;
  projectIds: readonly string[];
  projectLabels: Readonly<Record<string, string>>;
  sessionId: string;
  commands: readonly HostCommand[];
  workbenches: readonly PluginUiDescriptor[];
  onWorkbench: (id: string) => void;
  onConversation: (item: LocatedConversationSearchResult) => void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const descriptors = useUiSlotDirectory("yomni.app-conversations.panels");
  const panels = usePanels();
  const [open, setOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [recent, setRecent] = useState(readRecent);
  const [pluginCommands, setPluginCommands] = useState<
    readonly PluginCommandDescriptor[]
  >([]);
  const [query, setQuery] = useState("");
  const [conversations, setConversations] = useState<
    readonly LocatedConversationSearchResult[]
  >([]);
  const projectIdsKey = projectIds.join("\u0000");
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        !event.defaultPrevented &&
        (event.ctrlKey || event.metaKey) &&
        !event.isComposing &&
        !event.repeat &&
        ((!event.altKey && event.key.toLowerCase() === "p") ||
          keyChord(event) === readInputPreferences().palette)
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.shiftKey && event.key.toLowerCase() === "p") {
          setOpen(false);
          setFilesOpen((value) => !value);
        } else {
          setFilesOpen(false);
          setOpen((value) => !value);
        }
      }
    };
    const show = () => setOpen(true);
    window.addEventListener("keydown", key);
    window.addEventListener("yomni.open-command-palette", show);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("yomni.open-command-palette", show);
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const refresh = () => {
      void scopedPlugins(projectId, sessionId || undefined)
        .commands()
        .then((items) => {
          if (alive) setPluginCommands(items);
        })
        .catch(() => {
          if (alive) setPluginCommands([]);
        });
    };
    refresh();
    const unsubscribe = observePluginChanges(refresh);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [open, projectId, sessionId]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const term = query.trim();
    setConversations([]);
    const timer = window.setTimeout(
      () => {
        void conversationApi
          .search(projectIdsKey.split("\u0000"), term, controller.signal)
          .then((items) => {
            if (!controller.signal.aborted)
              setConversations(
                items.flatMap((item) =>
                  item.messageMatches?.length
                    ? item.messageMatches.map((match) => ({
                        ...item,
                        matchedMessageId: match.messageId,
                        matchedRole: match.role,
                        matchedContent: match.excerpt,
                        matchedText: term,
                      }))
                    : [
                        item.matchedMessageId
                          ? { ...item, matchedText: term }
                          : item,
                      ],
                ),
              );
          })
          .catch(() => {
            if (!controller.signal.aborted) setConversations([]);
          });
      },
      term ? 220 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, projectIdsKey]);
  const all = useMemo(
    () => {
      if (!open) return [];
      return collectCommands({
        builtins: commands,
        pluginCommands,
        workbenches,
        panels: descriptors,
        language: i18n.language,
        runPlugin: (id) =>
          scopedCommands(projectId, sessionId).executeMenu({
            id,
            locale: i18n.language,
          }),
        openWorkbench: onWorkbench,
        openPanel: (id, title) => {
          onWorkbench("home");
          panels.open(id, title);
        },
      });
    },
    [
      open,
      commands,
      pluginCommands,
      workbenches,
      descriptors,
      i18n.language,
      projectId,
      sessionId,
      onWorkbench,
      panels.open,
    ],
  );
  const zh = i18n.language.startsWith("zh");
  const items = useMemo<CommandMenuItem[]>(
    () => open ? [
      {
        id: "quick-open-files",
        label: zh ? "快速打开文件" : "Quick open file",
        shortcut: /Mac/.test(navigator.platform) ? "⌘P" : "Ctrl+P",
        kind: "navigation" as const,
      },
      ...conversations.map((item) => {
        const title =
          item.title || (zh ? "未命名对话" : "Untitled conversation");
        const project =
          (item.projectId ? projectLabels[item.projectId] : undefined) ??
          (zh ? "独立对话" : "Independent");
        const role =
          item.matchedRole &&
          t(
            {
              assistant: "conversation.bookmarkAssistant",
              tool: "tools.result",
              user: "conversation.bookmarkUser",
            }[item.matchedRole],
          );
        const icon = <MessageSquare size={16} />;
        const grouped =
          role !== undefined && (item.messageMatches?.length ?? 0) > 1;
        return {
          id: conversationOptionId(item),
          label: grouped ? role : title,
          group: query.trim()
            ? zh
              ? "对话"
              : "Conversations"
            : zh
              ? "最近对话"
              : "Recent conversations",
          subgroup: grouped
            ? { id: item.id, label: title, description: project, icon }
            : undefined,
          description: grouped
            ? undefined
            : [role, project].filter(Boolean).join(" · "),
          excerpt: item.matchedContent,
          keywords: item.matchedText ? [item.matchedText] : [],
          kind: "conversation" as const,
          icon: grouped ? undefined : icon,
        };
      }),
      ...all.map((command) => ({
        id: command.id,
        label: command.title,
        group: command.category,
        keywords: command.keywords,
        kind: command.kind,
      })),
    ] : [],
    [open, all, conversations, projectLabels, query, t, zh],
  );
  const tabs = useMemo(
    () => [
      { id: "all", label: zh ? "全部" : "All" },
      {
        id: "conversations",
        label: zh ? "对话" : "Chats",
        kind: "conversation" as const,
      },
      {
        id: "actions",
        label: zh ? "操作" : "Actions",
        kind: "action" as const,
      },
      {
        id: "navigation",
        label: zh ? "前往" : "Go to",
        kind: "navigation" as const,
      },
      ...(items.some((item) => item.kind === "help")
        ? [{ id: "help", label: zh ? "帮助" : "Help", kind: "help" as const }]
        : []),
    ],
    [zh, items],
  );
  return (
    <>
    <CommandMenuDialog
      open={open}
      onOpenChange={setOpen}
      title="命令面板"
      items={items}
      tabs={tabs}
      tabsLabel={zh ? "命令类别" : "Command categories"}
      tabsHintLabel={zh ? "分类" : "Tabs"}
      suggestions={recent}
      suggestionsLabel={zh ? "最近使用" : "Recent"}
      placeholder={
        zh ? "搜索对话或运行命令…" : "Search chats or run a command…"
      }
      emptyLabel={zh ? "没有匹配的结果" : "No matching results"}
      onQueryChange={setQuery}
      selectLabel={zh ? "选择" : "Select"}
      closeLabel={zh ? "关闭" : "Close"}
      onSelect={async (item) => {
        if (item.id === "quick-open-files") {
          setOpen(false);
          setFilesOpen(true);
          return;
        }
        if (item.id.startsWith("conversation:")) {
          const found = conversations.find(
            (entry) => conversationOptionId(entry) === item.id,
          );
          if (!found)
            throw new Error(zh ? "对话不可用" : "Conversation unavailable");
          onConversation(found);
          return;
        }
        const command = all.find((entry) => entry.id === item.id);
        if (!command) throw new Error("命令不可用");
        await command.run();
        const next = [item.id, ...recent.filter((id) => id !== item.id)].slice(
          0,
          5,
        );
        setRecent(next);
        try {
          localStorage.setItem(RECENT_KEY, JSON.stringify(next));
        } catch {
          /* Storage can be unavailable. */
        }
      }}
    />
    {filesOpen && (
      <QuickOpenFiles
        key={JSON.stringify([projectId, sessionId])}
        projectId={projectId}
        sessionId={sessionId}
        onClose={() => setFilesOpen(false)}
      />
    )}
    </>
  );
}
