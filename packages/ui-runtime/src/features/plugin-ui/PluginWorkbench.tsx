import { domainUiRequest } from "../../scope";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import { usePagePreparation } from "../../page-transition";
import type { PluginUiDescriptor, PluginUiView } from "@yomni/contracts";
import { HostPanelRenderer } from "./HostPanelRenderer";
import { PluginView } from "./PluginView";
import { usePluginUi } from "./PluginUiProvider";

/** A project-scoped surface, independent of any conversation or tool call. */
export function PluginWorkbench({
  descriptor,
  projectId,
  resource,
}: {
  descriptor: PluginUiDescriptor;
  projectId: string;
  resource?: string | undefined;
}) {
  const platform = useApplicationPlatform();
  const { i18n } = useTranslation();
  const { revisions, resolveProjectId } = usePluginUi({ select: "updates" });
  const [snapshot, setSnapshot] = useState<{
    key: string;
    view: PluginUiView;
  } | null>(null);
  const [failure, setFailure] = useState<{
    key: string;
    cause: unknown;
  } | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const request = {
    id: descriptor.id,
    projectId,
    sessionId: "",
    locale: i18n.language,
    ...(resource ? { resource } : {}),
  };
  const scopedRequest = domainUiRequest(request, resolveProjectId);
  const requestKey = JSON.stringify(scopedRequest);
  const view = snapshot?.key === requestKey ? snapshot.view : null;
  const error = failure?.key === requestKey ? failure.cause : undefined;
  usePagePreparation(
    !descriptor.hostRenderer && !view,
    !descriptor.hostRenderer && !view ? error : undefined,
  );
  useEffect(() => {
    if (descriptor.hostRenderer) return;
    let live = true;
    setFailure(null);
    void platform.ui
      .uiRequest(scopedRequest)
      .then((value) => {
        if (live) setSnapshot({ key: requestKey, view: value });
      })
      .catch((cause) => {
        if (live) {
          console.warn("Plugin workbench could not be read", cause);
          setFailure({ key: requestKey, cause });
        }
      });
    return () => {
      live = false;
    };
  }, [
    descriptor.id,
    descriptor.hostRenderer,
    requestKey,
    reload,
    revisions[descriptor.owner],
    revisions["*"],
  ]);
  if (descriptor.hostRenderer)
    return (
      <section className="plugin-workbench">
        <HostPanelRenderer request={request} owner={descriptor.owner} />
      </section>
    );
  return (
    <section
      className="plugin-workbench plugin-workbench-declarative"
      aria-label={descriptor.workbench?.title}
    >
      {error != null && (
        <div role="alert">
          {i18n.language.startsWith("zh")
            ? "无法更新插件页面。请重试。"
            : "Could not update plugin content. Please retry."}{" "}
          <Button
            variant="quiet"
            size="small"
            onClick={() => setReload((value) => value + 1)}
          >
            {i18n.language.startsWith("zh") ? "重试" : "Retry"}
          </Button>
        </div>
      )}
      {view ? (
        <PluginView
          nodes={view.children}
          busy={busy}
          act={async (id, value) => {
            if (busy) return false;
            setBusy(true);
            setFailure(null);
            try {
              const next = await platform.ui.uiRequest(
                domainUiRequest(
                  {
                    ...request,
                    action: { id, ...(value === undefined ? {} : { value }) },
                  },
                  resolveProjectId,
                ),
              );
              setSnapshot({ key: requestKey, view: next });
              return true;
            } catch (cause) {
              console.warn("Plugin workbench action failed", cause);
              setFailure({ key: requestKey, cause });
              return false;
            } finally {
              setBusy(false);
            }
          }}
        />
      ) : null}
    </section>
  );
}
