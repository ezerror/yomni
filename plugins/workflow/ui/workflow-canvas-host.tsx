import React, { useEffect, useState } from "react";
import type {
  ConversationExecutorCatalog,
  PluginFrontendApi,
  PluginSurfaceSnapshot,
} from "@anypal/contracts";
import type { FlowRecord } from "../src/store";
import { normalizeGraph, type WorkflowGraph } from "../src/graph";
import { WorkflowCanvas, type WorkflowModelOption } from "./canvas";
import { Button, CollectionState, DialogNotice } from "@anypal/ui";
import { workflowError, workflowText } from "./i18n";
import { useWorkflowSnapshot } from "./use-workflow-snapshot";
import { WorkflowTheme } from "./workflow-theme";

interface Props {
  api: Pick<
    PluginFrontendApi,
    | "ready"
    | "snapshot"
    | "onChanged"
    | "onThemeChanged"
    | "command"
    | "openConversation"
  >;
  snapshot: PluginSurfaceSnapshot;
  active: boolean;
  overlayRoot?: HTMLElement;
}

export default function WorkflowCanvasHost({
  api,
  snapshot: initial,
  active,
  overlayRoot,
}: Props) {
  const { snapshot, failed, accept } = useWorkflowSnapshot(
    api,
    initial,
    active,
  );
  const t = workflowText(snapshot.locale);
  const [error, setError] = useState("");
  const [graph, setGraph] = useState<WorkflowGraph>();
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const { flow, canEdit, models, executors } =
    (snapshot.view.data as
      | {
          flow?: FlowRecord;
          canEdit?: boolean;
          models?: WorkflowModelOption[];
          executors?: ConversationExecutorCatalog;
        }
      | undefined) ?? {};
  useEffect(() => {
    if (!dirty || !canEdit) {
      setGraph(flow?.graph);
      if (!canEdit) setDirty(false);
    }
  }, [flow?.id, flow?.updatedAt, dirty, canEdit]);
  const save = async () => {
    if (!flow || !graph || !canEdit || busy) return;
    setBusy(true);
    setError("");
    try {
      normalizeGraph(graph);
      await api.command.execute("pal.workflow.presentation.act", {
        action: "updateGraph",
        value: JSON.stringify({ flowId: flow.id, graph }),
      });
      setDirty(false);
      accept(await api.snapshot());
    } catch (cause) {
      setError(workflowError(cause, snapshot.locale));
    } finally {
      setBusy(false);
    }
  };
  return (
    <WorkflowTheme
      snapshot={snapshot}
      overlayRoot={overlayRoot}
      className="pal-wf-side-scope"
    >
      <div className="pal-wf-side-panel">
        {(error || failed) && (
          <DialogNotice tone="error">
            {error ||
              t(
                "Reopen the workflow canvas to try again.",
                "请重新打开工作流画布后重试。",
              )}
          </DialogNotice>
        )}
        {flow && graph ? (
          <WorkflowCanvas
            graph={graph}
            models={models}
            executors={executors}
            locale={snapshot.locale}
            selection={flow.selection}
            contextMode={flow.contextMode}
            states={flow.nodes}
            editable={canEdit === true && !busy}
            onChange={(next) => {
              setGraph(next);
              setDirty(true);
              setError("");
            }}
            viewportHeight="100%"
            onOpenConversation={(id) =>
              void api
                .openConversation(id)
                .catch((cause) =>
                  setError(workflowError(cause, snapshot.locale)),
                )
            }
          />
        ) : (
          <CollectionState
            title={t("Workflow canvas unavailable", "工作流画布不可用")}
            description={t(
              "Reopen it from the original conversation.",
              "请从原会话重新打开。",
            )}
          />
        )}
        {canEdit && (
          <div className="pal-wf-side-toolbar">
            <span>
              {dirty
                ? t("Unsaved changes", "有未保存的修改")
                : t("Draft saved", "草稿已保存")}
            </span>
            <Button
              size="small"
              variant="primary"
              disabled={!dirty || busy}
              onClick={() => void save()}
            >
              {busy ? t("Saving…", "保存中…") : t("Save graph", "保存画布")}
            </Button>
          </div>
        )}
      </div>
    </WorkflowTheme>
  );
}
