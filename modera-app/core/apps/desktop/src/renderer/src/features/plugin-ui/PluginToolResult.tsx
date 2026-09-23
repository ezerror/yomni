import type { ToolCall, PluginUiDescriptor } from "@modera/contracts";
import { useEffect } from "react";
import { usePluginUi } from "./PluginUiProvider";
import { usePluginView } from "./usePluginView";
import { PluginView } from "./PluginView";
import "./plugin-ui.css";
import { PluginFrontend } from "./PluginFrontend";
import { useTranslation } from "react-i18next";

export function PluginToolResult({
  call,
  result,
  fallback,
  failed,
  onLive,
}: {
  call: ToolCall;
  result?: string;
  fallback: React.ReactNode;
  failed: boolean;
  onLive: () => void;
}): React.JSX.Element {
  const { descriptors, sessionId } = usePluginUi();
  const match =
    !failed &&
    descriptors.find(
      (item) =>
        item.slot === "tool.result" && item.toolNames?.includes(call.name),
    );
  return match && sessionId ? (
    <CustomTool
      key={`${sessionId}:${match.id}`}
      item={match}
      call={call}
      {...(result === undefined ? {} : { result })}
      fallback={fallback}
      onLive={onLive}
    />
  ) : (
    <>{fallback}</>
  );
}
function CustomTool({
  item,
  call,
  result,
  fallback,
  onLive,
}: {
  item: PluginUiDescriptor;
  call: ToolCall;
  result?: string;
  fallback: React.ReactNode;
  onLive: () => void;
}): React.JSX.Element {
  const { sessionId } = usePluginUi();
  const { i18n } = useTranslation();
  const { view, busy, act, error } = usePluginView(
    item.id,
    {
      name: call.name,
      input: call.input,
      ...(result === undefined ? {} : { result }),
    },
    call.id,
  );
  useEffect(() => {
    if (view?.live) onLive();
  }, [view?.live, onLive]);
  if (!view) return <>{fallback}</>;
  return (
    <div
      className={`plugin-tool-result${view.scroll ? " plugin-tool-scroll" : ""}`}
    >
      {view.header !== false && (
        <header>
          <strong>{view.title}</strong>
          {view.badge && <small>{view.badge}</small>}
        </header>
      )}
      {item.frontend ? (
        <PluginFrontend
          request={{
            id: item.id,
            sessionId,
            locale: i18n.language,
            toolCallId: call.id,
          }}
        />
      ) : (
        <PluginView nodes={view.children} busy={busy} act={act} />
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
