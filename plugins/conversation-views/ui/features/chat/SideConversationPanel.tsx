import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelProfile, ModelSelection, SessionId } from "@yomni/contracts";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { deleteWithDraft } from "./delete-with-draft";
import {
  PanelTab,
  PluginUiProvider,
  usePanels,
  usePluginUi,
} from "@yomni/ui-runtime";
import { Button } from "@yomni/ui/primitives";
import { Dialog } from "@yomni/ui/dialog";
import { runApi } from "../../app/run-api";
import { domainProjectId } from "../../app/project-scope";
import { ChatWorkspace } from "./ChatWorkspace";
import { conversationModelKey } from "./conversation-model";
import { useRunStreams } from "./useRunStreams";
import { sideConversationPanelId } from "./SideConversationActions";

export function SideConversationPanel({
  tab,
  active,
  accountKey,
  profiles,
  selection,
  onOpenSettings,
}: {
  tab: PanelTab;
  active: boolean;
  accountKey: string;
  profiles: readonly ModelProfile[];
  selection: ModelSelection;
  onOpenSettings: () => void;
}) {
  const services = useApplicationServices();
  const panels = usePanels();
  const { actions, openConversation } = usePluginUi({ select: "scope" });
  const { t } = useTranslation("core");
  const id = tab.resource as SessionId;
  const [conversation, setConversation] =
    useState<ConversationWorkflowSnapshot>();
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++revision.current;
    try {
      const value = await services.conversations.getForDisplay(id);
      if (revision.current !== current) return;
      if (
        !value ||
        value.sideConversation?.parentSessionId !== tab.sessionId ||
        value.archived
      ) {
        setConversation(undefined);
        setFailed(true);
        return;
      }
      setConversation(value);
      setFailed(false);
    } catch {
      if (revision.current === current) setFailed(true);
    }
  }, [id, services, tab.sessionId]);
  useEffect(() => {
    void refresh();
    const stop = services.conversations.onChanged((change) => {
      if (change.sessionId === id) void refresh();
    });
    return () => {
      revision.current++;
      stop();
    };
  }, [id, refresh, services]);
  const streams = useRunStreams(refresh, id);
  const title = conversation?.title || t("sideChat.title");
  useEffect(() => {
    if (active)
      panels.panelState(panels.workspaceKey, tab.key).updateMetadata({ title });
  }, [active, panels.workspaceKey, tab.key, title]);
  if (!conversation)
    return failed ? (
      <div className="side-conversation-empty" role="status">
        {t("sideChat.unavailable")}
        <Button size="small" onClick={() => void refresh()}>
          {t("conversation.retryRefresh")}
        </Button>
      </div>
    ) : null;
  const projectId = conversation.projectId ?? "independent";
  return (
    <PluginUiProvider
      projectId={projectId}
      sessionId={id}
      actions={actions}
      openConversation={openConversation}
      resolveProjectId={domainProjectId}
    >
      <ChatWorkspace
        sidePanel={{ active }}
        accountKey={accountKey}
        presentation={{
          showWelcomeContributions: false,
          showHeaderContributions: false,
          showMetrics: false,
        }}
        projectId={projectId}
        profiles={profiles}
        selection={selection}
        onSelection={() => {}}
        streams={streams}
        conversation={conversation}
        draftGeneration={0}
        onOpenConversation={async (target) => {
          await openConversation(target);
        }}
        onOpenScheduledTask={() => {}}
        onOpenBranchSource={async () => {}}
        onBranch={async () => undefined}
        onNewConversation={() => {}}
        onRefresh={refresh}
        onOpenSettings={onOpenSettings}
        onSend={async (
          content,
          model,
          attachmentIds,
          contextMode,
          contextInput,
          _binding,
          _executionMode,
          _hidden,
          workspace,
        ) => {
          const started = await runApi.start({
            sessionId: id,
            projectId: conversation.projectId,
            content,
            selection: model,
            ...(attachmentIds ? { attachmentIds } : {}),
            ...(contextMode ? { contextMode } : {}),
            ...(contextInput ? { contextInput } : {}),
            ...(workspace?.path ? { workspacePath: workspace.path } : {}),
            ...(workspace?.guard ? { workspaceGuard: workspace.guard } : {}),
          });
          await refresh();
          return { sessionId: id, runId: started.runId };
        }}
      />
    </PluginUiProvider>
  );
}

export function useSideConversationClose(accountKey: string) {
  const { t } = useTranslation("core");
  const services = useApplicationServices();
  const [confirmation, setConfirmation] = useState<{
    resolve: (value: boolean) => void;
  }>();
  const pending = useRef<typeof confirmation>(undefined);
  const finish = (confirmed: boolean) => {
    pending.current?.resolve(confirmed);
    pending.current = undefined;
    setConfirmation(undefined);
  };
  useEffect(() => () => pending.current?.resolve(false), []);
  return {
    beforeClose: async (tab: PanelTab) => {
      if (tab.id !== sideConversationPanelId || !tab.transient || !tab.resource)
        return true;
      const id = tab.resource as SessionId;
      try {
        const conversation = await services.conversations.getForDisplay(id);
        if (!conversation?.sideConversation) return true;
        if (
          conversation.messages.length >
          conversation.sideConversation.inheritedMessageCount
        ) {
          if (pending.current) return false;
          const confirmed = await new Promise<boolean>((resolve) => {
            pending.current = { resolve };
            setConfirmation(pending.current);
          });
          if (!confirmed) return false;
        }
        await services.runs.cancelSession(id);
        const diagnose = (operation: string, cause: unknown) => {
          void services.diagnostics.failure(operation, cause);
        };
        await deleteWithDraft(
          accountKey,
          conversation.projectId ?? "independent",
          id,
          () => services.conversations.delete(id, { owners: [], forgetDerivedData: true }),
          diagnose,
        );
        try {
          localStorage.removeItem(conversationModelKey(conversation.projectId, id));
        } catch (cause) {
          diagnose("conversation.delete.model", cause);
        }
        return true;
      } catch {
        throw new Error(t("sideChat.closeFailed"));
      }
    },
    dialog: confirmation && (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) finish(false);
        }}
        size="compact"
        title={t("sideChat.closeTitle")}
        footer={
          <>
            <Button autoFocus onClick={() => finish(false)}>
              {t("conversations.cancel")}
            </Button>
            <Button onClick={() => finish(true)}>{t("sideChat.close")}</Button>
          </>
        }
      >
        <p>{t("sideChat.closeConfirm")}</p>
      </Dialog>
    ),
  };
}
