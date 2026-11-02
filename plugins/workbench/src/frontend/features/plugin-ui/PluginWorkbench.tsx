import { domainUiRequest } from "../../app/project-scope";
import { applicationPlatform } from "@anypal/plugin-sdk/application";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginUiDescriptor, PluginUiView } from "@anypal/contracts";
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
  const { i18n } = useTranslation();
  const { revisions } = usePluginUi();
  const [view, setView] = useState<PluginUiView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = {
    id: descriptor.id,
    projectId,
    sessionId: "",
    locale: i18n.language,
    ...(resource ? { resource } : {}),
  };
  useEffect(() => {
    if (descriptor.hostRenderer) return;
    let live = true;
    setError("");
    setView(null);
    void applicationPlatform()
      .ui.uiRequest(domainUiRequest(request))
      .then((value) => {
        if (live) setView(value);
      })
      .catch((cause) => {
        if (live) setError(String(cause));
      });
    return () => {
      live = false;
    };
  }, [
    descriptor.id,
    descriptor.hostRenderer,
    projectId,
    resource,
    i18n.language,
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
      {error && <p role="alert">{error}</p>}
      {view ? (
        <PluginView
          nodes={view.children}
          busy={busy}
          act={async (id, value) => {
            if (busy) return false;
            setBusy(true);
            setError("");
            try {
              setView(
                await applicationPlatform().ui.uiRequest(
                  domainUiRequest({
                    ...request,
                    action: { id, ...(value === undefined ? {} : { value }) },
                  }),
                ),
              );
              return true;
            } catch (cause) {
              setError(String(cause));
              return false;
            } finally {
              setBusy(false);
            }
          }}
        />
      ) : (
        !error && (
          <p role="status">
            {i18n.language.startsWith("zh")
              ? "正在加载工作台…"
              : "Loading workbench…"}
          </p>
        )
      )}
    </section>
  );
}
