import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { ModelSelection } from "@yomni/contracts";
import type {
  ConversationWorkflowSnapshot,
  ConversationWorkflowSummary,
} from "@yomni/contracts/conversation-workflow";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { usePanelReader } from "@yomni/ui-runtime";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { MessagesSquare, Plus } from "@yomni/ui/icons";
import { Menu, type MenuItem } from "@yomni/ui/menu";
import { Button, Input } from "@yomni/ui/primitives";
import { runApi } from "../../app/run-api";
import { saveConversationModel } from "./conversation-model";
import { useStableEvent } from "./useStableEvent";

export const sideConversationPanelId = "yomni.app-conversations.side-chat";
export const sideChatTabKey = (id: string) => `side-chat:${id}`;

export function useSideChatLauncher(
  parent: ConversationWorkflowSnapshot | null,
  model: ModelSelection,
) {
  const { t } = useTranslation("core");
  const services = useApplicationServices();
  const readPanels = usePanelReader();
  const [error, setError] = useState("");
  const show = useStableEvent((conversation: ConversationWorkflowSummary) => {
    const side = conversation.sideConversation;
    if (!parent || side?.parentSessionId !== parent.id) return false;
    return readPanels().openLocal({
      id: sideConversationPanelId,
      key: sideChatTabKey(conversation.id),
      title: conversation.title || t("sideChat.title"),
      sessionId: parent.id,
      resource: conversation.id,
      transient: side.persistence === "temporary",
      expandWhenNarrow: true,
    });
  });
  const open = useStableEvent(
    async (
      input: {
        question?: string;
        selectedText?: string;
        attachmentIds?: readonly string[];
      } = {},
    ) => {
      if (!parent) return false;
      setError("");
      let child: ConversationWorkflowSnapshot | undefined;
      try {
        child = await services.conversations.openSideConversation(
          parent.id,
          parent.projectId,
          input.selectedText ? { selectedText: input.selectedText } : undefined,
        );
        saveConversationModel(child, model);
        if (!show(child)) {
          await services.conversations.delete(child.id, {
            owners: [],
            forgetDerivedData: true,
          });
          return false;
        }
        if (input.question) {
          try {
            await runApi.start({
              sessionId: child.id,
              projectId: child.projectId,
              selection: model,
              content: input.question,
              attachmentIds: input.attachmentIds ?? [],
            });
          } catch {
            setError(t("sideChat.sendFailed"));
            return false;
          }
        }
        return true;
      } catch {
        if (child && !readPanels().tabs.some((tab) => tab.resource === child?.id)) {
          await services.conversations
            .delete(child.id, { owners: [], forgetDerivedData: true })
            .catch(() => {});
        }
        setError(t("sideChat.openFailed"));
        return false;
      }
    },
  );
  useEffect(() => {
    setError("");
  }, [parent?.id]);
  useEffect(() => {
    if (!parent?.id) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.shiftKey ||
        !event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.code !== "KeyS"
      )
        return;
      event.preventDefault();
      void open();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [parent?.id, open]);
  return { show, open, error };
}

