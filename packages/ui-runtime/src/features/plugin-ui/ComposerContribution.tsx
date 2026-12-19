import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginUiDescriptor, PluginUiView } from "@yomni/contracts";
import { HostToolRenderer } from "./HostToolRenderer";
import { PluginView } from "./PluginView";
import { usePluginView } from "./usePluginView";

export function ComposerContribution({
  item,
  className,
  sessionId,
  errorMessage,
  onAction,
  onRead,
}: {
  item: PluginUiDescriptor;
  className?: string;
  sessionId?: string;
  errorMessage?: string;
  onRead?: ((id: string, result: Promise<PluginUiView>) => void) | undefined;
  onAction?: ((action: Promise<boolean>) => void) | undefined;
}) {
  // Resolve visibility before loading a module. Hidden contributions stay
  // subscribed to view changes and can still appear on the next update.
  const { view, busy, error, act } = usePluginView(
    item.id,
    undefined,
    undefined,
    undefined,
    sessionId,
    false, true, undefined, item, onRead,
  );
  const { i18n } = useTranslation();
  const [open, setOpen] = useState(true);
  const message = error ? (errorMessage ?? error) : "";
  if (!view) return message ? <p role="alert">{message}</p> : null;
  if (view.hidden) return null;
  const perform = (action: string, value?: string) => {
    const result = act(action, value);
    onAction?.(result);
    return result;
  };
  const fallback = view.children.length ? (
    <PluginView nodes={view.children} busy={busy} act={perform} />
  ) : null;
  return (
    <div className={className}>
      {item.hostRenderer ? (
        <HostToolRenderer
          descriptor={item}
          snapshot={view.data}
          fallback={fallback}
          props={{
            call: { id: item.id, name: "", input: {} },
            state: "done",
            title: view.title,
            locale: i18n.language.startsWith("zh") ? "zh" : "en",
            open,
            onOpenChange: setOpen,
            busy,
            error: message,
            act: perform,
          }}
        />
      ) : (
        fallback
      )}
      {(!item.hostRenderer || errorMessage) && message && (
        <p role="alert">{message}</p>
      )}
    </div>
  );
}
