import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginUiView, ToolApprovalRequest } from "@modera/contracts";
import { usePluginUi } from "./PluginUiProvider";
import { PluginView } from "./PluginView";
import { PluginFrontend } from "./PluginFrontend";
import { HostToolRenderer } from "./HostToolRenderer";

/** Read-only contribution; approval buttons and resolution stay outside plugin control. */
export function PluginApproval({
  request,
  fallback,
}: {
  request: ToolApprovalRequest;
  fallback: React.ReactNode;
}): React.JSX.Element {
  const { descriptors } = usePluginUi();
  const { i18n, t } = useTranslation("core");
  const descriptor = descriptors.find(
    (item) =>
      item.slot === "tool.approval" &&
      item.toolNames?.includes(request.call.name),
  );
  const [view, setView] = useState<PluginUiView | null>(null);
  useEffect(() => {
    let active = true;
    setView(null);
    if (descriptor)
      void window.modera.plugins
        .uiRequest({
          id: descriptor.id,
          sessionId: request.sessionId,
          locale: i18n.language,
          approvalId: request.id,
        })
        .then((result) => {
          if (active) setView(result);
        })
        .catch(() => {
          if (active) setView(null);
        });
    return () => {
      active = false;
    };
  }, [descriptor?.id, request.id, request.sessionId, i18n.language]);
  return descriptor && view ? (
    <div className="plugin-approval">
      <strong>{view.title}</strong>
      {descriptor.hostRenderer ? (
        <HostToolRenderer
          descriptor={descriptor}
          snapshot={view.data}
          fallback={fallback}
          props={{
            call: request.call,
            state: "running",
            title: view.title,
            locale: i18n.language.startsWith("zh") ? "zh" : "en",
            open: true,
            onOpenChange: () => {},
          }}
        />
      ) : descriptor.frontend ? (
        <PluginFrontend
          request={{
            id: descriptor.id,
            sessionId: request.sessionId,
            locale: i18n.language,
            approvalId: request.id,
          }}
        />
      ) : (
        <PluginView nodes={view.children} busy act={async () => false} />
      )}
      <details className="plugin-approval-raw">
        <summary>{t("pluginUi.originalArguments")}</summary>
        {fallback}
      </details>
    </div>
  ) : (
    <>{fallback}</>
  );
}