export function SideConversationMenu({
  parent,
  launcher,
}: {
  parent: ConversationWorkflowSnapshot;
  launcher: ReturnType<typeof useSideChatLauncher>;
}) {
  const { t } = useTranslation("core");
  const services = useApplicationServices();
  const readPanels = usePanelReader();
  const [expanded, setExpanded] = useState(false);
  const [items, setItems] = useState<readonly ConversationWorkflowSummary[]>(
    [],
  );
  const [loadFailed, setLoadFailed] = useState(false);
  const [action, setAction] = useState<{
    kind: "rename" | "delete";
    item: ConversationWorkflowSummary;
  }>();
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const activeParent = useRef(parent.id);
  activeParent.current = parent.id;
  const refresh = useStableEvent(async () => {
    const id = parent.id;
    try {
      const conversations = await services.conversations.listSideConversations(
        id,
        parent.projectId,
      );
      if (id !== activeParent.current) return;
      setItems(conversations);
      setLoadFailed(false);
    } catch {
      if (id === activeParent.current) setLoadFailed(true);
    }
  });
  const archive = async (item: ConversationWorkflowSummary) => {
    try {
      await services.conversations.update(item.id, {
        archived: !item.archived,
      });
      if (!item.archived) readPanels().close(sideChatTabKey(item.id));
      await refresh();
    } catch {
      setError(t("sideChat.updateFailed"));
    }
  };
  const edit = (
    kind: "rename" | "delete",
    item: ConversationWorkflowSummary,
  ) => {
    setError("");
    setTitle(item.title || t("sideChat.title"));
    setAction({ kind, item });
  };
  const apply = async () => {
    if (
      !action ||
      pending.current ||
      (action.kind === "rename" && !title.trim())
    )
      return;
    pending.current = true;
    setBusy(true);
    try {
      if (action.kind === "rename") {
        await services.conversations.update(action.item.id, {
          title: title.trim(),
        });
      } else {
        await services.runs.cancelSession(action.item.id);
        await services.conversations.delete(action.item.id, {
          owners: [],
          forgetDerivedData: true,
        });
        readPanels().close(sideChatTabKey(action.item.id));
      }
      setAction(undefined);
      await refresh();
    } catch {
      setError(t("sideChat.updateFailed"));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const menuItem = (item: ConversationWorkflowSummary): MenuItem => ({
    label: item.title || t("sideChat.title"),
    children: [
      item.archived
        ? { label: t("sideChat.restore"), onSelect: () => void archive(item) }
        : { label: t("sideChat.open"), onSelect: () => launcher.show(item) },
      ...(item.sideConversation?.persistence === "attached"
        ? [
            {
              label: t("sideChat.rename"),
              onSelect: () => edit("rename", item),
            },
            ...(!item.archived
              ? [
                  {
                    label: t("sideChat.archive"),
                    onSelect: () => void archive(item),
                  },
                ]
              : []),
            {
              label: t("sideChat.delete"),
              onSelect: () => edit("delete", item),
            },
          ]
        : []),
    ],
  });
  const archived = items.filter((item) => item.archived);
  return (
    <>
      <Menu
        label={t("sideChat.list")}
        size="compact"
        triggerContent={<MessagesSquare size={16} />}
        onOpenChange={(open) => {
          setExpanded(open);
          if (open) void refresh();
        }}
        items={[
          {
            label: t("sideChat.new"),
            icon: Plus,
            shortcut: "Ctrl+Alt+S",
            onSelect: () => void launcher.open(),
          },
          ...items.filter((item) => !item.archived).map(menuItem),
          ...(archived.length
            ? [
                {
                  label: t("sideChat.archived"),
                  children: archived.map(menuItem),
                },
              ]
            : []),
          ...(loadFailed
            ? [
                {
                  label: t("sideChat.retryList"),
                  onSelect: () => void refresh(),
                },
              ]
            : []),
        ]}
      />
      {(launcher.error || (!action && error)) && !expanded && (
        <span className="side-chat-action-error" role="alert">
          {launcher.error || error}
        </span>
      )}
      {action && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setAction(undefined);
          }}
          size="compact"
          title={t(
            action.kind === "rename" ? "sideChat.rename" : "sideChat.delete",
          )}
          footer={
            <>
              <Button disabled={busy} onClick={() => setAction(undefined)}>
                {t("conversations.cancel")}
              </Button>
              <Button
                disabled={busy || (action.kind === "rename" && !title.trim())}
                loading={busy}
                onClick={() => void apply()}
              >
                {t(
                  action.kind === "rename"
                    ? "sideChat.saveTitle"
                    : "sideChat.delete",
                )}
              </Button>
            </>
          }
        >
          {action.kind === "rename" ? (
            <Input
              autoFocus
              label={t("sideChat.name")}
              value={title}
              maxLength={120}
              onChange={setTitle}
              onKeyDown={(event) => {
                if (!event.nativeEvent.isComposing && event.key === "Enter")
                  void apply();
              }}
            />
          ) : (
            <p>{t("sideChat.deleteConfirm")}</p>
          )}
          {error && <DialogNotice tone="error">{error}</DialogNotice>}
        </Dialog>
      )}
    </>
  );
}

export function SideChatSelection({
  viewport,
  open,
}: {
  viewport: React.RefObject<HTMLElement | null>;
  open: ReturnType<typeof useSideChatLauncher>["open"];
}) {
  const { t } = useTranslation("core");
  const [selected, setSelected] = useState<{
    text: string;
    left: number;
    top: number;
  }>();
  useEffect(() => {
    const scope = viewport.current;
    if (!scope) return;
    const update = () => {
      const selection = document.getSelection();
      const text = selection?.toString().trim();
      if (
        !text ||
        !selection?.rangeCount ||
        !scope.contains(selection.anchorNode) ||
        !scope.contains(selection.focusNode)
      ) {
        setSelected(undefined);
        return;
      }
      const range = selection.getRangeAt(0);
      const anchor = (
        range.startContainer.nodeType === Node.ELEMENT_NODE
          ? (range.startContainer as Element)
          : range.startContainer.parentElement
      )?.closest("[data-message-id]");
      if (!anchor || text.length > 32_000) {
        setSelected(undefined);
        return;
      }
      const bounds = range.getBoundingClientRect();
      setSelected({
        text,
        left: Math.max(8, Math.min(bounds.left, window.innerWidth - 220)),
        top: Math.max(8, bounds.top - 34),
      });
    };
    const hide = () => setSelected(undefined);
    document.addEventListener("selectionchange", update);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [viewport]);
  if (!selected) return null;
  return createPortal(
    <div
      className="side-chat-selection-action"
      style={{ left: selected.left, top: selected.top }}
    >
      <Button
        size="small"
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          void open({ selectedText: selected.text });
          document.getSelection()?.removeAllRanges();
          setSelected(undefined);
        }}
      >
        {t("sideChat.askSelection")}
      </Button>
    </div>,
    document.body,
  );
}
