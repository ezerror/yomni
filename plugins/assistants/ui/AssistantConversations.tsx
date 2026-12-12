import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  unwrapHostResult,
  type PluginWorkspaceModeProps,
  type SessionId,
  type ConversationPatch,
  type NativeConversationListPresentation,
} from "@yomni/contracts";
import { Button } from "@yomni/ui";
import { client } from "./client";
import type { ConversationSummary } from "../shared/types";

export function AssistantConversations({
  id,
  signal,
  scopeKey,
  activeId,
  request,
  renderList,
  onSelect,
  onRemoved,
  onUpdated,
}: {
  id: string;
  signal: AbortSignal;
  scopeKey: string;
  activeId?: string | undefined;
  request?: NativeConversationListPresentation["managementRequest"];
  renderList: PluginWorkspaceModeProps<React.ReactNode>["renderConversationList"];
  onSelect(id: string): void;
  onRemoved(id: string): void;
  onUpdated(id: string, patch: ConversationPatch): void;
}) {
  const { t } = useTranslation("assistants");
  const [items, setItems] = React.useState<readonly ConversationSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const version = React.useRef(0);
  const refresh = React.useCallback(async () => {
    const current = ++version.current;
    try {
      const rows = unwrapHostResult(await client.assistants.conversations(id));
      if (version.current === current) {
        setItems(rows.filter((row) => !row.deletedAt));
        setFailed(false);
      }
    } catch {
      if (version.current === current) setFailed(true);
    } finally {
      if (version.current === current) setLoading(false);
    }
  }, [id]);
  React.useEffect(() => {
    void refresh();
    const stop = client.assistants.onChanged(() => {
      void refresh();
    });
    return () => {
      version.current++;
      stop();
    };
  }, [refresh, signal]);
  return (
    <>
      {failed && (
        <div className="yomni-assistant-conversations-status" role="alert">
          {t("historyFailed")}
          <Button size="small" variant="quiet" onClick={() => void refresh()}>
            {t("retry")}
          </Button>
        </div>
      )}
      {loading && !items.length && (
        <span className="yomni-assistant-conversations-status" role="status">
          {t("loading")}
        </span>
      )}
      {renderList({
        scopeKey,
        items,
        activeId,
        managementRequest: request,
        onSelect,
        onUpdate: async (sessionId, patch) => {
          unwrapHostResult(
            await client.conversations.update(sessionId as SessionId, patch),
          );
          await refresh();
          onUpdated(sessionId, patch);
        },
        onDelete: async (sessionId, forget) => {
          await client.conversations.delete(sessionId as SessionId, forget);
          onRemoved(sessionId);
          await refresh();
        },
      })}
    </>
  );
}
